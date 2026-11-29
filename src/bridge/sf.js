// Salesforce REST client for the read-only integration user (OAuth Client Credentials). It only ever runs SELECTs.
// The integration user can see every Case; tokens.js and data.js limit each API token to its own user's cases.

const LOGIN = (process.env.SF_LOGIN_URL || 'https://htl3.my.salesforce.com').replace(/\/$/, '');
export const VERSION = process.env.SF_API_VERSION || '62.0';
// A session is reused for a while (Instinct polls), then dropped so permission changes apply.
const SESSION_MS = 30 * 60 * 1000;

export class SalesforceClient {
  constructor({ clientId = process.env.SF_RO_CLIENT_ID, clientSecret = process.env.SF_RO_CLIENT_SECRET } = {}) {
    this.clientId = clientId;
    this.clientSecret = clientSecret;
    this.token = null;
    this.instance = null;
    this.since = 0;
  }

  configured() {
    return Boolean(this.clientId && this.clientSecret);
  }

  // parallel requests that find the token expired share one sign-in
  login() {
    if (!this.signingIn) this.signingIn = this.signIn().finally(() => { this.signingIn = null; });
    return this.signingIn;
  }

  async signIn() {
    if (!this.configured()) throw new Error('SF_RO_CLIENT_ID / SF_RO_CLIENT_SECRET are not set');
    const res = await fetch(`${LOGIN}/services/oauth2/token`, {
      signal: AbortSignal.timeout(30_000),
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: this.clientId, client_secret: this.clientSecret }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.access_token) throw new Error(`Salesforce token failed: ${body.error || res.status} ${body.error_description || ''}`);
    this.token = body.access_token;
    this.instance = body.instance_url || LOGIN;
    this.since = Date.now();
  }

  async request(path, retried = false) {
    if (!this.token || Date.now() - this.since > SESSION_MS) await this.login();
    const res = await fetch(path.startsWith('http') ? path : `${this.instance}${path}`, {
      signal: AbortSignal.timeout(90_000),
      headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/json' },
    });
    if (res.status === 401 && !retried) {
      this.token = null;
      return this.request(path, true);
    }
    const text = await res.text();
    if (!res.ok) throw new Error(`Salesforce GET ${path.split('?')[0]} → ${res.status}: ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  }

  // A file's bytes (ContentVersion/VersionData or Attachment/Body). Refuses more than `max` bytes.
  async binary(path, max, retried = false) {
    if (!this.token || Date.now() - this.since > SESSION_MS) await this.login();
    const res = await fetch(`${this.instance}${path}`, {
      signal: AbortSignal.timeout(90_000),
      headers: { Authorization: `Bearer ${this.token}` },
    });
    if (res.status === 401 && !retried) {
      this.token = null;
      return this.binary(path, max, true);
    }
    if (!res.ok) throw new Error(`Salesforce GET ${path} → ${res.status}: ${(await res.text()).slice(0, 300)}`);
    if (Number(res.headers.get('content-length') || 0) > max) throw new Error('file too large');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > max) throw new Error('file too large');
    return buf;
  }

  async query(soql, max = 2000) {
    const out = [];
    let page = await this.request(`/services/data/v${VERSION}/query?q=${encodeURIComponent(soql)}`);
    out.push(...page.records);
    while (!page.done && out.length < max) {
      page = await this.request(page.nextRecordsUrl);
      out.push(...page.records);
    }
    return out.slice(0, max);
  }
}

export const sf = new SalesforceClient();
export const recordUrl = (id) => `${LOGIN.replace('.my.salesforce.com', '.lightning.force.com')}/${id}`;
