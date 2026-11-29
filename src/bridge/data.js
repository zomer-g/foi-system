// The reads behind the API. Every query is built here, and every query carries the owner clause of the token's
// Salesforce user: in this org Cases are Private with no roles and no sharing rules, so a user's cases are exactly
// the cases they own, and a reply Case always has the same owner as its request. A case number or email id that
// belongs to someone else is answered as "not found", so the API does not reveal that it exists.

import { recordUrl, VERSION } from './sf.js';

export const ID_RE = /^[a-zA-Z0-9]{15,18}$/;
export const CASE_NUMBER_RE = /^\d{1,10}$/;

export class NotFound extends Error {}
export class BadRequest extends Error {}

export function soqlString(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r');
}
// For LIKE: also escape the wildcards, so a search for "50%" is literal
const likeString = (s) => soqlString(s).replace(/%/g, '\\%').replace(/_/g, '\\_');
const soqlDatetime = (d) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');
// Salesforce answers date-times as 2026-11-03T08:00:00.000+0000; the API gives them as plain ISO with Z, which can be
// sent back in a URL without escaping the +
const isoTime = (t) => (t ? new Date(t).toISOString() : null);
const MAX_OFFSET = 2000; // SOQL OFFSET limit

const CASE_FIELDS = `Id, CaseNumber, Subject, Status, IsClosed, Account.Name, Authority_Ref__c, Request_d__c, Receipt_d__c,
  HTL_Legal_Deadline__c, HTL_Days_Left__c, HTL_Deadline_Status__c, HTL_Scheduled_Send__c, CreatedDate, LastModifiedDate, ClosedDate,
  ParentId, RecordType.DeveloperName, HTL_Email_Type__c, HTL_Bulk_Request__c, HTL_Bulk_Schedule__c`;
const EMAIL_FIELDS = `Id, Subject, FromName, FromAddress, ToAddress, CcAddress, MessageDate, CreatedDate, Incoming, HasAttachment,
  ParentId, Parent.CaseNumber, Parent.Subject, Parent.ParentId, Parent.Parent.CaseNumber, Parent.Parent.Subject,
  Parent.Account.Name, Parent.Parent.Account.Name, Parent.RecordType.DeveloperName, Parent.HTL_Email_Type__c, Parent.Request_d__c,
  Parent.HTL_Bulk_Request__c, Parent.HTL_Bulk_Schedule__c`;
// Statuses that are open in Salesforce terms but done in practice
const DONE_STATUSES = ['סגור', 'Merged', 'Closed'];
// A request created by a bulk schedule and not sent yet
const SCHEDULED_STATUS = 'מתוזמנת';

// Email-to-Case opens a Case for every incoming email (notifications, newsletters, replies the router did not link), and
// in this org those Cases have the same record type as requests and no Type. A Case is a request when it is an HTL
// request, the router classified it as one, it has a request date, or a bulk send or schedule created it. Reply
// Cases (ParentId set) belong to a request.
const REQUEST_DOC_TYPE = 'בקשה';
const requestCond = (pre = '') => `(${pre}RecordType.DeveloperName = 'HTL_Request' OR ${pre}HTL_Email_Type__c = '${REQUEST_DOC_TYPE}'
  OR ${pre}Request_d__c != null OR ${pre}HTL_Bulk_Request__c != null OR ${pre}HTL_Bulk_Schedule__c != null)`;
const isRequest = (c) => Boolean(c && (c.RecordType?.DeveloperName === 'HTL_Request' || c.HTL_Email_Type__c === REQUEST_DOC_TYPE
  || c.Request_d__c || c.HTL_Bulk_Request__c || c.HTL_Bulk_Schedule__c));
const KINDS = ['request', 'email', 'all'];
function kindParam(kind, dflt) {
  const k = kind || dflt;
  if (!KINDS.includes(k)) throw new BadRequest('kind must be request, email or all');
  return k;
}

export class Scope {
  constructor(userId) {
    if (!ID_RE.test(userId || '')) throw new Error('bad user id');
    this.userId = userId;
  }

  get caseOwner() {
    return `OwnerId = '${this.userId}'`;
  }

