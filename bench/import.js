// Imports a petition's annexes into htl3 as a request family owned by octopus (zomer@octopus.org.il), the way the org
// holds a real one: the root request Case with our outgoing mail, and each authority reply as its own child Case
// (Status "קושר לבקשה", typed like the router types it) holding the incoming mail. The annex PDFs go on the mails.
//
//   node bench/import.js bench/cases/lashon.import.json "<annexes.pdf>"            prints the plan, writes nothing
//   node bench/import.js bench/cases/lashon.import.json "<annexes.pdf>" --commit   writes, then prints the root Case
//
// The router (HtlEmailRouter, after insert on EmailMessage) acts only on Cases owned by foi@ or octopus. Everything is
// created under the signed-in admin (zomerg@gmail.com), so the router leaves it alone, and only then handed to octopus:
// an owner change does not fire it. Dates and the final status are set from the correspondence, as the user would.
// Inserting an EmailMessage sends nothing.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const [importFile, annexPdf, flag] = process.argv.slice(2);
const commit = flag === '--commit';
const spec = JSON.parse(fs.readFileSync(importFile, 'utf8'));
const API = 'v62.0';
const ACCOUNT = '0018d000007jLe2AAE'; // המרכז למיפוי ישראל
const OCTOPUS = 'zomer@octopus.org.il';

const require = createRequire(import.meta.url);
async function conn() {
  const core = require(`${process.env.APPDATA}/npm/node_modules/@salesforce/cli/node_modules/@salesforce/core`);
  const auth = await core.AuthInfo.create({ username: 'zomerg@gmail.com' });
  const org = await core.Org.create({ aliasOrUsername: 'zomerg@gmail.com' });
  await org.refreshAuth();
  const f = (await core.AuthInfo.create({ username: 'zomerg@gmail.com' })).getFields(true);
  void auth;
  return { url: f.instanceUrl, token: f.accessToken };
}

async function sf(c, method, p, body) {
  const res = await fetch(`${c.url}/services/data/${API}${p}`, {
    method, headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${p}: ${res.status} ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : null;
}
const q = async (c, soql) => (await sf(c, 'GET', `/query?q=${encodeURIComponent(soql)}`)).records;

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const html = (s) => `<div dir="rtl">${esc(s).replace(/\n/g, '<br>')}</div>`;

async function pagesOf(pages) {
  const { PDFDocument } = require(path.resolve(process.env.BENCH_TOOLS || '.', 'node_modules/pdf-lib'));
  const src = await PDFDocument.load(fs.readFileSync(annexPdf), { ignoreEncryption: true });
  const [a, b] = pages.split('-').map(Number);
  const out = await PDFDocument.create();
  for (const pg of await out.copyPages(src, Array.from({ length: (b || a) - a + 1 }, (_, i) => a + i - 1))) out.addPage(pg);
  return Buffer.from(await out.save());
}

function plan() {
  const lines = [`root: ${spec.root.Subject} | request ${spec.root.Request_d__c} | status ${spec.root.Status}`];
  for (const e of spec.emails) {
    lines.push(`${e.at.slice(0, 16)} ${e.in ? 'IN ' : 'OUT'} ${e.in ? `child Case (${e.type})` : 'root'} | ${e.from} → ${e.to}${e.cc ? ` cc ${e.cc}` : ''} | ${e.subject}`
      + `${e.files ? ` | files ${e.files.map((k) => `${spec.files[k].title} (p. ${spec.files[k].pages})`).join(', ')}` : ''}${e.attachmentNote ? ` | ${e.attachmentNote}` : ''}`);
  }
  return lines.join('\n');
}

async function main() {
  console.log(plan());
  if (!commit) { console.log('\n(dry run: nothing written; add --commit to write)'); return; }
  const c = await conn();
  const [rt] = await q(c, "SELECT Id FROM RecordType WHERE SobjectType = 'Case' AND DeveloperName = 'requestRT'");
  const [oct] = await q(c, `SELECT Id FROM User WHERE Username = '${OCTOPUS}'`);
  const base = { RecordTypeId: rt.Id, AccountId: ACCOUNT, Origin: 'Request', HTL_Mail_Category__c: 'FOI' };
  const r = spec.root;
  const root = await sf(c, 'POST', '/sobjects/Case', { ...base, Subject: r.Subject, Description: r.description, Request_d__c: r.Request_d__c, HTL_Email_Type__c: 'בקשה' });
  console.log('root', root.id);
  const made = [root.id];
  for (const e of spec.emails) {
    let parent = root.id;
    if (e.in) {
      const child = await sf(c, 'POST', '/sobjects/Case', { ...base, ParentId: root.id, Subject: e.subject, HTL_Email_Type__c: e.type,
        HTL_Link_Method__c: 'manual', Status: 'קושר לבקשה' });
      parent = child.id;
      made.push(child.id);
    }
    const m = await sf(c, 'POST', '/sobjects/EmailMessage', {
      // a file can be linked to an email only while it is a draft: draft first, files, then its real status
      ParentId: parent, Incoming: e.in, Status: e.files ? '5' : e.in ? '1' : '3', MessageDate: new Date(e.at).toISOString(),
      FromAddress: e.from, FromName: e.fromName, ToAddress: e.to, CcAddress: e.cc || null, Subject: e.subject,
      TextBody: e.body, HtmlBody: html(e.body),
    });
    for (const k of e.files || []) {
      const f = spec.files[k];
      const data = await pagesOf(f.pages);
      await sf(c, 'POST', '/sobjects/ContentVersion', { Title: f.title.replace(/\.pdf$/, ''), PathOnClient: f.title,
        VersionData: data.toString('base64'), FirstPublishLocationId: m.id });
      console.log(`  file ${f.title} (${Math.round(data.length / 1024)}K) on ${m.id}`);
    }
    if (e.files) await sf(c, 'PATCH', `/sobjects/EmailMessage/${m.id}`, { Status: e.in ? '1' : '3' });
    console.log(`${e.at.slice(0, 10)} ${e.in ? 'IN ' : 'OUT'} ${m.id} on ${parent}`);
  }
  // hand the family to octopus, then the root's dates and status as the correspondence shows them
  for (const id of made) await sf(c, 'PATCH', `/sobjects/Case/${id}`, { OwnerId: oct.Id });
  const dates = Object.fromEntries(['Receipt_d__c', 'EB_d__c', 'EC_d__c', 'Approve_d__c'].filter((k) => r[k]).map((k) => [k, r[k]]));
  await sf(c, 'PATCH', `/sobjects/Case/${root.id}`, { ...dates, Status: r.Status });
  const [done] = await q(c, `SELECT CaseNumber, Status, Owner.Username, Request_d__c, Receipt_d__c, EB_d__c, Approve_d__c, HTL_Legal_Deadline__c,
    (SELECT Id FROM EmailMessages) FROM Case WHERE Id = '${root.id}'`);
  const kids = await q(c, `SELECT CaseNumber, Status, HTL_Email_Type__c, Owner.Username FROM Case WHERE ParentId = '${root.id}'`);
  console.log(JSON.stringify({ root: { id: root.id, ...done, EmailMessages: done.EmailMessages?.totalSize }, children: kids.map((k) => ({ n: k.CaseNumber, s: k.Status, t: k.HTL_Email_Type__c, o: k.Owner.Username })) }, null, 1));
}

main().catch((e) => { console.error(e.message); process.exit(1); });
