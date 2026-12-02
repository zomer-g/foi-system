// The app's reads and writes, each one made as the signed-in user (sf.js). Queries only name fields the user can see:
// Case describe is cached per user, and fields that are hidden from them by field-level security are left out
// instead of failing the query.

import { strip } from './sf.js';

export class NotFound extends Error {}
export class BadRequest extends Error {}

export const ID_RE = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;
const SCHEDULED = 'מתוזמנת';
const DRAFT = 'טיוטה';
const REQUEST_RTS = `('requestRT', 'HTL_Request')`;
// Contact.HTL_Contact_Role__c: the FOI commissioner; other roles (פניות ציבור, יחידה מקצועית...) get general outreach only
export const COMMISSIONER_ROLE = 'ממונה על חופש המידע';
// the authority's previous commissioner (with HTL_Commissioner_Until__c and HTL_Replaced_By__c): kept, never a recipient
export const FORMER_ROLE = 'ממונה לשעבר';
// The current commissioner: the commissioner role, or (older contacts with no role) titled "ממונה" and not marked
// FoiCommissioner__c, the checkbox that despite its name means NOT a commissioner.
export const isCommissioner = (c) => (c.HTL_Contact_Role__c ? c.HTL_Contact_Role__c === COMMISSIONER_ROLE
  : /ממונה/.test(c.Title || '') && c.FoiCommissioner__c !== true);
export const isFormerCommissioner = (c) => c.HTL_Contact_Role__c === FORMER_ROLE
  || (!c.HTL_Contact_Role__c && /ממונה/.test(c.Title || '') && c.FoiCommissioner__c === true);
// record types of the generic case list; '' is every type
export const CASE_TYPES = new Set(['', 'requestRT', 'HTL_Request', 'generalRT', 'TollatRT', 'AppealRT', 'none']);
const BROKEN_ACCOUNT = 'The Octopus RA';

// describe per user and object, 1 hour
const describes = new Map();
async function fieldsOf(sf, object = 'Case') {
  const key = `${sf.session.sf_user_id}:${object}`;
  const hit = describes.get(key);
  if (hit && Date.now() - hit.at < 3600_000) return hit.fields;
  const d = await sf.get(`/sobjects/${object}/describe`);
  const fields = new Map(d.fields.map((f) => [f.name, f]));
  describes.set(key, { at: Date.now(), fields });
  return fields;
}

// "Account.Name" and "Parent.CaseNumber" are kept when their reference field is visible
async function pick(sf, wanted, prefix = '', object = 'Case') {
  const fields = await fieldsOf(sf, object);
  const rel = { Account: 'AccountId', Parent: 'ParentId', Owner: 'OwnerId', RecordType: 'RecordTypeId', Contact: 'ContactId',
    HTL_Bulk_Request__r: 'HTL_Bulk_Request__c', HTL_Bulk_Schedule__r: 'HTL_Bulk_Schedule__c' };
  return wanted.filter((f) => {
    const [head] = f.split('.');
    return f.includes('.') ? fields.has(rel[head] || head) : fields.has(f);
  }).map((f) => prefix + f);
}

const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
const like = (s) => esc(s).replace(/%/g, '\\%').replace(/_/g, '\\_');
const id = (s) => {
  if (!ID_RE.test(s || '')) throw new BadRequest('מזהה לא תקין');
  return s;
};

const LIST_FIELDS = ['Id', 'CaseNumber', 'Subject', 'Status', 'IsClosed', 'Account.Name', 'CreatedDate', 'LastModifiedDate',
  'ParentId', 'Parent.CaseNumber', 'RecordType.DeveloperName', 'Owner.Name', 'Request_d__c', 'HTL_Legal_Deadline__c',
  'HTL_Days_Left__c', 'HTL_Deadline_Status__c', 'HTL_Mail_Category__c', 'HTL_Email_Type__c', 'HTL_Scheduled_Send__c', 'Authority_Ref__c',
  'Receipt_d__c'];

const DETAIL_FIELDS = [...LIST_FIELDS.filter((x) => x !== 'Receipt_d__c'), 'Description', 'Origin', 'SuppliedEmail', 'SuppliedName', 'ContactId', 'Contact.Name',
  'ContactEmail', 'AccountId', 'Parent.ParentId', 'Receipt_d__c', 'EB_d__c', 'EC_d__c', 'ETA_d__c', 'ETC_d__c', 'Approve_d__c',
  'close_reason__c', 'odata_link__c', 'Subject_R__c', 'HTL_Period__c', 'HTL_Link_Method__c', 'RecordTypeId', 'OwnerId',
  'RecordType.Name', 'HTL_3P_Accepted_d__c', 'Detail_R__c', 'HTL_Bulk_Request__c', 'HTL_Bulk_Request__r.Name', 'HTL_Bulk_Schedule__c',
  'HTL_Bulk_Schedule__r.Name', 'ClosedDate', 'Owner.Email', 'Account.FOI_Bank_Details__c', 'Account.Parent.FOI_Bank_Details__c'];

// fields the case form may change, in display order
export const EDITABLE = ['Status', 'HTL_Email_Type__c', 'HTL_Mail_Category__c', 'Authority_Ref__c', 'Request_d__c', 'Receipt_d__c',
  'EB_d__c', 'EC_d__c', 'ETA_d__c', 'ETC_d__c', 'Approve_d__c', 'close_reason__c', 'Subject_R__c', 'HTL_Period__c', 'Description'];

const scopeClause = (sf, scope, field = 'OwnerId') => (scope === 'all' ? '' : ` AND ${field} = '${sf.session.sf_user_id}'`);

// ---------- inbox ----------

const EMAIL_LIST = ['Id', 'Subject', 'FromName', 'FromAddress', 'MessageDate', 'Status', 'HasAttachment', 'ParentId'];
const CATEGORIES = new Set(['FOI', 'Inquiry', 'Confidentiality_Notice', 'Spam']);

// "עדכונים": the courts' automatic notices that a case's privilege level changed (category Confidentiality_Notice, set by
// HtlMailClassifier / HtlQuietMail in Salesforce). Hundreds a month, so like Gmail's Updates tab they are kept in Salesforce
// but left out of the inbox, the alerts, the unread badge and phone notifications; the inbox shows them only when asked
// (category=Confidentiality_Notice, the "עדכונים" chip).
export const QUIET = 'Confidentiality_Notice';
// a SOQL condition that leaves quiet mail out ('' when the user can't see the category field)
async function notQuiet(sf, prefix = 'Parent.') {
  const ok = (await fieldsOf(sf, 'Case')).has('HTL_Mail_Category__c');
  return ok ? ` AND (${prefix}HTL_Mail_Category__c = null OR ${prefix}HTL_Mail_Category__c != '${QUIET}')` : '';
}

export async function inbox(sf, q) {
  const parent = await pick(sf, ['CaseNumber', 'Subject', 'Status', 'IsClosed', 'ParentId', 'Parent.CaseNumber', 'Account.Name',
    'HTL_Mail_Category__c', 'HTL_Email_Type__c'], 'Parent.');
  const where = [`Incoming = true`];
  if (q.scope !== 'all') where.push(`Parent.OwnerId = '${sf.session.sf_user_id}'`);
  if (q.unread === '1') where.push(`Status = '0'`);
  if (q.open === '1') where.push('Parent.IsClosed = false');
  if (q.category && parent.includes('Parent.HTL_Mail_Category__c')) {
    if (q.category === 'none') where.push('Parent.HTL_Mail_Category__c = null');
    else if (CATEGORIES.has(q.category)) where.push(`Parent.HTL_Mail_Category__c = '${q.category}'`);
  }
  if (!q.category && parent.includes('Parent.HTL_Mail_Category__c')) {
    where.push(`(Parent.HTL_Mail_Category__c = null OR Parent.HTL_Mail_Category__c != '${QUIET}')`);
  }
  if (q.before) {
    const d = new Date(q.before);
    if (Number.isNaN(d.getTime())) throw new BadRequest('before לא תקין');
    where.push(`MessageDate < ${d.toISOString()}`);
  }
  const items = await sf.query(`SELECT ${[...EMAIL_LIST, ...parent].join(', ')} FROM EmailMessage
    WHERE ${where.join(' AND ')} ORDER BY MessageDate DESC LIMIT 40`, 40);
  return { items, more: items.length === 40 };
}