  get emailOwner() {
    return `Parent.OwnerId = '${this.userId}'`;
  }

  requestsSoql({ status = 'open', kind, q = '', limit = 50, offset = 0 } = {}) {
    const where = [this.caseOwner, 'ParentId = null'];
    const k = kindParam(kind, 'request');
    if (k === 'request') where.push(requestCond());
    else if (k === 'email') where.push(`(NOT ${requestCond()})`);
    if (status === 'open') where.push(`IsClosed = false AND Status NOT IN (${DONE_STATUSES.map((s) => `'${soqlString(s)}'`).join(',')})`);
    else if (status === 'closed') where.push(`(IsClosed = true OR Status IN (${DONE_STATUSES.map((s) => `'${soqlString(s)}'`).join(',')}))`);
    else if (status !== 'all') throw new BadRequest('status must be open, closed or all');
    const text = String(q || '').trim().slice(0, 100);
    if (text) {
      const like = `'%${likeString(text)}%'`;
      const parts = [`Subject LIKE ${like}`, `Account.Name LIKE ${like}`, `Authority_Ref__c = '${soqlString(text)}'`];
      if (CASE_NUMBER_RE.test(text)) parts.push(`CaseNumber = '${text.padStart(8, '0')}'`);
      where.push(`(${parts.join(' OR ')})`);
    }
    if (Number.parseInt(offset, 10) > MAX_OFFSET) {
      throw new BadRequest(`offset can be at most ${MAX_OFFSET}: narrow the list with q= (subject, authority or case number), or use /scheduled or /deadlines`);
    }
    return `SELECT ${CASE_FIELDS} FROM Case WHERE ${where.join(' AND ')} ORDER BY CreatedDate DESC LIMIT ${clamp(limit, 1, 100)} OFFSET ${clamp(offset, 0, MAX_OFFSET)}`;
  }

  // Thousands of old requests were never closed, so overdue ones count only back to `overdue` days (default 30)
  deadlinesSoql({ days = 7, overdue = 30 } = {}) {
    return `SELECT ${CASE_FIELDS} FROM Case WHERE ${this.caseOwner} AND ParentId = null AND IsClosed = false
      AND Status NOT IN (${DONE_STATUSES.map((s) => `'${soqlString(s)}'`).join(',')})
      AND HTL_Legal_Deadline__c != null AND HTL_Legal_Deadline__c <= NEXT_N_DAYS:${clamp(days, 0, 60)}
      AND HTL_Legal_Deadline__c >= LAST_N_DAYS:${clamp(overdue, 0, 365)}
      ORDER BY HTL_Legal_Deadline__c ASC LIMIT 200`;
  }

  scheduledSoql() {
    return `SELECT ${CASE_FIELDS}, HTL_Bulk_Schedule__r.Name, HTL_Bulk_Schedule__r.Status__c FROM Case
      WHERE ${this.caseOwner} AND ParentId = null AND IsClosed = false AND Status = '${SCHEDULED_STATUS}'
      ORDER BY HTL_Scheduled_Send__c ASC NULLS LAST LIMIT 200`;
  }

  // The request text (Description) only for tokens allowed to read bodies
  caseByNumberSoql(caseNumber, withBody = false) {
    if (!CASE_NUMBER_RE.test(caseNumber || '')) throw new BadRequest('bad case number');
    return `SELECT ${CASE_FIELDS}, Parent.CaseNumber${withBody ? ', Description' : ''} FROM Case WHERE ${this.caseOwner} AND CaseNumber = '${caseNumber.padStart(8, '0')}' LIMIT 1`;
  }

  repliesSoql(caseId) {
    if (!ID_RE.test(caseId)) throw new Error('bad case id');
    return `SELECT ${CASE_FIELDS} FROM Case WHERE ${this.caseOwner} AND ParentId = '${caseId}' ORDER BY CreatedDate ASC LIMIT 200`;
  }

  emailsOfSoql(caseIds) {
    if (!caseIds.length || !caseIds.every((id) => ID_RE.test(id))) throw new Error('bad case ids');
    return `SELECT ${EMAIL_FIELDS} FROM EmailMessage WHERE ${this.emailOwner} AND ParentId IN (${caseIds.map((id) => `'${id}'`).join(',')})
      ORDER BY MessageDate DESC NULLS LAST LIMIT 200`;
  }

