import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Scope, BadRequest, NotFound, requestDetail, scheduled, inbox, emailBody, soqlString, bodyText, requestRow, emailRow } from '../../src/bridge/data.js';

const A = '0058d00000285wPAAQ';
const B = '0058d0000028M4DAAU';

// A fake Salesforce that applies the owner clause the way SOQL would, over a small in-memory org
function fakeSf(cases, emails) {
  const calls = [];
  const owner = (soql) => /OwnerId = '([a-zA-Z0-9]+)'/.exec(soql)[1];
  return {
    calls,
    async query(soql) {
      calls.push(soql);
      const u = owner(soql);
      if (/FROM EmailMessage/.test(soql)) {
        const byId = /Id = '([a-zA-Z0-9]+)' LIMIT 1/.exec(soql)?.[1];
        const parents = [...(/ParentId IN \(([^)]*)\)/.exec(soql)?.[1] || '').matchAll(/'([^']+)'/g)].map((m) => m[1]);
        return emails.filter((e) => cases.find((c) => c.Id === e.ParentId).OwnerId === u)
          .filter((e) => (byId ? e.Id === byId : true))
          .filter((e) => (parents.length ? parents.includes(e.ParentId) : true))
          .filter((e) => (/Incoming = true/.test(soql) ? e.Incoming : true));
      }
      const num = /CaseNumber = '(\d+)'/.exec(soql)?.[1];
      const status = /Status = '([^']+)'/.exec(soql)?.[1];
      const parent = /ParentId = '([a-zA-Z0-9]+)'/.exec(soql)?.[1];
      return cases.filter((c) => c.OwnerId === u)
        .filter((c) => (num ? c.CaseNumber === num : true))
        .filter((c) => (parent ? c.ParentId === parent : true))
        .filter((c) => (status ? c.Status === status : true))
        .map((c) => (/Description/.test(soql) ? c : { ...c, Description: undefined }));
    },
  };
}

const CASES = [
  { Id: '500000000000001AAA', CaseNumber: '00000101', Subject: 'בקשה של א', OwnerId: A, ParentId: null, Description: 'נוסח הבקשה של א',
    CreatedDate: '2026-11-01T08:00:00.000+0000' },
  { Id: '500000000000002AAA', CaseNumber: '00000102', Subject: 'מענה לבקשה של א', OwnerId: A, ParentId: '500000000000001AAA', Parent: { CaseNumber: '00000101' } },
  { Id: '500000000000003AAA', CaseNumber: '00000201', Subject: 'בקשה של ב', OwnerId: B, ParentId: null },
  { Id: '500000000000004AAA', CaseNumber: '00000103', Subject: 'מתוזמנת מאוחרת', OwnerId: A, ParentId: null, Status: 'מתוזמנת',
    HTL_Scheduled_Send__c: '2026-11-15T06:00:00.000+0000', HTL_Bulk_Schedule__r: { Name: 'רשות המסים ג', Status__c: 'פעיל' } },
  { Id: '500000000000005AAA', CaseNumber: '00000104', Subject: 'מתוזמנת קרובה', OwnerId: A, ParentId: null, Status: 'מתוזמנת',
    HTL_Scheduled_Send__c: '2026-11-04T06:45:00.000+0000', HTL_Bulk_Schedule__r: { Name: 'רשות המסים ב', Status__c: 'מושהה' } },
  { Id: '500000000000006AAA', CaseNumber: '00000202', Subject: 'מתוזמנת של ב', OwnerId: B, ParentId: null, Status: 'מתוזמנת',
    HTL_Scheduled_Send__c: '2026-11-05T06:00:00.000+0000' },
];
const EMAILS = [
  { Id: '02s000000000001AAA', ParentId: '500000000000002AAA', Incoming: true, Subject: 'מענה', TextBody: 'גוף א', CreatedDate: '2026-11-03T08:00:00.000+0000',
    Parent: { CaseNumber: '00000102', ParentId: '500000000000001AAA', Parent: { CaseNumber: '00000101', Subject: 'בקשה של א', Account: { Name: 'משרד' } } } },
  { Id: '02s000000000002AAA', ParentId: '500000000000003AAA', Incoming: true, Subject: 'מענה לב', TextBody: 'גוף ב', CreatedDate: '2026-11-03T09:00:00.000+0000',
    Parent: { CaseNumber: '00000201', ParentId: null } },
];