export async function unreadCount(sf) {
  const r = await sf.get(`/query?q=${encodeURIComponent(`SELECT COUNT() FROM EmailMessage WHERE Incoming = true AND Status = '0'
    AND Parent.OwnerId = '${sf.session.sf_user_id}' AND Parent.IsClosed = false${await notQuiet(sf)}`)}`);
  return { unread: r.totalSize };
}

// ---------- cases ----------

export async function cases(sf, q) {
  const f = await pick(sf, LIST_FIELDS);
  const where = ['ParentId = null'];
  if (q.status === 'closed') where.push('IsClosed = true');
  else if (q.status !== 'all') where.push('IsClosed = false');
  if (q.kind === 'foi') where.push(`RecordType.DeveloperName IN ${REQUEST_RTS}`);
  else if (q.type && CASE_TYPES.has(q.type)) where.push(q.type === 'none' ? 'RecordTypeId = null' : `RecordType.DeveloperName = '${q.type}'`);
  const text = (q.q || '').trim().slice(0, 80);
  if (text) {
    const t = like(text);
    const parts = [`Subject LIKE '%${t}%'`, `Account.Name LIKE '%${t}%'`];
    if (/^\d{1,10}$/.test(text)) parts.push(`CaseNumber = '${text.padStart(8, '0')}'`);
    if (f.includes('Authority_Ref__c')) parts.push(`Authority_Ref__c = '${esc(text)}'`);
    where.push(`(${parts.join(' OR ')})`);
  }
  // requests by receipt: "yes" = the receipt date is recorded; "no" = sent, and no receipt date yet
  if (q.kind === 'foi' && f.includes('Receipt_d__c') && (q.receipt === 'yes' || q.receipt === 'no')) {
    where.push(q.receipt === 'yes' ? 'Receipt_d__c != null'
      : `Receipt_d__c = null AND Request_d__c != null AND Status NOT IN ('${DRAFT}', '${SCHEDULED}')`);
  }
  const offset = Math.min(Math.max(Number.parseInt(q.offset, 10) || 0, 0), 2000);
  const items = await sf.query(`SELECT ${f.join(', ')} FROM Case WHERE ${where.join(' AND ')}${scopeClause(sf, q.scope)}
    ORDER BY CreatedDate DESC LIMIT 50 OFFSET ${offset}`, 50);
  if (q.kind === 'foi' && f.includes('Receipt_d__c')) await markReceipts(sf, items);
  return { items, more: items.length === 50 };
}

// ---------- receipt confirmations ----------

// "מאשרת קבלת פנייתך", "הריני לאשר את קבלת בקשתך", "בקשתך התקבלה": the authority's own words, above any quoted mail
const RECEIPT_RE = [
  /(?:מאשר|מאשרת|מאשרים|לאשר|אישור|מאושרת|מאושר)\s+(?:בזאת\s+|בזה\s+|בהתאם\s+)?(?:את\s+)?(?:ה)?קבל(?:ת|תה|ה)(?![א-ת])/,
  /(?:בקשתך|בקשתכם|פנייתך|פנייתכם|הבקשה|הפנייה|בקשתו)\s+(?:\S+\s+){0,3}?(?:התקבלה|נתקבלה|הגיעה)/,
  /\b(?:confirm|acknowledge)\w*\s+(?:the\s+)?receipt/i,
];
export function isReceipt(text) {
  const own = String(text || '').split(/^\s*(?:From|מאת|-----Original|________________)/m)[0].slice(0, 3000);
  return RECEIPT_RE.some((re) => re.test(own));
}

// the authority's own mails (incoming, not from us) among a case family's emails, each marked receipt or not by
// its text; reads at most `max` bodies, newest first
async function authorityMails(sf, emails, ownerEmail, max = 10) {
  const theirs = emails.filter((e) => e.Incoming && !fromUs(e.FromAddress, ownerEmail));
  const read = theirs.slice().sort((a, b) => String(b.MessageDate).localeCompare(String(a.MessageDate))).slice(0, max);
  if (read.length) {
    const bodies = await sf.query(`SELECT Id, TextBody FROM EmailMessage WHERE Id IN (${read.map((e) => `'${e.Id}'`).join(',')})`, max);
    const hit = new Set(bodies.filter((b) => isReceipt(b.TextBody)).map((b) => b.Id));
    for (const e of read) e.receipt = hit.has(e.Id);
  }
  for (const e of theirs) e.authority = true;
  return theirs;
}

// each sent request in a list: receipt "yes" (recorded), "found" (a mail from the authority confirms it, not recorded
// yet), "reply" (the authority wrote, but not a confirmation), "no" (nothing from the authority)
async function markReceipts(sf, items) {
  const open = items.filter((c) => c.Request_d__c && !c.Receipt_d__c && c.Status !== DRAFT && c.Status !== SCHEDULED);
  for (const c of items) if (c.Receipt_d__c) c.receipt = 'yes';
  if (!open.length) return;
  const ids = open.map((c) => `'${c.Id}'`).join(',');
  const mails = await sf.query(`SELECT Id, ParentId, Parent.ParentId, Parent.Parent.ParentId, FromAddress, MessageDate FROM EmailMessage
    WHERE Incoming = true AND (ParentId IN (${ids}) OR Parent.ParentId IN (${ids}) OR Parent.Parent.ParentId IN (${ids}))
    ORDER BY MessageDate DESC LIMIT 500`, 500);
  const byRoot = new Map();
  const roots = new Set(open.map((c) => c.Id));
  for (const m of mails) {
    if (fromUs(m.FromAddress)) continue;
    const root = [m.ParentId, m.Parent?.ParentId, m.Parent?.Parent?.ParentId].find((x) => roots.has(x));
    if (!root) continue;
    if (!byRoot.has(root)) byRoot.set(root, []);
    byRoot.get(root).push(m);
  }
  // read the bodies of a few mails per request (the newest first), 30 at most per page
  const toRead = [...byRoot.values()].flatMap((list) => list.slice(0, 3)).slice(0, 30);
  const hit = new Set();
  if (toRead.length) {
    const bodies = await sf.query(`SELECT Id, TextBody FROM EmailMessage WHERE Id IN (${toRead.map((m) => `'${m.Id}'`).join(',')})`, 30);
    for (const b of bodies) if (isReceipt(b.TextBody)) hit.add(b.Id);
  }
  for (const c of open) {
    const list = byRoot.get(c.Id) || [];
    const found = list.find((m) => hit.has(m.Id));
    c.receipt = found ? 'found' : list.length ? 'reply' : 'no';
    if (found) c.receiptDate = found.MessageDate;
  }
}

export async function deadlines(sf, q) {
  const f = await pick(sf, LIST_FIELDS);
  if (!f.includes('HTL_Legal_Deadline__c')) return { due: [], scheduled: [], hidden: true };
  const days = Math.min(Math.max(Number.parseInt(q.days, 10) || 14, 0), 90);
  // only real requests: the deadline formula also fills in on spam, notices and unlinked replies (it falls back to the
  // case's own date), so require a request date, a request record type and no non-FOI classification
  const real = [`RecordType.DeveloperName IN ${REQUEST_RTS}`];
  if (f.includes('Request_d__c')) real.push('Request_d__c != null');
  if (f.includes('HTL_Mail_Category__c')) real.push(`(HTL_Mail_Category__c = null OR HTL_Mail_Category__c = 'FOI')`);
  const [due, scheduled] = await Promise.all([
    sf.query(`SELECT ${f.join(', ')} FROM Case WHERE ParentId = null AND IsClosed = false AND HTL_Legal_Deadline__c != null AND ${real.join(' AND ')}
      AND HTL_Legal_Deadline__c <= NEXT_N_DAYS:${days} AND HTL_Legal_Deadline__c >= LAST_N_DAYS:120${scopeClause(sf, q.scope)}
      ORDER BY HTL_Legal_Deadline__c ASC LIMIT 200`, 200),
    sf.query(`SELECT ${f.join(', ')} FROM Case WHERE Status = '${SCHEDULED}'${scopeClause(sf, q.scope)}
      ORDER BY CreatedDate ASC LIMIT 100`, 100),
  ]);
  return { due, scheduled };
}