  inboxSoql(since, kind = 'all') {
    const k = kindParam(kind, 'all');
    const onRequest = `(Parent.ParentId != null OR ${requestCond('Parent.')})`;
    const filter = k === 'request' ? ` AND ${onRequest}` : k === 'email' ? ` AND (NOT ${onRequest})` : '';
    return `SELECT ${EMAIL_FIELDS} FROM EmailMessage WHERE ${this.emailOwner} AND Incoming = true AND CreatedDate > ${soqlDatetime(since)}${filter}
      ORDER BY CreatedDate ASC LIMIT 200`;
  }

  emailBodySoql(emailId) {
    if (!ID_RE.test(emailId || '')) throw new BadRequest('bad email id');
    return `SELECT ${EMAIL_FIELDS}, TextBody, HtmlBody FROM EmailMessage WHERE ${this.emailOwner} AND Id = '${emailId}' LIMIT 1`;
  }
}

function clamp(n, min, max) {
  const v = Number.parseInt(n, 10);
  return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : min;
}

const num = (cn) => (cn ? String(cn).replace(/^0+/, '') : null);

export function requestRow(c) {
  return {
    caseNumber: num(c.CaseNumber),
    kind: c.ParentId || isRequest(c) ? 'request' : 'email',
    documentType: c.HTL_Email_Type__c || null,
    subject: c.Subject,
    authority: c.Account?.Name || null,
    status: c.Status,
    closed: Boolean(c.IsClosed) || DONE_STATUSES.includes(c.Status),
    authorityRef: c.Authority_Ref__c || null,
    requestDate: c.Request_d__c || null,
    receiptDate: c.Receipt_d__c || null,
    legalDeadline: c.HTL_Legal_Deadline__c || null,
    daysLeft: c.HTL_Days_Left__c ?? null,
    deadlineStatus: c.HTL_Deadline_Status__c || null,
    scheduledSend: isoTime(c.HTL_Scheduled_Send__c),
    createdAt: isoTime(c.CreatedDate),
    updatedAt: isoTime(c.LastModifiedDate),
    url: recordUrl(c.Id),
  };
}

export function emailRow(e) {
  // An email on a reply Case belongs to the request above it
  const onReply = Boolean(e.Parent?.ParentId);
  return {
    id: e.Id,
    direction: e.Incoming ? 'incoming' : 'outgoing',
    date: isoTime(e.MessageDate || e.CreatedDate),
    receivedAt: isoTime(e.CreatedDate),
    from: e.FromName ? `${e.FromName} <${e.FromAddress}>` : e.FromAddress,
    to: e.ToAddress,
    cc: e.CcAddress || null,
    subject: e.Subject,
    hasAttachments: Boolean(e.HasAttachment),
    caseKind: onReply || isRequest(e.Parent) ? 'request' : 'email',
    documentType: e.Parent?.HTL_Email_Type__c || null,
    caseNumber: num(e.Parent?.CaseNumber),
    requestCaseNumber: num(onReply ? e.Parent.Parent?.CaseNumber : e.Parent?.CaseNumber),
    requestSubject: onReply ? e.Parent.Parent?.Subject : e.Parent?.Subject,
    authority: (onReply ? e.Parent.Parent?.Account?.Name : e.Parent?.Account?.Name) || null,
    url: recordUrl(e.Id),
  };
}

const BODY_MAX = 20000;
export function bodyText(e) {
  let t = e.TextBody ?? e.Description;
  if (!t && e.HtmlBody) {
    t = e.HtmlBody.replace(/<(br|\/p|\/div|\/tr|\/li)[^>]*>/gi, '\n').replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  }
  t = (t || '').replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return t.length > BODY_MAX ? { text: t.slice(0, BODY_MAX), truncated: true } : { text: t, truncated: false };
}

// The read operations. `sf` is a SalesforceClient (or a fake in tests).
export async function listRequests(sf, scope, params) {
  return (await sf.query(scope.requestsSoql(params), 100)).map(requestRow);
}

