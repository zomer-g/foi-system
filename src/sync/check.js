// Connection check for both integration users: token, who we run as, what each object allows. Reads only.

import { SalesforceClient } from './sf.js';

const VERSION = process.env.SF_API_VERSION || '62.0';
const PAIRS = [
  { key: 'RW', label: 'קריאה וכתיבה', clientId: process.env.SF_RW_CLIENT_ID, clientSecret: process.env.SF_RW_CLIENT_SECRET },
  { key: 'RO', label: 'קריאה בלבד', clientId: process.env.SF_RO_CLIENT_ID, clientSecret: process.env.SF_RO_CLIENT_SECRET },
];
const OBJECTS = ['Account', 'Contact', 'Case', 'FOI_Court_Case__c'];

export async function checkConnections() {
  const out = [];
  for (const p of PAIRS) {
    const r = { key: p.key, label: p.label, ok: false };
    const sf = new SalesforceClient({ clientId: p.clientId, clientSecret: p.clientSecret });
    if (!sf.configured()) { r.error = 'חסרים Client ID / Secret'; out.push(r); continue; }
    try {
      await sf.login();
      const me = await sf.userinfo();
      r.username = me.preferred_username;
      r.objects = [];
      for (const o of OBJECTS) {
        try {
          const d = await sf.request('GET', `/services/data/v${VERSION}/sobjects/${o}/describe`);
          const [{ expr0: count }] = await sf.query(`SELECT COUNT(Id) FROM ${o}`);
          r.objects.push({ name: o, count, read: d.queryable, create: d.createable, edit: d.updateable, del: d.deletable });
        } catch (e) {
          r.objects.push({ name: o, error: String(e.message).slice(0, 200) });
        }
      }
      r.ok = true;
    } catch (e) {
      r.error = String(e.message).slice(0, 300);
    } finally {
      await sf.revoke();
    }
    out.push(r);
  }
  return out;
}