// The control screen (#/foi/control): every sent request with the dates of its stages, for the Gantt (public/gantt.js
// draws the stages). "open" = the open ones; "recent" = also those closed in the last 90 days.
export const CONTROL_FIELDS = ['Id', 'CaseNumber', 'Subject', 'Status', 'IsClosed', 'ClosedDate', 'Account.Name', 'Owner.Name',
  'Request_d__c', 'Receipt_d__c', 'EB_d__c', 'EC_d__c', 'ETA_d__c', 'ETC_d__c', 'HTL_3P_Accepted_d__c', 'Approve_d__c', 'Del_d__c',
  'HTL_Legal_Deadline__c', 'HTL_Days_Left__c', 'HTL_Deadline_Status__c'];
const CONTROL_MAX = 400;
export async function control(sf, q) {
  const f = await pick(sf, CONTROL_FIELDS);
  if (!f.includes('Request_d__c')) return { items: [], hidden: true };
  const where = [`ParentId = null`, `Request_d__c != null`, `RecordType.DeveloperName IN ${REQUEST_RTS}`, `Status NOT IN ('${DRAFT}', '${SCHEDULED}')`];
  if (f.includes('HTL_Mail_Category__c')) where.push(`(HTL_Mail_Category__c = null OR HTL_Mail_Category__c = 'FOI')`);
  where.push(q.status === 'recent' ? `(IsClosed = false OR ClosedDate = LAST_N_DAYS:90)` : `IsClosed = false`);
  const items = await sf.query(`SELECT ${f.join(', ')} FROM Case WHERE ${where.join(' AND ')}${scopeClause(sf, q.scope)}
    ORDER BY Request_d__c DESC LIMIT ${CONTROL_MAX}`, CONTROL_MAX);
  return { items, truncated: items.length >= CONTROL_MAX };
}

// One case with its request family (the root request, its replies and their replies), all their emails and files.
export async function caseDetail(sf, caseId) {
  const f = await pick(sf, DETAIL_FIELDS);
  const [c] = await sf.query(`SELECT ${f.join(', ')} FROM Case WHERE Id = '${id(caseId)}'`, 1);
  if (!c) throw new NotFound('התיק לא נמצא או שאין הרשאה אליו');
  const rootId = c.Parent?.ParentId || c.ParentId || c.Id;
  const listF = await pick(sf, ['Id', 'CaseNumber', 'Subject', 'Status', 'IsClosed', 'ParentId', 'CreatedDate', 'HTL_Email_Type__c', 'HTL_Link_Method__c']);
  const family = await sf.query(`SELECT ${listF.join(', ')} FROM Case
    WHERE Id = '${rootId}' OR ParentId = '${rootId}' OR Parent.ParentId = '${rootId}' ORDER BY CreatedDate ASC LIMIT 100`, 100);
  const ids = family.map((x) => `'${x.Id}'`).join(',') || `'${c.Id}'`;
  const [emails, links] = await Promise.all([
    sf.query(`SELECT Id, Subject, FromName, FromAddress, ToAddress, CcAddress, MessageDate, Incoming, Status, HasAttachment, ParentId
      FROM EmailMessage WHERE ParentId IN (${ids}) ORDER BY MessageDate DESC LIMIT 200`, 200),
    sf.query(`SELECT LinkedEntityId, ContentDocumentId, ContentDocument.Title, ContentDocument.FileExtension,
      ContentDocument.ContentSize, ContentDocument.LatestPublishedVersionId, ContentDocument.CreatedDate
      FROM ContentDocumentLink WHERE LinkedEntityId IN (${ids}) ORDER BY ContentDocument.CreatedDate DESC LIMIT 200`, 200),
  ]);
  await authorityMails(sf, emails, c.Owner?.Email);
  const files = links.map((l) => ({
    caseId: l.LinkedEntityId,
    title: l.ContentDocument?.Title,
    extension: l.ContentDocument?.FileExtension,
    size: l.ContentDocument?.ContentSize,
    versionId: l.ContentDocument?.LatestPublishedVersionId,
    createdAt: l.ContentDocument?.CreatedDate,
  }));
  return { case: c, rootId, family, emails, files, url: `${sf.base.replace('.my.salesforce.com', '.lightning.force.com')}/lightning/r/Case/${c.Id}/view` };
}

const MAX_BODY = 400_000;
const MAX_PRINT_MAILS = 100;

// The request family's whole correspondence with bodies, oldest first, for the print views (#/print/:id): the request
// alone (the root's first mail we sent, else the Description of an unsent draft) and every message with its files.
// The Apex export carries no bodies in its messages, so this reads EmailMessage directly, as the signed-in user.
export async function correspondence(sf, caseId) {
  const f = await pick(sf, ['Id', 'CaseNumber', 'Subject', 'Status', 'ParentId', 'Parent.ParentId', 'Account.Name', 'Contact.Name',
    'Request_d__c', 'Authority_Ref__c', 'HTL_Legal_Deadline__c', 'Description', 'CreatedDate', 'Owner.Email', 'HTL_Email_Type__c']);
  const [c] = await sf.query(`SELECT ${f.join(', ')} FROM Case WHERE Id = '${id(caseId)}'`, 1);
  if (!c) throw new NotFound('התיק לא נמצא או שאין הרשאה אליו');
  const rootId = c.Parent?.ParentId || c.ParentId || c.Id;
  const root = rootId === c.Id ? c : (await sf.query(`SELECT ${f.join(', ')} FROM Case WHERE Id = '${rootId}'`, 1))[0] || c;
  const famF = await pick(sf, ['Id', 'CaseNumber', 'HTL_Email_Type__c']);
  const family = await sf.query(`SELECT ${famF.join(', ')} FROM Case
    WHERE Id = '${rootId}' OR ParentId = '${rootId}' OR Parent.ParentId = '${rootId}' LIMIT 100`, 100);
  const byCase = new Map(family.map((x) => [x.Id, x]));
  const ids = family.map((x) => `'${x.Id}'`).join(',') || `'${rootId}'`;
  const mails = await sf.query(`SELECT Id, Subject, FromName, FromAddress, ToAddress, CcAddress, MessageDate, Incoming, HtmlBody,
    TextBody, ParentId FROM EmailMessage WHERE ParentId IN (${ids}) ORDER BY MessageDate ASC LIMIT ${MAX_PRINT_MAILS}`, MAX_PRINT_MAILS);
  const mailIds = mails.map((m) => `'${m.Id}'`).join(',');
  const [links, atts] = mailIds ? await Promise.all([
    sf.query(`SELECT LinkedEntityId, ContentDocument.Title, ContentDocument.FileExtension FROM ContentDocumentLink
      WHERE LinkedEntityId IN (${mailIds})`, 500),
    sf.query(`SELECT ParentId, Name FROM Attachment WHERE ParentId IN (${mailIds}) LIMIT 500`, 500).catch(() => []),
  ]) : [[], []];
  const files = new Map();
  const add = (k, name) => { if (name) files.set(k, [...(files.get(k) || []), name]); };
  for (const l of links) add(l.LinkedEntityId, l.ContentDocument?.FileExtension ? `${l.ContentDocument.Title}.${l.ContentDocument.FileExtension}` : l.ContentDocument?.Title);
  for (const a of atts) add(a.ParentId, a.Name);
  const owner = root.Owner?.Email;
  const messages = mails.map((m, i) => {
    const html = m.HtmlBody && m.HtmlBody.length <= MAX_BODY ? m.HtmlBody : null;
    const fam = byCase.get(m.ParentId);
    return {
      index: i + 1, id: m.Id, subject: m.Subject, fromName: m.FromName, fromAddress: m.FromAddress, to: m.ToAddress, cc: m.CcAddress,
      date: m.MessageDate, sent: fromUs(m.FromAddress, owner), caseId: m.ParentId, caseNumber: fam?.CaseNumber,
      docType: m.ParentId === rootId ? null : fam?.HTL_Email_Type__c || null,
      html, text: html ? null : (m.TextBody || '').slice(0, MAX_BODY), files: files.get(m.Id) || [],
    };
  });
  const first = messages.find((m) => m.caseId === rootId && m.sent);
  return {
    header: {
      rootId, caseNumber: root.CaseNumber, subject: root.Subject, authority: root.Account?.Name, commissioner: root.Contact?.Name,
      requestDate: root.Request_d__c || first?.date?.slice(0, 10) || null, authorityRef: root.Authority_Ref__c, status: root.Status,
      legalDeadline: root.HTL_Legal_Deadline__c,
    },
    // no mail of ours on the root: an unsent draft, or a request sent outside Salesforce (its text is the Description)
    request: first ? { messageId: first.id } : { draft: !root.Request_d__c && !messages.length, text: root.Description || '' },
    messages,
    truncated: mails.length >= MAX_PRINT_MAILS,
  };
}