test('every query carries the owner clause of the scope user', () => {
  const s = new Scope(A);
  const all = [
    s.requestsSoql(), s.requestsSoql({ status: 'all', q: "x' OR OwnerId != null" }), s.requestsSoql({ status: 'closed' }), s.deadlinesSoql(),
    s.caseByNumberSoql('101'), s.repliesSoql('500000000000001AAA'), s.emailsOfSoql(['500000000000001AAA']),
    s.inboxSoql(new Date()), s.emailBodySoql('02s000000000001AAA'), s.scheduledSoql(), s.caseByNumberSoql('101', true),
    s.requestsSoql({ kind: 'email' }), s.requestsSoql({ kind: 'all' }), s.inboxSoql(new Date(), 'request'), s.inboxSoql(new Date(), 'email'),
  ];
  for (const q of all) {
    // first condition of the WHERE, AND-ed with everything else, so no other condition can widen it
    assert.match(q, new RegExp(`WHERE (Parent\\.)?OwnerId = '${A}' AND `), q);
    assert.equal(q.match(/\bWHERE\b/g).length, 1, 'no subquery');
  }
});

test('search text cannot break out of the string literal', () => {
  const q = new Scope(A).requestsSoql({ q: "a' OR Subject LIKE '%" });
  assert.ok(q.includes("Subject LIKE '%a\\' OR Subject LIKE \\'\\%%'"), q);
  assert.equal(soqlString("\\'"), "\\\\\\'");
});

test('bad ids and parameters are refused', () => {
  assert.throws(() => new Scope("x' OR '1'='1"));
  assert.throws(() => new Scope(A).caseByNumberSoql('1 OR 1'), BadRequest);
  assert.throws(() => new Scope(A).emailBodySoql("02s' OR Id != '"), BadRequest);
  assert.throws(() => new Scope(A).requestsSoql({ status: 'everything' }), BadRequest);
  // OFFSET above 2000 is refused rather than silently repeating the last page
  assert.throws(() => new Scope(A).requestsSoql({ offset: 2100 }), BadRequest);
  assert.match(new Scope(A).requestsSoql({ offset: 2000 }), /OFFSET 2000$/);
});

test('limits are clamped', () => {
  const q = new Scope(A).requestsSoql({ limit: 100000, offset: -5 });
  assert.match(q, /LIMIT 100 OFFSET 0$/);
});

test('a user sees their request with its reply and emails', async () => {
  const d = await requestDetail(fakeSf(CASES, EMAILS), new Scope(A), '101');
  assert.equal(d.caseNumber, '101');
  assert.deepEqual(d.replies.map((r) => r.caseNumber), ['102']);
  assert.deepEqual(d.emails.map((e) => e.id), ['02s000000000001AAA']);
  assert.equal(d.emails[0].requestCaseNumber, '101');
  assert.equal(d.emails[0].authority, 'משרד');
  assert.equal(d.createdAt, '2026-11-01T08:00:00.000Z', 'date-times are plain ISO');
  assert.equal(d.body, undefined, 'no request text without the bodies flag');
  const withBody = await requestDetail(fakeSf(CASES, EMAILS), new Scope(A), '101', true);
  assert.deepEqual(withBody.body, { text: 'נוסח הבקשה של א', truncated: false });
});

test('scheduled requests: only the user own, soonest send first', async () => {
  const items = await scheduled(fakeSf(CASES, EMAILS), new Scope(A));
  assert.deepEqual(items.map((r) => r.caseNumber).sort(), ['103', '104']);
  const near = items.find((r) => r.caseNumber === '104');
  assert.equal(near.scheduledSend, '2026-11-04T06:45:00.000Z');
  assert.equal(near.schedule, 'רשות המסים ב');
  assert.equal(near.scheduleStatus, 'מושהה');
  assert.match(new Scope(A).scheduledSoql(), /ORDER BY HTL_Scheduled_Send__c ASC/);
});