export async function deadlines(sf, scope, params) {
  return (await sf.query(scope.deadlinesSoql(params), 200)).map(requestRow);
}

export async function scheduled(sf, scope) {
  return (await sf.query(scope.scheduledSoql(), 200)).map((c) => ({
    ...requestRow(c),
    schedule: c.HTL_Bulk_Schedule__r?.Name || null,
    scheduleStatus: c.HTL_Bulk_Schedule__r?.Status__c || null,
  }));
}

export async function requestDetail(sf, scope, caseNumber, withBody = false) {
  const [c] = await sf.query(scope.caseByNumberSoql(caseNumber, withBody), 1);
  if (!c) throw new NotFound('request not found');
  const replies = await sf.query(scope.repliesSoql(c.Id), 200);
  const emails = await sf.query(scope.emailsOfSoql([c.Id, ...replies.map((r) => r.Id)]), 200);
  return {
    ...requestRow(c),
    parentCaseNumber: num(c.Parent?.CaseNumber),
    ...(withBody ? { body: bodyText(c) } : {}),
    replies: replies.map(requestRow),
    emails: emails.map(emailRow),
  };
}

export async function inbox(sf, scope, sinceParam, now = new Date(), kind = 'all') {
  const floor = new Date(now.getTime() - 30 * 86400_000); // widened from 14 days (28.11.2026) so Instinct can catch up
  // A + sent unescaped in the query string arrives as a space
  let since = sinceParam ? new Date(String(sinceParam).trim().replace(/ /g, '+')) : new Date(now.getTime() - 86400_000);
  if (Number.isNaN(since.getTime())) throw new BadRequest('since must be an ISO date-time');
  if (since < floor) since = floor;
  const items = (await sf.query(scope.inboxSoql(since, kind), 200)).map(emailRow);
  return { since: since.toISOString(), next: items.length ? items[items.length - 1].receivedAt : since.toISOString(), items };
}

// ---------- files ----------
// Salesforce Files (ContentDocument, linked to the request, its replies or their emails) and old-style Attachments on
// the emails. Listing is metadata for any token; the bytes need a token allowed to read bodies (index.js).

export const FILE_MAX = 25 * 1024 * 1024;
const FILE_ID_RE = /^(068|00P)[a-zA-Z0-9]{12}([a-zA-Z0-9]{3})?$/;
const idList = (ids) => ids.map((id) => {
  if (!ID_RE.test(id)) throw new Error('bad id');
  return `'${id}'`;
}).join(',');
const MIME = {
  pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', csv: 'text/csv',
  txt: 'text/plain', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', zip: 'application/zip',
  eml: 'message/rfc822', msg: 'application/vnd.ms-outlook', html: 'text/html', htm: 'text/html', odt: 'application/vnd.oasis.opendocument.text',
};
export const mimeOf = (name, given) => (given && given !== 'application/octet-stream' ? given
  : MIME[String(name).split('.').pop().toLowerCase()] || 'application/octet-stream');
const fileName = (title, ext) => (ext && !String(title).toLowerCase().endsWith(`.${String(ext).toLowerCase()}`) ? `${title}.${ext}` : title);