// markRead: opening an email in the app marks it read; reading it through MCP doesn't
export async function email(sf, emailId, { markRead = true } = {}) {
  const [e] = await sf.query(`SELECT Id, Subject, FromName, FromAddress, ToAddress, CcAddress, BccAddress, MessageDate, Incoming, Status,
    HtmlBody, TextBody, ParentId, Parent.CaseNumber FROM EmailMessage WHERE Id = '${id(emailId)}'`, 1);
  if (!e) throw new NotFound('המייל לא נמצא או שאין הרשאה אליו');
  const [links, atts] = await Promise.all([
    sf.query(`SELECT ContentDocument.Title, ContentDocument.FileExtension, ContentDocument.ContentSize, ContentDocument.LatestPublishedVersionId
      FROM ContentDocumentLink WHERE LinkedEntityId = '${e.Id}'`, 50),
    sf.query(`SELECT Id, Name, BodyLength, ContentType FROM Attachment WHERE ParentId = '${e.Id}' LIMIT 50`, 50).catch(() => []),
  ]);
  // a local dev session (no refresh token) only looks, it never marks anything read
  if (markRead && e.Incoming && e.Status === '0' && sf.session.refresh_enc) {
    // opened = read; a user without edit access on the email just keeps it unread
    sf.request('PATCH', `/sobjects/EmailMessage/${e.Id}`, { Status: '1' }).catch(() => {});
  }
  const files = [
    ...links.map((l) => ({ kind: 'cv', id: l.ContentDocument?.LatestPublishedVersionId, title: l.ContentDocument?.Title,
      extension: l.ContentDocument?.FileExtension, size: l.ContentDocument?.ContentSize })),
    ...atts.map((a) => ({ kind: 'att', id: a.Id, title: a.Name, size: a.BodyLength })),
  ];
  const html = e.HtmlBody && e.HtmlBody.length <= MAX_BODY ? e.HtmlBody : null;
  const text = (e.TextBody || '').slice(0, MAX_BODY);
  delete e.HtmlBody;
  delete e.TextBody;
  return { ...e, html, text, files };
}

// file download: the user's own access decides whether Salesforce returns it
export async function file(sf, kind, fileId) {
  id(fileId);
  if (kind === 'cv') {
    const [v] = await sf.query(`SELECT Title, FileExtension, FileType FROM ContentVersion WHERE Id = '${fileId}'`, 1);
    if (!v) throw new NotFound('הקובץ לא נמצא');
    const res = await sf.request('GET', `/sobjects/ContentVersion/${fileId}/VersionData`, undefined, { raw: true });
    return { res, name: v.FileExtension && !v.Title.toLowerCase().endsWith(`.${v.FileExtension}`) ? `${v.Title}.${v.FileExtension}` : v.Title };
  }
  if (kind === 'att') {
    const [a] = await sf.query(`SELECT Name FROM Attachment WHERE Id = '${fileId}'`, 1);
    if (!a) throw new NotFound('הקובץ לא נמצא');
    const res = await sf.request('GET', `/sobjects/Attachment/${fileId}/Body`, undefined, { raw: true });
    return { res, name: a.Name };
  }
  throw new BadRequest('סוג קובץ לא מוכר');
}

export async function upload(sf, caseId, name, bytes) {
  id(caseId);
  const title = name.replace(/\.[^.]+$/, '') || name;
  const r = await sf.request('POST', '/sobjects/ContentVersion', {
    Title: title.slice(0, 255), PathOnClient: name.slice(0, 255), VersionData: bytes.toString('base64'), FirstPublishLocationId: caseId,
  });
  return { versionId: r.id, title, extension: (name.match(/\.([^.]+)$/) || [])[1] || null, size: bytes.length };
}

// ---------- edit form ----------

const objectInfo = new Map();
export async function caseForm(sf, caseId) {
  const { case: c } = await caseDetail(sf, caseId);
  const key = `${sf.session.sf_user_id}:${c.RecordTypeId || 'master'}`;
  let hit = objectInfo.get(key);
  if (!hit || Date.now() - hit.at > 3600_000) {
    const [info, picks] = await Promise.all([
      sf.get('/ui-api/object-info/Case'),
      c.RecordTypeId ? sf.get(`/ui-api/object-info/Case/picklist-values/${c.RecordTypeId}`) : Promise.resolve({ picklistFieldValues: {} }),
    ]);
    hit = { at: Date.now(), info, picks };
    objectInfo.set(key, hit);
  }
  const fields = [];
  for (const name of EDITABLE) {
    const fi = hit.info.fields[name];
    if (!fi || !fi.updateable) continue;
    const pv = hit.picks.picklistFieldValues?.[name];
    fields.push({
      name, label: fi.label, type: fi.dataType, required: fi.required, length: fi.length,
      options: pv ? pv.values.map((v) => ({ value: v.value, label: v.label })) : null,
      value: c[name] ?? null,
    });
  }
  return { caseId: c.Id, fields };
}

export async function updateCase(sf, caseId, values) {
  id(caseId);
  const body = {};
  for (const [k, v] of Object.entries(values || {})) {
    if (!EDITABLE.includes(k)) throw new BadRequest(`שדה לא ניתן לעריכה: ${k}`);
    body[k] = v === '' ? null : v;
  }
  if (!Object.keys(body).length) throw new BadRequest('אין שינויים');
  await sf.request('PATCH', `/sobjects/Case/${caseId}`, body);
  return { ok: true, changed: Object.keys(body) };
}

// ---------- request drafts ----------

// A draft is a root request case (requestRT) in status טיוטה, owned by the signed-in user; its text is the Description,
// and it is sent later from the case like any request (a sent mail to the contact moves it to הוגש). Nothing leaves the org.
const TEXT_MAX = 32_000;
const draftFields = (v) => {
  const out = {};
  if (v.subject != null) {
    const s = String(v.subject).trim();
    if (!s || s.length > 255) throw new BadRequest('נושא חסר או ארוך מ-255 תווים');
    out.Subject = s;
  }
  if (v.text != null) {
    const t = String(v.text).replace(/\r\n/g, '\n').trim();
    if (!t || t.length > TEXT_MAX) throw new BadRequest(`נוסח הבקשה חסר או ארוך מ-${TEXT_MAX} תווים`);
    out.Description = t;
  }
  return out;
};

