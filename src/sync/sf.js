// Salesforce REST client for the read-write integration user (OAuth Client Credentials).
// Writes are limited to create and update on Account/Contact — there is no delete or merge code path.

const LOGIN = (process.env.SF_LOGIN_URL || 'https://htl3.my.salesforce.com').replace(/\/$/, '');
const VERSION = process.env.SF_API_VERSION || '62.0';
const WRITABLE = new Set(['Account', 'Contact']);

export class SalesforceClient {
  constructor({ clientId = process.env.SF_RW_CLIENT_ID, clientSecret = process.env.SF_RW_CLIENT_SECRET } = {}) {
    this.clientId = clientId;
    this.clientSecret = clientSecret;
    this.token = null;
    this.instance = null;
    this.apiUsage = null;
  }

  configured() {
    return Boolean(this.clientId && this.clientSecret);
  }

  async login() {
    if (!this.configured()) throw new Error('SF_RW_CLIENT_ID / SF_RW_CLIENT_SECRET are not set');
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
  }

  // Each run starts a fresh session and revokes it at the end, so permission changes always apply.
  async revoke() {
    if (!this.token) return;
    await fetch(`${LOGIN}/services/oauth2/revoke`, {
      signal: AbortSignal.timeout(30_000),
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: this.token }),
    }).catch(() => {});
    this.token = null;
  }

  async request(method, path, body, retried = false, extraHeaders = {}) {
    if (!this.token) await this.login();
    const url = path.startsWith('http') ? path : `${this.instance}${path}`;
    const res = await fetch(url, {
      signal: AbortSignal.timeout(120_000),
      method,
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json', Accept: 'application/json', ...extraHeaders },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const limit = res.headers.get('sforce-limit-info');
    if (limit) this.apiUsage = limit;
    if (res.status === 401 && !retried) {
      this.token = null;
      return this.request(method, path, body, true, extraHeaders);
    }
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok) throw new Error(`Salesforce ${method} ${path.split('?')[0]} → ${res.status}: ${text.slice(0, 500)}`);
    return data;
  }

  async query(soql) {
    const out = [];
    let page = await this.request('GET', `/services/data/v${VERSION}/query?q=${encodeURIComponent(soql)}`);
    out.push(...page.records);
    while (!page.done) {
      page = await this.request('GET', page.nextRecordsUrl);
      out.push(...page.records);
    }
    return out;
  }

  async userinfo() {
    return this.request('GET', '/services/oauth2/userinfo');
  }

  // sObject Collections, 200 records per call, allOrNone=false. Returns one {id, success, errors} per record.
  // allowDuplicates saves past an alert-only duplicate rule (used only where the plan knows the match is a copy).
  async createMany(sobject, records, { allowDuplicates = false } = {}) {
    return this.#collection('POST', sobject, records, allowDuplicates ? { 'Sforce-Duplicate-Rule-Header': 'allowSave=true' } : {});
  }

  async updateMany(sobject, records) {
    return this.#collection('PATCH', sobject, records);
  }

  async #collection(method, sobject, records, headers = {}) {
    if (!WRITABLE.has(sobject)) throw new Error(`Writes to ${sobject} are not allowed`);
    const results = [];
    for (let i = 0; i < records.length; i += 200) {
      const chunk = records.slice(i, i + 200).map((r) => ({ attributes: { type: sobject }, ...r }));
      const res = await this.request(method, `/services/data/v${VERSION}/composite/sobjects`, { allOrNone: false, records: chunk }, false, headers);
      results.push(...res);
    }
    return results;
  }
}

export const ACCOUNT_SOQL = `SELECT Id, Name, Type, ParentId, Phone, Fax, BillingStreet, FOI_Bank_Details__c, LastModifiedDate,
  (SELECT Id, FirstName, LastName, Name, Email, Phone, Title, FoiCommissioner__c, HTL_Contact_Role__c, LastModifiedDate FROM Contacts)
  FROM Account`;

export const recordUrl = (id) => `${LOGIN.replace('.my.salesforce.com', '.lightning.force.com')}/${id}`;