test("another user's request and email are not found", async () => {
  const sf = fakeSf(CASES, EMAILS);
  await assert.rejects(requestDetail(sf, new Scope(B), '101'), NotFound);
  await assert.rejects(emailBody(sf, new Scope(B), '02s000000000001AAA'), NotFound);
  await assert.rejects(emailBody(sf, new Scope(A), '02s000000000002AAA'), NotFound);
});

test('the inbox holds only the user own emails, with a polling cursor', async () => {
  const now = new Date('2026-11-03T12:00:00Z');
  const a = await inbox(fakeSf(CASES, EMAILS), new Scope(A), '2026-11-03T00:00:00Z', now);
  assert.deepEqual(a.items.map((e) => e.id), ['02s000000000001AAA']);
  assert.equal(a.next, '2026-11-03T08:00:00.000Z');
  // the old Salesforce form with an unescaped + (arrives as a space) is still accepted
  const legacy = await inbox(fakeSf(CASES, EMAILS), new Scope(A), '2026-11-03T00:00:00.000 0000', now);
  assert.equal(legacy.since, '2026-11-03T00:00:00.000Z');
  const b = await inbox(fakeSf(CASES, EMAILS), new Scope(B), undefined, now);
  assert.deepEqual(b.items.map((e) => e.id), ['02s000000000002AAA']);
  const old = await inbox(fakeSf([], []), new Scope(A), '2020-01-01T00:00:00Z', now);
  assert.equal(old.since, '2026-10-04T12:00:00.000Z', 'at most 30 days back');
  await assert.rejects(inbox(fakeSf([], []), new Scope(A), 'yesterday', now), BadRequest);
});

test('requests are told apart from cases opened by plain incoming email', () => {
  const s = new Scope(A);
  assert.match(s.requestsSoql(), /RecordType\.DeveloperName = 'HTL_Request' OR HTL_Email_Type__c = 'בקשה'/, 'requests only by default');
  assert.match(s.requestsSoql({ kind: 'email' }), /\(NOT \(RecordType/);
  assert.doesNotMatch(s.requestsSoql({ kind: 'all' }), /HTL_Request/);
  assert.throws(() => s.requestsSoql({ kind: 'spam' }), BadRequest);
  assert.doesNotMatch(s.inboxSoql(new Date()), /HTL_Request/, 'the inbox keeps everything by default');
  assert.match(s.inboxSoql(new Date(), 'request'), /AND \(Parent\.ParentId != null OR \(Parent\.RecordType/);
  assert.match(s.inboxSoql(new Date(), 'email'), /AND \(NOT \(Parent\.ParentId != null/);

  assert.equal(requestRow({ RecordType: { DeveloperName: 'HTL_Request' } }).kind, 'request');
  assert.equal(requestRow({ RecordType: { DeveloperName: 'requestRT' }, HTL_Bulk_Request__c: 'a0X000000000001AAA' }).kind, 'request');
  assert.equal(requestRow({ RecordType: { DeveloperName: 'requestRT' }, Request_d__c: '2022-03-01' }).kind, 'request');
  assert.equal(requestRow({ RecordType: { DeveloperName: 'requestRT' }, ParentId: '500000000000001AAA' }).kind, 'request', 'a reply case');
  const noise = requestRow({ RecordType: { DeveloperName: 'requestRT' }, HTL_Email_Type__c: 'מייל מערכת' });
  assert.equal(noise.kind, 'email');
  assert.equal(noise.documentType, 'מייל מערכת');
  assert.equal(emailRow({ Parent: { RecordType: { DeveloperName: 'requestRT' } } }).caseKind, 'email');
  assert.equal(emailRow({ Parent: { ParentId: '500000000000001AAA', Parent: {} } }).caseKind, 'request');
});

test('html bodies become text and long ones are cut', () => {
  assert.equal(bodyText({ HtmlBody: '<p>שלום&nbsp;רב</p><div>תודה</div>' }).text, 'שלום רב\nתודה');
  const long = bodyText({ TextBody: 'א'.repeat(25000) });
  assert.equal(long.text.length, 20000);
  assert.ok(long.truncated);
});