export async function createDraft(sf, { accountId, subject, text, contactId }) {
  id(accountId);
  if (contactId != null) id(contactId);
  if (subject == null || text == null) throw new BadRequest('נדרשים נושא ונוסח');
  const fields = draftFields({ subject, text });
  const [[rt], [account], contacts] = await Promise.all([
    sf.query(`SELECT Id FROM RecordType WHERE SobjectType = 'Case' AND DeveloperName = 'requestRT' LIMIT 1`, 1),
    sf.query(`SELECT Id, Name FROM Account WHERE Id = '${accountId}' LIMIT 1`, 1),
    sf.query(`SELECT Id, Name, Email, Title, HTL_Contact_Role__c, FoiCommissioner__c FROM Contact WHERE AccountId = '${accountId}' AND Email != null`, 200),
  ]);
  if (!account) throw new NotFound('הרשות לא נמצאה');
  let contact = contactId ? contacts.find((c) => c.Id === contactId) : null;
  if (contactId && !contact) throw new BadRequest('איש הקשר אינו של הרשות הזו או שאין לו מייל');
  if (!contact) {
    const boss = contacts.filter(isCommissioner);
    contact = boss.length === 1 ? boss[0] : null;
  }
  const res = await sf.request('POST', '/sobjects/Case', {
    ...fields, RecordTypeId: rt?.Id, AccountId: accountId, ContactId: contact?.Id || null, Status: DRAFT, Origin: 'Request',
  });
  const [c] = await sf.query(`SELECT Id, CaseNumber, Status FROM Case WHERE Id = '${res.id}' LIMIT 1`, 1);
  return {
    id: res.id, caseNumber: c?.CaseNumber, status: c?.Status, authority: account.Name,
    contact: contact ? { id: contact.Id, name: contact.Name, email: contact.Email } : null,
    warning: contact ? null : 'לא נבחר איש קשר: לרשות אין ממונה אחד עם מייל. בחרו contact_id מ-get_authority.',
  };
}

export async function updateDraft(sf, caseId, v) {
  id(caseId);
  if (v.contactId != null) id(v.contactId);
  const [c] = await sf.query(`SELECT Id, Status, AccountId, OwnerId, ParentId FROM Case WHERE Id = '${caseId}' LIMIT 1`, 1);
  if (!c) throw new NotFound('התיק לא נמצא או שאין הרשאה אליו');
  if (c.Status !== DRAFT || c.ParentId) throw new BadRequest('אפשר לערוך כך רק בקשה בסטטוס טיוטה');
  if (c.OwnerId !== sf.session.sf_user_id) throw new BadRequest('הטיוטה אינה שלך');
  const body = draftFields(v);
  if (v.contactId != null) {
    const [ct] = await sf.query(`SELECT Id FROM Contact WHERE Id = '${v.contactId}' AND AccountId = '${c.AccountId}' LIMIT 1`, 1);
    if (!ct) throw new BadRequest('איש הקשר אינו של הרשות הזו');
    body.ContactId = v.contactId;
  }
  if (!Object.keys(body).length) throw new BadRequest('אין שינויים');
  await sf.request('PATCH', `/sobjects/Case/${caseId}`, body);
  return { ok: true, changed: Object.keys(body) };
}

// Every field of one case that has a value, with its label, for the "all fields" view.
export async function caseFields(sf, caseId) {
  const fields = await fieldsOf(sf);
  const [c] = await sf.query(`SELECT FIELDS(ALL) FROM Case WHERE Id = '${id(caseId)}' LIMIT 1`, 1);
  if (!c) throw new NotFound('התיק לא נמצא או שאין הרשאה אליו');
  const out = [];
  for (const [name, v] of Object.entries(c)) {
    const f = fields.get(name);
    if (!f || v === null || v === '' || v === false || typeof v === 'object' || f.type === 'id' || f.type === 'reference' || name === 'SystemModstamp') continue;
    out.push({ name, label: f.label, type: f.type, value: v, custom: f.custom });
  }
  out.sort((a, b) => Number(a.custom) - Number(b.custom) || a.label.localeCompare(b.label, 'he'));
  return { fields: out };
}

// ---------- FOI intake: incoming mail about requests that is not linked to its request yet ----------

// The router's own rule (list view "הצלחה - מענים שלא קושרו"): an open root case it typed as a reply but could not link,
// or one the octopus classifier marked FOI without a request to link it to.
async function intakeWhere(sf, q) {
  const f = await pick(sf, ['HTL_Email_Type__c', 'HTL_Mail_Category__c']);
  const any = [];
  if (f.includes('HTL_Email_Type__c')) any.push(`(HTL_Email_Type__c != null AND HTL_Email_Type__c NOT IN ('בקשה', 'מייל מערכת'))`);
  if (f.includes('HTL_Mail_Category__c')) any.push(`HTL_Mail_Category__c = 'FOI'`);
  if (!any.length) return null;
  return `ParentId = null AND IsClosed = false AND RecordType.DeveloperName IN ${REQUEST_RTS} AND (${any.join(' OR ')})${scopeClause(sf, q.scope)}`;
}

export async function intake(sf, q) {
  const where = await intakeWhere(sf, q);
  if (!where) return { items: [], hidden: true };
  const f = await pick(sf, [...LIST_FIELDS, 'SuppliedEmail', 'SuppliedName']);
  const offset = Math.min(Math.max(Number.parseInt(q.offset, 10) || 0, 0), 2000);
  const items = await sf.query(`SELECT ${f.join(', ')} FROM Case WHERE ${where} ORDER BY CreatedDate DESC LIMIT 50 OFFSET ${offset}`, 50);
  return { items, more: items.length === 50 };
}

export async function intakeCount(sf) {
  const where = await intakeWhere(sf, { scope: 'all' });
  if (!where) return { count: 0 };
  const r = await sf.get(`/query?q=${encodeURIComponent(`SELECT COUNT() FROM Case WHERE ${where}`)}`);
  return { count: r.totalSize };
}

// ---------- search: cases, authorities (accounts) and contacts ----------