// cases: [{Id, CaseNumber}], emails: email records of those cases (from queries limited to the token's user)
export async function filesOf(sf, cases, emails) {
  const caseNo = new Map(cases.map((c) => [c.Id, num(c.CaseNumber)]));
  const emailCase = new Map(emails.map((e) => [e.Id, num(e.Parent?.CaseNumber)]));
  const owners = [...caseNo.keys(), ...emailCase.keys()];
  const out = [];
  if (owners.length) {
    const links = await sf.query(`SELECT ContentDocumentId, LinkedEntityId, ContentDocument.Title, ContentDocument.FileExtension,
      ContentDocument.ContentSize, ContentDocument.LatestPublishedVersionId, ContentDocument.CreatedDate
      FROM ContentDocumentLink WHERE LinkedEntityId IN (${idList(owners)})`, 2000);
    const seen = new Set();
    for (const l of links) {
      const d = l.ContentDocument || {};
      if (seen.has(l.ContentDocumentId) || !d.LatestPublishedVersionId) continue;
      seen.add(l.ContentDocumentId);
      const onEmail = emailCase.has(l.LinkedEntityId);
      out.push({
        id: d.LatestPublishedVersionId, name: fileName(d.Title, d.FileExtension), size: d.ContentSize ?? null,
        createdAt: isoTime(d.CreatedDate), caseNumber: onEmail ? emailCase.get(l.LinkedEntityId) : caseNo.get(l.LinkedEntityId),
        emailId: onEmail ? l.LinkedEntityId : null,
      });
    }
  }
  if (emailCase.size) {
    const atts = await sf.query(`SELECT Id, Name, BodyLength, ParentId, CreatedDate FROM Attachment
      WHERE ParentId IN (${idList([...emailCase.keys()])})`, 2000);
    for (const a of atts) {
      out.push({ id: a.Id, name: a.Name, size: a.BodyLength ?? null, createdAt: isoTime(a.CreatedDate), caseNumber: emailCase.get(a.ParentId), emailId: a.ParentId });
    }
  }
  return out.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

export async function requestFiles(sf, scope, caseNumber) {
  const [c] = await sf.query(scope.caseByNumberSoql(caseNumber), 1);
  if (!c) throw new NotFound('request not found');
  const replies = await sf.query(scope.repliesSoql(c.Id), 200);
  const cases = [c, ...replies];
  const emails = await sf.query(scope.emailsOfSoql(cases.map((x) => x.Id)), 200);
  return { caseNumber: num(c.CaseNumber), items: await filesOf(sf, cases, emails) };
}

// Is one of these records (Cases or EmailMessages) the token user's own?
async function ownsAny(sf, scope, ids) {
  const cases = ids.filter((id) => id.startsWith('500'));
  const emails = ids.filter((id) => id.startsWith('02s'));
  if (cases.length && (await sf.query(`SELECT Id FROM Case WHERE ${scope.caseOwner} AND Id IN (${idList(cases)}) LIMIT 1`, 1)).length) return true;
  if (emails.length && (await sf.query(`SELECT Id FROM EmailMessage WHERE ${scope.emailOwner} AND Id IN (${idList(emails)}) LIMIT 1`, 1)).length) return true;
  return false;
}

// → { name, type, data }. Someone else's file is "not found", like a case number.
export async function fileDownload(sf, scope, id) {
  if (!FILE_ID_RE.test(id || '')) throw new BadRequest('bad file id');
  if (id.startsWith('068')) {
    const [v] = await sf.query(`SELECT Id, Title, FileExtension, ContentDocumentId, ContentSize FROM ContentVersion WHERE Id = '${id}' LIMIT 1`, 1);
    if (!v) throw new NotFound('file not found');
    const links = await sf.query(`SELECT LinkedEntityId FROM ContentDocumentLink WHERE ContentDocumentId = '${v.ContentDocumentId}'`, 200);
    if (!(await ownsAny(sf, scope, links.map((l) => l.LinkedEntityId)))) throw new NotFound('file not found');
    if (v.ContentSize > FILE_MAX) throw new BadRequest('file larger than 25MB');
    const name = fileName(v.Title, v.FileExtension);
    return { name, type: mimeOf(name), data: await sf.binary(`/services/data/v${VERSION}/sobjects/ContentVersion/${id}/VersionData`, FILE_MAX) };
  }
  const [a] = await sf.query(`SELECT Id, Name, ContentType, BodyLength, ParentId FROM Attachment WHERE Id = '${id}' LIMIT 1`, 1);
  if (!a || !(await ownsAny(sf, scope, [a.ParentId]))) throw new NotFound('file not found');
  if (a.BodyLength > FILE_MAX) throw new BadRequest('file larger than 25MB');
  return { name: a.Name, type: mimeOf(a.Name, a.ContentType), data: await sf.binary(`/services/data/v${VERSION}/sobjects/Attachment/${id}/Body`, FILE_MAX) };
}

export async function emailBody(sf, scope, emailId) {
  const [e] = await sf.query(scope.emailBodySoql(emailId), 1);
  if (!e) throw new NotFound('email not found');
  return { ...emailRow(e), ...bodyText(e) };
}