// SOSL reserved characters: ? & | ! { } [ ] ( ) ^ ~ * : \ " ' + -
export const soslEsc = (s) => s.replace(/[?&|!{}[\]()^~*:\\"'+-]/g, (c) => `\\${c}`);

export async function search(sf, q) {
  const text = String(q.q || '').trim().slice(0, 80);
  if (text.replace(/[\s*]/g, '').length < 2) throw new BadRequest('לחיפוש נדרשים לפחות שני תווים');
  const foi = q.scope === 'foi';
  const caseF = await pick(sf, LIST_FIELDS);
  const sosl = `FIND {${soslEsc(text)}*} IN ALL FIELDS RETURNING
    Case(${caseF.join(', ')}${foi ? ` WHERE RecordType.DeveloperName IN ${REQUEST_RTS}` : ''} ORDER BY CreatedDate DESC LIMIT 30),
    Account(Id, Name, Type, Parent.Name WHERE Name != '${BROKEN_ACCOUNT}' ORDER BY Name LIMIT 30),
    Contact(Id, Name, Title, Email, Phone, Account.Name, AccountId${foi ? ' WHERE AccountId != null' : ''} ORDER BY Name LIMIT 30)`;
  const [found, byNumber] = await Promise.all([
    sf.get(`/search?q=${encodeURIComponent(sosl)}`),
    // SOSL does not search the case number, which is the quickest way in
    /^\d{3,10}$/.test(text) ? sf.query(`SELECT ${caseF.join(', ')} FROM Case WHERE CaseNumber = '${text.padStart(8, '0')}'`, 1) : [],
  ]);
  const out = { cases: [...byNumber], accounts: [], contacts: [] };
  for (const r of found.searchRecords || []) {
    const type = r.attributes?.type;
    const row = strip(r);
    if (type === 'Case' && !out.cases.some((c) => c.Id === row.Id)) out.cases.push(row);
    else if (type === 'Account') out.accounts.push(row);
    else if (type === 'Contact') out.contacts.push(row);
  }
  return out;
}

// ---------- authority (Account) and contact pages ----------

const lightning = (sf, object, recId) => `${sf.base.replace('.my.salesforce.com', '.lightning.force.com')}/lightning/r/${object}/${recId}/view`;

export async function account(sf, accountId) {
  const f = await pick(sf, ['Id', 'Name', 'Type', 'ParentId', 'Parent.Name', 'Phone', 'Website', 'BillingStreet', 'BillingCity',
    'BillingPostalCode', 'Description', 'FOI_Bank_Details__c', 'Parent.FOI_Bank_Details__c', 'Owner.Name'], '', 'Account');
  const [a] = await sf.query(`SELECT ${f.join(', ')} FROM Account WHERE Id = '${id(accountId)}'`, 1);
  if (!a) throw new NotFound('הרשות לא נמצאה או שאין הרשאה אליה');
  const caseF = await pick(sf, LIST_FIELDS);
  const contactF = await pick(sf, ['Id', 'Name', 'Title', 'Email', 'Phone', 'MobilePhone', 'HTL_Contact_Role__c', 'FoiCommissioner__c',
    'HTL_Commissioner_Until__c', 'HTL_Replaced_By__c'], '', 'Contact');
  const [contacts, children, requests, other] = await Promise.all([
    sf.query(`SELECT ${contactF.join(', ')} FROM Contact WHERE AccountId = '${a.Id}' ORDER BY Name LIMIT 100`, 100),
    sf.query(`SELECT Id, Name, Type FROM Account WHERE ParentId = '${a.Id}' ORDER BY Name LIMIT 200`, 200),
    sf.query(`SELECT ${caseF.join(', ')} FROM Case WHERE AccountId = '${a.Id}' AND ParentId = null
      AND RecordType.DeveloperName IN ${REQUEST_RTS} ORDER BY CreatedDate DESC LIMIT 100`, 100),
    sf.query(`SELECT ${caseF.join(', ')} FROM Case WHERE AccountId = '${a.Id}' AND ParentId = null
      AND (RecordTypeId = null OR RecordType.DeveloperName NOT IN ${REQUEST_RTS}) ORDER BY CreatedDate DESC LIMIT 50`, 50),
  ]);
  // current commissioners first; former ones (replaced by the commissioners list) are kept apart, newest first, with the
  // date they left and who replaced them
  const byId = new Map(contacts.map((c) => [c.Id, c]));
  for (const c of contacts) {
    c.commissioner = isCommissioner(c);
    c.former = !c.commissioner && isFormerCommissioner(c);
    if (c.former && c.HTL_Replaced_By__c) c.replacedBy = byId.get(c.HTL_Replaced_By__c)?.Name || null;
  }
  const former = contacts.filter((c) => c.former)
    .sort((x, y) => String(y.HTL_Commissioner_Until__c || '').localeCompare(String(x.HTL_Commissioner_Until__c || '')));
  const current = contacts.filter((c) => !c.former).sort((x, y) => Number(y.commissioner) - Number(x.commissioner));
  return { account: a, contacts: current, formerCommissioners: former, children, requests, other, url: lightning(sf, 'Account', a.Id) };
}

export async function contact(sf, contactId) {
  const f = await pick(sf, ['Id', 'Name', 'Title', 'Email', 'Phone', 'MobilePhone', 'AccountId', 'Account.Name', 'Department',
    'MailingCity', 'Description', 'HTL_Contact_Role__c'], '', 'Contact');
  const [c] = await sf.query(`SELECT ${f.join(', ')} FROM Contact WHERE Id = '${id(contactId)}'`, 1);
  if (!c) throw new NotFound('איש הקשר לא נמצא או שאין הרשאה אליו');
  const caseF = await pick(sf, LIST_FIELDS);
  const cases = await sf.query(`SELECT ${caseF.join(', ')} FROM Case WHERE ContactId = '${c.Id}' AND ParentId = null
    ORDER BY CreatedDate DESC LIMIT 100`, 100);
  return { contact: c, cases, url: lightning(sf, 'Contact', c.Id) };
}

// ---------- new requests ----------

// a file for a new request (bulk or scheduled) goes to the user's own library; the request attaches it by ContentDocumentId
export async function uploadLibrary(sf, name, bytes) {
  const title = name.replace(/\.[^.]+$/, '') || name;
  const r = await sf.request('POST', '/sobjects/ContentVersion', { Title: title.slice(0, 255), PathOnClient: name.slice(0, 255), VersionData: bytes.toString('base64') });
  const [v] = await sf.query(`SELECT ContentDocumentId FROM ContentVersion WHERE Id = '${r.id}'`, 1);
  return { versionId: r.id, documentId: v?.ContentDocumentId, title, size: bytes.length };
}

// a bulk request's progress, and the cases it made so far
export async function bulk(sf, bulkId) {
  const [b] = await sf.query(`SELECT Id, Name, Status__c, Subject__c, Selected_Count__c, Sent_Count__c, Failed_Count__c,
    Missing_Email_Count__c, Missing_Email__c, Errors__c, Test_Address__c, Template_Name__c, CreatedDate FROM HTL_Bulk_Request__c WHERE Id = '${id(bulkId)}'`, 1);
  if (!b) throw new NotFound('הבקשה הרוחבית לא נמצאה');
  const caseF = await pick(sf, LIST_FIELDS);
  const cases = (await fieldsOf(sf)).has('HTL_Bulk_Request__c')
    ? await sf.query(`SELECT ${caseF.join(', ')} FROM Case WHERE HTL_Bulk_Request__c = '${b.Id}' ORDER BY Account.Name LIMIT 300`, 300) : [];
  return { bulk: b, cases };
}

// ---------- templates ----------

// Every active Case email template the user can see (the request folders of הצלחה and התמנון). The composer offers
// the panel's suggestions first (by the request's owner and stage) and these as "all templates"; render takes any of them.
export async function templates(sf) {
  const list = await sf.query(`SELECT Id, Name, DeveloperName, Folder.Name FROM EmailTemplate
    WHERE IsActive = true AND RelatedEntityType = 'Case' ORDER BY Folder.Name, Name LIMIT 200`, 200);
  return { templates: list.map((t) => ({ id: t.Id, label: t.Name, developerName: t.DeveloperName, folder: t.Folder?.Name || '' })) };
}

// ---------- Apex (HtlWorkspaceApi) ----------

const CASE_ACTIONS = new Set(['panel', 'render', 'send', 'linkContext', 'linkFind', 'link', 'export', 'odataLoad', 'odataSend',
  'odataPrepare', 'odataUpload', 'emailTypes', 'emailType']);
const NEW_ACTIONS = new Set(['newContext', 'authorities', 'authority', 'bulkPreview', 'bulkSend', 'schedules', 'schedule',
  'scheduleSave', 'schedulePause', 'scheduleDryRun', 'scheduleRunNow', 'contactRoles', 'outreachPreview', 'outreachSend']);
// what the audit log keeps
export const APEX_WRITES = new Set(['send', 'link', 'emailType', 'bulkSend', 'scheduleSave', 'schedulePause', 'scheduleRunNow', 'odataSend',
  'odataUpload', 'outreachSend']);
const ids = (v) => {
  if (v == null) return;
  if (!Array.isArray(v) || v.length > 2000) throw new BadRequest('רשימת מזהים לא תקינה');
  v.forEach(id);
};

export async function apex(sf, body) {
  if (!body || !(CASE_ACTIONS.has(body.action) || NEW_ACTIONS.has(body.action))) throw new BadRequest('פעולה לא מוכרת');
  if (CASE_ACTIONS.has(body.action)) id(body.caseId);
  if (body.accountId != null) id(body.accountId);
  if (body.scheduleId != null) id(body.scheduleId);
  if (body.templateId != null) id(body.templateId);
  if (body.messageId != null) id(body.messageId);
  if (body.emailId != null) id(body.emailId);
  if (body.action === 'emailType' && (typeof body.type !== 'string' || !body.type || body.type.length > 40)) throw new BadRequest('סוג מסמך לא תקין');
  ids(body.versionIds);
  ids(body.contentVersionIds);
  for (const o of [body.req, body.draft]) {
    if (!o) continue;
    ids(o.accountIds);
    ids(o.contentDocumentIds);
    ids(o.caseIds);
    if (o.id != null) id(o.id);
  }
  return sf.apex(body);
}

// ---------- tasks and alerts ----------

// The daily deadline job (HtlDeadlineJob, HtlReceiptReminder) opens these Tasks on the request's owner. "Email: …" Tasks
// are logged emails, not work, and are left out everywhere here.
const NOT_EMAIL_LOG = `(NOT Subject LIKE 'Email:%')`;
export const TASK_KINDS = [['receipt', /^לשלוח בקשה לאישור קבלה/], ['overdue', /^חלף המועד/]];
const taskKind = (subject) => (TASK_KINDS.find(([, re]) => re.test(subject || '')) || ['other'])[0];
export const israelDay = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function tasks(sf, q) {
  const list = await sf.query(`SELECT Id, Subject, ActivityDate, Status, Priority, CreatedDate, WhatId, What.Type FROM Task
    WHERE IsClosed = false AND ${NOT_EMAIL_LOG}${scopeClause(sf, q.scope)}
    ORDER BY ActivityDate ASC NULLS LAST, CreatedDate DESC LIMIT 300`, 300);
  const caseIds = [...new Set(list.filter((t) => t.What?.Type === 'Case').map((t) => t.WhatId))];
  const byId = {};
  if (caseIds.length) {
    const f = await pick(sf, ['Id', 'CaseNumber', 'Subject', 'Status', 'IsClosed', 'Account.Name', 'HTL_Legal_Deadline__c',
      'HTL_Deadline_Status__c', 'HTL_Days_Left__c', 'RecordType.DeveloperName']);
    for (let i = 0; i < caseIds.length; i += 150) {
      const part = caseIds.slice(i, i + 150).map((x) => `'${x}'`).join(',');
      for (const c of await sf.query(`SELECT ${f.join(', ')} FROM Case WHERE Id IN (${part})`, 150)) byId[c.Id] = c;
    }
  }
  const today = israelDay();
  const items = list.map((t) => ({
    id: t.Id, subject: t.Subject, date: t.ActivityDate, status: t.Status, priority: t.Priority, created: t.CreatedDate,
    kind: taskKind(t.Subject), case: byId[t.WhatId] || null, whatId: t.WhatId,
    group: !t.ActivityDate ? 'later' : t.ActivityDate < today ? 'late' : t.ActivityDate === today ? 'today' : 'later',
  }));
  return { today, items, more: list.length === 300 };
}

export async function updateTask(sf, taskId, body) {
  if (!/^00T/.test(id(taskId))) throw new BadRequest('מזהה משימה לא תקין');
  let patch;
  if (body.done === true) patch = { Status: 'Completed' };
  else if (DATE_RE.test(body.date || '') && !Number.isNaN(Date.parse(body.date))) patch = { ActivityDate: body.date };
  else throw new BadRequest('אין מה לעדכן');
  await sf.request('PATCH', `/sobjects/Task/${taskId}`, patch);
  return { ok: true, ...patch };
}


const count = async (sf, soql) => (await sf.get(`/query?q=${encodeURIComponent(soql)}`)).totalSize;

// ---------- alerts ----------

// An alert is an unread incoming email (last 60 days) on one of my open cases, or one of my open tasks due by today.
// Each belongs to a workspace: "foi" for a linked reply, mail classified FOI, or a request-record-type case that is a real
// request or reply (a request date or a document type); otherwise "general" (old cases of the request record type with
// neither, and mail classified Inquiry / Confidentiality_Notice / Spam, are not FOI).
// Snoozed emails (ids in the app's snoozes table) stay out until their time. Cached per user for a minute.
const alertCache = new Map();
export const forgetAlerts = (userId) => alertCache.delete(userId);

const CASE_ALERT = ['CaseNumber', 'Subject', 'Account.Name', 'RecordType.DeveloperName', 'ParentId', 'HTL_Mail_Category__c',
  'HTL_Legal_Deadline__c', 'HTL_Deadline_Status__c', 'HTL_Days_Left__c', 'IsClosed', 'Request_d__c', 'HTL_Email_Type__c'];
const REQUEST_RT_SET = new Set(['requestRT', 'HTL_Request']);
export function workspaceOf(c) {
  if (!c) return 'general';
  if (c.ParentId || c.HTL_Mail_Category__c === 'FOI') return 'foi';
  if (c.HTL_Mail_Category__c) return 'general';
  return REQUEST_RT_SET.has(c.RecordType?.DeveloperName) && (c.Request_d__c || c.HTL_Email_Type__c) ? 'foi' : 'general';
}

export async function alerts(sf, snoozed = new Set()) {
  const me = sf.session.sf_user_id;
  const hit = alertCache.get(me);
  if (hit && Date.now() - hit.at < 60_000) return hit.value;
  const parent = await pick(sf, CASE_ALERT, 'Parent.');
  const quiet = await notQuiet(sf);
  const [mails, due] = await Promise.all([
    sf.query(`SELECT Id, Subject, FromName, FromAddress, MessageDate, ParentId, ${parent.join(', ')} FROM EmailMessage
      WHERE Incoming = true AND Status = '0' AND Parent.OwnerId = '${me}' AND Parent.IsClosed = false AND MessageDate = LAST_N_DAYS:60${quiet}
      ORDER BY MessageDate DESC LIMIT 200`, 200),
    sf.query(`SELECT Id, Subject, ActivityDate, Status, CreatedDate, WhatId, What.Type FROM Task
      WHERE OwnerId = '${me}' AND IsClosed = false AND ${NOT_EMAIL_LOG} AND ActivityDate <= TODAY
      ORDER BY ActivityDate ASC LIMIT 200`, 200),
  ]);
  const caseIds = [...new Set(due.filter((t) => t.What?.Type === 'Case').map((t) => t.WhatId))];
  const byId = {};
  if (caseIds.length) {
    const f = await pick(sf, ['Id', ...CASE_ALERT]);
    for (let i = 0; i < caseIds.length; i += 150) {
      const part = caseIds.slice(i, i + 150).map((x) => `'${x}'`).join(',');
      for (const c of await sf.query(`SELECT ${f.join(', ')} FROM Case WHERE Id IN (${part})`, 150)) byId[c.Id] = c;
    }
  }
  const today = israelDay();
  const out = { today, foi: { mail: [], tasks: [] }, general: { mail: [], tasks: [] }, more: mails.length === 200 || due.length === 200 };
  for (const m of mails) {
    if (!snoozed.has(m.Id)) out[workspaceOf(m.Parent)].mail.push(m);
  }
  for (const t of due) {
    const c = byId[t.WhatId] || null;
    out[workspaceOf(c)].tasks.push({ id: t.Id, subject: t.Subject, date: t.ActivityDate, status: t.Status, created: t.CreatedDate,
      kind: taskKind(t.Subject), case: c, whatId: t.WhatId, group: t.ActivityDate < today ? 'late' : 'today' });
  }
  // reminders the app works out itself, on my own open requests (a task of the same kind of mine wins)
  const mine = new Set(due.filter((t) => taskKind(t.Subject) === 'receipt').map((t) => t.WhatId));
  const [rems, drafts] = await Promise.all([
    requestReminders(sf, today),
    // my requests written but not sent yet (status טיוטה); listed, not counted in the badge
    sf.query(`SELECT Id, CaseNumber, Subject, Account.Name, ContactEmail, CreatedDate, LastModifiedDate FROM Case
      WHERE OwnerId = '${me}' AND Status = 'טיוטה' AND ParentId = null AND IsClosed = false
        AND RecordType.DeveloperName IN ('requestRT', 'HTL_Request') ORDER BY LastModifiedDate DESC LIMIT 50`, 50),
  ]);
  out.foi.reminders = rems.filter((r) => !snoozed.has(r.id) && !(r.kind === 'receipt' && mine.has(r.case.Id)));
  out.foi.drafts = drafts;
  out.counts = { foi: out.foi.mail.length + out.foi.tasks.length + out.foi.reminders.length, general: out.general.mail.length + out.general.tasks.length };
  alertCache.set(me, { at: Date.now(), value: out });
  return out;
}

// ---------- request reminders ----------

// Two reminders on the user's own open FOI requests (root Cases of a request record type, sent, FOI or uncategorised), worked out
// from the record each time, not stored:
//  receipt  - 14 days or more since the request date, no receipt date, no linked reply and no incoming mail from
//             anyone but us; until the legal deadline (after it the follow-ups take over). Opens template 10.
//  deadline - the legal deadline (HTL_Legal_Deadline__c: 30 / 60 / 120 days and the section 13 stops) is today or
//             tomorrow. Opens the 08 reminder. Its id carries the date, so an extension alerts again.
// "Done" and snooze keep the id in the snoozes table (record_id "rr:<case>" / "dl:<case>:<date>").
export const RECEIPT_AFTER = 14;
export const REMINDER_ID = /^(rr:500[a-zA-Z0-9]{12,15}|dl:500[a-zA-Z0-9]{12,15}:\d{4}-\d{2}-\d{2})$/;
const OURS = /@(htl\.org\.il|octopus\.org\.il)$|^zomerg@gmail\.com$/i;
export const fromUs = (addr, ownerEmail) => {
  const a = String(addr || '').toLowerCase().trim();
  return !a || OURS.test(a) || (!!ownerEmail && a === String(ownerEmail).toLowerCase());
};

export async function requestReminders(sf, today = israelDay()) {
  const f = await pick(sf, ['Id', 'CaseNumber', 'Subject', 'Account.Name', 'Request_d__c', 'Receipt_d__c', 'HTL_Legal_Deadline__c',
    'HTL_Deadline_Status__c', 'HTL_Days_Left__c', 'IsClosed', 'Owner.Email', 'RecordType.DeveloperName']);
  // only the user's own requests: הצלחה's go to foi@htl.org.il, התמנון's to zomer@octopus.org.il (an admin sees every Case,
  // so visibility alone would mix them)
  const base = `FROM Case WHERE OwnerId = '${sf.session.sf_user_id}' AND IsClosed = false AND ParentId = null AND Request_d__c != null
    AND RecordType.DeveloperName IN ('requestRT', 'HTL_Request') AND Status NOT IN ('טיוטה', 'מתוזמנת')
    AND (HTL_Mail_Category__c = null OR HTL_Mail_Category__c = 'FOI')`;
  const [waiting, near] = await Promise.all([
    sf.query(`SELECT ${f.join(', ')} ${base} AND Receipt_d__c = null AND Request_d__c <= ${addDays(today, -RECEIPT_AFTER)}
      AND HTL_Legal_Deadline__c >= ${today} ORDER BY Request_d__c LIMIT 200`, 200),
    sf.query(`SELECT ${f.join(', ')} ${base} AND HTL_Legal_Deadline__c >= ${today} AND HTL_Legal_Deadline__c <= ${addDays(today, 1)}
      ORDER BY HTL_Legal_Deadline__c LIMIT 200`, 200),
  ]);
  // a request the authority already answered: a linked reply, or incoming mail on it that we didn't send
  const answered = new Set();
  for (let i = 0; i < waiting.length; i += 150) {
    const part = waiting.slice(i, i + 150);
    const ids = part.map((c) => `'${c.Id}'`).join(',');
    const owner = Object.fromEntries(part.map((c) => [c.Id, c.Owner?.Email]));
    const [kids, inbound] = await Promise.all([
      sf.query(`SELECT ParentId FROM Case WHERE ParentId IN (${ids})`, 2000),
      sf.query(`SELECT ParentId, FromAddress FROM EmailMessage WHERE ParentId IN (${ids}) AND Incoming = true`, 2000),
    ]);
    for (const k of kids) answered.add(k.ParentId);
    for (const m of inbound) if (!fromUs(m.FromAddress, owner[m.ParentId])) answered.add(m.ParentId);
  }
  const out = [];
  for (const c of waiting) {
    if (!answered.has(c.Id)) out.push({ id: `rr:${c.Id}`, kind: 'receipt', date: addDays(c.Request_d__c, RECEIPT_AFTER), case: c });
  }
  for (const c of near) out.push({ id: `dl:${c.Id}:${c.HTL_Legal_Deadline__c}`, kind: 'deadline', date: c.HTL_Legal_Deadline__c, case: c });
  return out;
}

const EMAIL_ID = /^02s[a-zA-Z0-9]{12}(?:[a-zA-Z0-9]{3})?$/;
export function emailIds(v) {
  if (!Array.isArray(v) || !v.length || v.length > 50 || !v.every((x) => EMAIL_ID.test(x))) throw new BadRequest('רשימת מיילים לא תקינה');
  return v;
}

// mark incoming emails read; a local dev session never marks anything read (it is the developer's own token)
export async function markRead(sf, ids) {
  emailIds(ids);
  if (!sf.session.refresh_enc) return { ok: true, dev: true };
  await Promise.all(ids.map((x) => sf.request('PATCH', `/sobjects/EmailMessage/${x}`, { Status: '1' })));
  forgetAlerts(sf.session.sf_user_id);
  return { ok: true };
}

// a Date for a wall-clock time in Israel on a given Israel day
export function israelTime(day, hhmm) {
  const guess = new Date(`${day}T${hhmm}:00Z`);
  const wall = (tz) => new Date(guess.toLocaleString('en-US', { timeZone: tz }));
  return new Date(guess.getTime() - (wall('Asia/Jerusalem') - wall('UTC')));
}
export const addDays = (day, n) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

// incoming email on the user's cases after a moment (oldest first), the htl-bridge /inbox pattern; quiet mail (court privilege
// notices) never makes a phone notification. Salesforce classifies it in the same transaction that saves the mail, so the
// category is already there when this reads it.
export async function newMail(sf, since, max = 100) {
  return sf.query(`SELECT Id, CreatedDate, ParentId, Parent.CaseNumber FROM EmailMessage WHERE Incoming = true
    AND Parent.OwnerId = '${sf.session.sf_user_id}' AND CreatedDate > ${since.toISOString()}${await notQuiet(sf)}
    ORDER BY CreatedDate ASC LIMIT ${max}`, max);
}

// still-unread emails among ids (a snooze that ends only re-alerts what wasn't read meanwhile)
export function unreadOf(sf, ids) {
  emailIds(ids);
  return sf.query(`SELECT Id, ParentId, Parent.CaseNumber FROM EmailMessage WHERE Id IN (${ids.map((x) => `'${x}'`).join(',')})
    AND Status = '0'`, 50);
}

// for the morning push: tasks due today (new from the 07:00 job, or snoozed to today), and how many are overdue
export async function morningTasks(sf) {
  const me = sf.session.sf_user_id;
  const base = `FROM Task WHERE OwnerId = '${me}' AND IsClosed = false AND ${NOT_EMAIL_LOG}`;
  const [today, late] = await Promise.all([
    sf.query(`SELECT Id, Subject, WhatId, What.Name, What.Type ${base} AND ActivityDate = TODAY ORDER BY CreatedDate LIMIT 50`, 50),
    count(sf, `SELECT COUNT() ${base} AND ActivityDate < TODAY`),
  ]);
  return { today: today.map((t) => ({ id: t.Id, kind: taskKind(t.Subject), caseId: t.What?.Type === 'Case' ? t.WhatId : null, caseNumber: t.What?.Type === 'Case' ? t.What.Name : null })), late };
}
