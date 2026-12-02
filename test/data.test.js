import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as data from '../src/data.js';

// a fake Salesforce client: records the SOQL it is asked, answers describe with a chosen field list
let users = 0;
function fakeSf(fields, answers = {}) {
  const calls = [];
  users += 1;
  return {
    calls,
    base: 'https://htl3.my.salesforce.com',
    session: { sf_user_id: `005${String(users).padStart(3, '0')}TESTUSERAAA` },
    get: async (p) => {
      if (p.includes('/describe')) return { fields: fields.map((name) => ({ name })), recordTypeInfos: [] };
      calls.push(p);
      return { totalSize: 3, records: [] };
    },
    query: async (q) => { calls.push(q); return answers.query || []; },
    request: async (m, p, b) => { calls.push([m, p, b]); return {}; },
    apex: async (b) => { calls.push(b); return { ok: true }; },
  };
}

test('case queries leave out fields hidden by field-level security', async () => {
  const sf = fakeSf(['Id', 'CaseNumber', 'Subject', 'Status', 'IsClosed', 'CreatedDate', 'ParentId', 'AccountId', 'RecordTypeId']);
  await data.cases(sf, { q: '' });
  const soql = sf.calls[0];
  assert.match(soql, /Account\.Name/);
  assert.doesNotMatch(soql, /HTL_Legal_Deadline__c/);
  assert.match(soql, /OwnerId = '/);
});

test('search text is escaped and a number also matches the case number', async () => {
  const sf = fakeSf(['Id', 'CaseNumber', 'Subject', 'AccountId', 'Authority_Ref__c', 'RecordTypeId']);
  await data.cases(sf, { q: "37835' OR Name LIKE '%" });
  assert.match(sf.calls[0], /\' OR Name/);
  const sf2 = fakeSf(['Id', 'CaseNumber', 'Subject', 'AccountId', 'RecordTypeId']);
  await data.cases(sf2, { q: '37835' });
  assert.match(sf2.calls[0], /CaseNumber = '00037835'/);
});

test('deadlines say so when the user cannot see the deadline field', async () => {
  const sf = fakeSf(['Id', 'CaseNumber']);
  assert.deepEqual(await data.deadlines(sf, {}), { due: [], scheduled: [], hidden: true });
});

test('inbox filters: unread, category, scope and a bad date', async () => {
  const sf = fakeSf(['Id', 'CaseNumber', 'Subject', 'Status', 'IsClosed', 'ParentId', 'AccountId', 'HTL_Mail_Category__c', 'HTL_Email_Type__c']);
  await data.inbox(sf, { unread: '1', category: 'FOI' });
  assert.match(sf.calls[0], /Status = '0'/);
  assert.match(sf.calls[0], /Parent\.HTL_Mail_Category__c = 'FOI'/);
  assert.match(sf.calls[0], /Parent\.OwnerId = '/);
  await data.inbox(sf, { category: "x' OR '1'='1", scope: 'all' });
  assert.doesNotMatch(sf.calls[1], /x' OR/);
  assert.doesNotMatch(sf.calls[1], /OwnerId/);
  await assert.rejects(data.inbox(sf, { before: 'nope' }), data.BadRequest);
});

test('court privilege notices ("עדכונים") stay out of the inbox, alerts, the badge and push, but can be listed', async () => {
  const NOT_QUIET = /\(Parent\.HTL_Mail_Category__c = null OR Parent\.HTL_Mail_Category__c != 'Confidentiality_Notice'\)/;
  const sf = fakeSf(['Id', 'CaseNumber', 'Subject', 'Status', 'IsClosed', 'ParentId', 'AccountId', 'RecordTypeId', 'HTL_Mail_Category__c', 'HTL_Email_Type__c']);
  await data.inbox(sf, {});
  assert.match(sf.calls.at(-1), NOT_QUIET, 'the main inbox');
  await data.inbox(sf, { category: 'FOI' });
  assert.doesNotMatch(sf.calls.at(-1), NOT_QUIET);
  await data.inbox(sf, { category: data.QUIET, scope: 'all' });
  assert.match(sf.calls.at(-1), /Parent\.HTL_Mail_Category__c = 'Confidentiality_Notice'/, 'the updates view');
  assert.doesNotMatch(sf.calls.at(-1), NOT_QUIET);
  await data.unreadCount(sf);
  assert.match(decodeURIComponent(sf.calls.at(-1)), NOT_QUIET, 'the unread badge');
  await data.newMail(sf, new Date('2026-12-01T00:00:00Z'), 50);
  assert.match(sf.calls.at(-1), NOT_QUIET, 'phone notifications');
  const n = sf.calls.length;
  await data.alerts(sf);
  assert.match(sf.calls.slice(n).find((q) => typeof q === 'string' && q.includes('FROM EmailMessage')), NOT_QUIET, 'the alerts');
});

test('without the category field the quiet filter is left out instead of failing', async () => {
  const sf = fakeSf(['Id', 'CaseNumber', 'Subject', 'ParentId']);
  await data.inbox(sf, {});
  await data.newMail(sf, new Date('2026-12-01T00:00:00Z'));
  assert.ok(sf.calls.every((q) => !String(q).includes('HTL_Mail_Category__c')));
});

test('only whitelisted fields can be edited, and ids are checked', async () => {
  const sf = fakeSf([]);
  await assert.rejects(data.updateCase(sf, '500Q500000ul1i3IAA', { OwnerId: '005' }), data.BadRequest);
  await assert.rejects(data.updateCase(sf, 'bad id', { Status: 'New' }), data.BadRequest);
  const out = await data.updateCase(sf, '500Q500000ul1i3IAA', { Status: 'New', Receipt_d__c: '' });
  assert.deepEqual(out.changed, ['Status', 'Receipt_d__c']);
  assert.deepEqual(sf.calls[0][2], { Status: 'New', Receipt_d__c: null });
});

test('the Apex proxy only passes known actions', async () => {
  const sf = fakeSf([]);
  await assert.rejects(data.apex(sf, { action: 'deleteEverything', caseId: '500Q500000ul1i3IAA' }), data.BadRequest);
  await assert.rejects(data.apex(sf, { action: 'send', caseId: "x'" }), data.BadRequest);
  assert.deepEqual(await data.apex(sf, { action: 'panel', caseId: '500Q500000ul1i3IAA' }), { ok: true });
});

test('setting a mail type: a valid mail id and a short type', async () => {
  const sf = fakeSf([]);
  const caseId = '500Q500000ul1i3IAA';
  assert.deepEqual(await data.apex(sf, { action: 'emailTypes', caseId }), { ok: true });
  await assert.rejects(data.apex(sf, { action: 'emailType', caseId, emailId: "x'", type: 'אישור קבלה' }), data.BadRequest);
  await assert.rejects(data.apex(sf, { action: 'emailType', caseId, emailId: '02sQ500000qcHErIAM', type: '' }), data.BadRequest);
  await assert.rejects(data.apex(sf, { action: 'emailType', caseId, emailId: '02sQ500000qcHErIAM', type: 'x'.repeat(41) }), data.BadRequest);
  assert.deepEqual(await data.apex(sf, { action: 'emailType', caseId, emailId: '02sQ500000qcHErIAM', type: 'אישור קבלה' }), { ok: true });
  assert.ok(data.APEX_WRITES.has('emailType'));
});

test('search escapes SOSL and looks up a case number', async () => {
  assert.equal(data.soslEsc('a-b (c) "d"'), String.raw`a\-b \(c\) \"d\"`);
  const sf = fakeSf(['Id', 'CaseNumber', 'Subject', 'RecordTypeId']);
  sf.get = async (p) => {
    if (p.includes('/describe')) return { fields: ['Id', 'CaseNumber', 'Subject', 'RecordTypeId'].map((name) => ({ name })) };
    sf.calls.push(p);
    return { searchRecords: [{ attributes: { type: 'Account' }, Id: '001000000000001AAA', Name: 'רשות' }] };
  };
  const r = await data.search(sf, { q: '12849', scope: 'foi' });
  assert.equal(r.accounts.length, 1);
  assert.match(decodeURIComponent(sf.calls.find((c) => c.startsWith('/search'))), /RecordType\.DeveloperName IN/);
  assert.match(sf.calls.find((c) => typeof c === 'string' && c.startsWith('SELECT')), /CaseNumber = '00012849'/);
  await assert.rejects(data.search(sf, { q: 'a' }), data.BadRequest);
});

test('intake keeps the router rule: unlinked typed replies or FOI-classified mail', async () => {
  const sf = fakeSf(['Id', 'CaseNumber', 'Subject', 'RecordTypeId', 'HTL_Email_Type__c', 'HTL_Mail_Category__c']);
  await data.intake(sf, { scope: 'all' });
  assert.match(sf.calls[0], /ParentId = null AND IsClosed = false/);
  assert.match(sf.calls[0], /NOT IN \('בקשה', 'מייל מערכת'\)/);
  assert.match(sf.calls[0], /HTL_Mail_Category__c = 'FOI'/);
  assert.doesNotMatch(sf.calls[0], /OwnerId =/);
});

test('apex actions are whitelisted and their ids checked', async () => {
  const sf = fakeSf([]);
  await assert.rejects(data.apex(sf, { action: 'deleteEverything' }), data.BadRequest);
  await assert.rejects(data.apex(sf, { action: 'panel' }), data.BadRequest);
  await assert.rejects(data.apex(sf, { action: 'bulkSend', req: { accountIds: ["x' OR 1=1"] } }), data.BadRequest);
  await data.apex(sf, { action: 'bulkPreview', req: { accountIds: ['001000000000001AAA'], subject: 's' } });
  await data.apex(sf, { action: 'schedules' });
  assert.equal(sf.calls.length, 2);
});

test('tasks leave out logged emails and are grouped by Israel day', async () => {
  const sf = fakeSf(['Id', 'CaseNumber', 'Subject', 'AccountId', 'HTL_Legal_Deadline__c']);
  const today = data.israelDay();
  sf.query = async (q) => {
    sf.calls.push(q);
    if (q.includes('FROM Task')) {
      return [
        { Id: '00T000000000001AAA', Subject: 'חלף המועד לפי סעיף 7 - א', ActivityDate: '2020-01-01', WhatId: '500000000000001AAA', What: { Type: 'Case' } },
        { Id: '00T000000000002AAA', Subject: 'לשלוח בקשה לאישור קבלה - ב', ActivityDate: today, WhatId: '500000000000001AAA', What: { Type: 'Case' } },
        { Id: '00T000000000003AAA', Subject: 'משהו', ActivityDate: null, WhatId: null },
      ];
    }
    return [{ Id: '500000000000001AAA', CaseNumber: '00012345' }];
  };
  const r = await data.tasks(sf, {});
  assert.match(sf.calls[0], /NOT Subject LIKE 'Email:%'/);
  assert.match(sf.calls[0], /OwnerId = '/);
  assert.deepEqual(r.items.map((t) => [t.kind, t.group]), [['overdue', 'late'], ['receipt', 'today'], ['other', 'later']]);
  assert.equal(r.items[0].case.CaseNumber, '00012345');
});

test('task updates: only done or a valid date, only Task ids', async () => {
  const sf = fakeSf([]);
  await assert.rejects(data.updateTask(sf, '500000000000001AAA', { done: true }), data.BadRequest);
  await assert.rejects(data.updateTask(sf, '00T000000000001AAA', { date: '2026-13-45x' }), data.BadRequest);
  await assert.rejects(data.updateTask(sf, '00T000000000001AAA', { Subject: 'x' }), data.BadRequest);
  await data.updateTask(sf, '00T000000000001AAA', { done: true });
  await data.updateTask(sf, '00T000000000001AAA', { date: '2026-11-10' });
  assert.deepEqual(sf.calls.map((c) => c[2]), [{ Status: 'Completed' }, { ActivityDate: '2026-11-10' }]);
});

test('alerts split by workspace, snoozed mail left out, email ids checked', async () => {
  assert.equal(data.workspaceOf({ RecordType: { DeveloperName: 'HTL_Request' }, Request_d__c: '2026-11-01' }), 'foi');
  assert.equal(data.workspaceOf({ RecordType: { DeveloperName: 'requestRT' }, HTL_Email_Type__c: 'מענה' }), 'foi');
  // an old case of the request record type that was never a request (no date, no document type): not FOI
  assert.equal(data.workspaceOf({ RecordType: { DeveloperName: 'requestRT' } }), 'general');
  assert.equal(data.workspaceOf({ RecordType: { DeveloperName: 'requestRT' }, Request_d__c: '2026-11-01', HTL_Mail_Category__c: 'Spam' }), 'general');
  assert.equal(data.workspaceOf({ RecordType: { DeveloperName: 'generalRT' }, ParentId: '500000000000001AAA' }), 'foi');
  assert.equal(data.workspaceOf({ RecordType: { DeveloperName: 'generalRT' } }), 'general');
  assert.equal(data.workspaceOf(null), 'general');
  const sf = fakeSf(['Id', 'CaseNumber', 'RecordTypeId', 'ParentId']);
  sf.query = async (q) => {
    sf.calls.push(q);
    if (q.includes('FROM EmailMessage')) {
      return [
        { Id: '02s000000000001AAA', Parent: { RecordType: { DeveloperName: 'requestRT' }, Request_d__c: '2026-11-01' } },
        { Id: '02s000000000002AAA', Parent: { RecordType: { DeveloperName: 'generalRT' } } },
        { Id: '02s000000000003AAA', Parent: { RecordType: { DeveloperName: 'requestRT' }, Request_d__c: '2026-11-01' } },
      ];
    }
    return [];
  };
  const a = await data.alerts(sf, new Set(['02s000000000003AAA']));
  assert.match(sf.calls[0], /Status = '0'/);
  assert.deepEqual(a.counts, { foi: 1, general: 1 });
  assert.throws(() => data.emailIds(["02s' OR 1=1"]), data.BadRequest);
  assert.equal(data.israelTime('2026-11-06', '08:00').toISOString(), '2026-11-06T06:00:00.000Z');
});

test('request reminders: receipt after 14 days unless the authority wrote, deadline today or tomorrow', async () => {
  const sf = fakeSf(['Id', 'CaseNumber', 'Subject', 'Request_d__c', 'Receipt_d__c', 'HTL_Legal_Deadline__c', 'IsClosed']);
  const c = (n, extra) => ({ Id: `500Q5000000000${n}AAA`, CaseNumber: `0000${n}`, Owner: { Email: 'zomer@octopus.org.il' }, ...extra });
  sf.query = async (q) => {
    sf.calls.push(q);
    if (q.includes('Receipt_d__c = null')) return [c(1, { Request_d__c: '2026-10-20' }), c(2, { Request_d__c: '2026-10-20' }), c(3, { Request_d__c: '2026-10-20' }), c(4, { Request_d__c: '2026-10-20' })];
    if (q.includes('HTL_Legal_Deadline__c <=')) return [c(5, { HTL_Legal_Deadline__c: '2026-11-16' })];
    if (q.startsWith('SELECT ParentId FROM Case')) return [{ ParentId: c(2).Id }];
    if (q.includes('FROM EmailMessage')) return [{ ParentId: c(3).Id, FromAddress: 'meyda@education.gov.il' }, { ParentId: c(4).Id, FromAddress: 'zomer@octopus.org.il' }];
    return [];
  };
  const r = await data.requestReminders(sf, '2026-11-15');
  assert.match(sf.calls[0], /Request_d__c <= 2026-11-01/);
  assert.match(sf.calls[0], new RegExp(`OwnerId = '${sf.session.sf_user_id}'`));
  assert.match(sf.calls[1], /HTL_Legal_Deadline__c >= 2026-11-15 AND HTL_Legal_Deadline__c <= 2026-11-16/);
  // 2 has a linked reply, 3 a mail from the authority; 4 only our own BCC copy
  assert.deepEqual(r.map((x) => x.id), [`rr:${c(1).Id}`, `rr:${c(4).Id}`, `dl:${c(5).Id}:2026-11-16`]);
  assert.ok(r.every((x) => data.REMINDER_ID.test(x.id)));
  assert.ok(!data.REMINDER_ID.test("rr:500' OR 1=1"));
  assert.ok(data.fromUs('foi@htl.org.il') && data.fromUs('ZomerG@gmail.com') && !data.fromUs('meyda@education.gov.il'));
});

test('correspondence: the family\'s mails with bodies, oldest first, direction by sender, the request picked out', async () => {
  const root = { Id: '500000000000001AAA', CaseNumber: '00038035', Subject: 'בקשה', Status: 'New', ParentId: null,
    Account: { Name: 'עיריית חיפה' }, Request_d__c: '2026-10-01', Owner: { Email: 'zomer@octopus.org.il' } };
  const child = { Id: '500000000000002AAA', CaseNumber: '00038100', HTL_Email_Type__c: 'אישור קבלה' };
  const mails = [
    { Id: '02s000000000001AAA', ParentId: root.Id, FromAddress: 'zomer@octopus.org.il', MessageDate: '2026-10-01T08:00:00Z', HtmlBody: '<p>נוסח הבקשה</p>', Incoming: false },
    { Id: '02s000000000002AAA', ParentId: child.Id, FromAddress: 'foi@haifa.muni.il', MessageDate: '2026-10-05T08:00:00Z', TextBody: 'התקבלה', Incoming: true },
  ];
  const sf = fakeSf(['Id', 'CaseNumber', 'Subject', 'Status', 'ParentId', 'AccountId', 'Request_d__c', 'OwnerId', 'HTL_Email_Type__c', 'Description']);
  sf.query = async (q) => {
    sf.calls.push(q);
    if (/FROM Case WHERE Id =/.test(q)) return [root];
    if (/FROM Case/.test(q)) return [root, child];
    if (/FROM EmailMessage/.test(q)) return mails;
    if (/FROM ContentDocumentLink/.test(q)) return [{ LinkedEntityId: mails[1].Id, ContentDocument: { Title: 'מכתב', FileExtension: 'pdf' } }];
    if (/FROM Attachment/.test(q)) return [];
    return [];
  };
  const r = await data.correspondence(sf, root.Id);
  assert.match(sf.calls.find((q) => /FROM EmailMessage/.test(q)), /HtmlBody,\s+TextBody[\s\S]*ORDER BY MessageDate ASC/);
  assert.equal(r.header.authority, 'עיריית חיפה');
  assert.equal(r.request.messageId, mails[0].Id);
  assert.deepEqual(r.messages.map((m) => m.sent), [true, false]);
  assert.equal(r.messages[0].html, '<p>נוסח הבקשה</p>');
  assert.equal(r.messages[1].text, 'התקבלה');
  assert.equal(r.messages[1].docType, 'אישור קבלה');
  assert.deepEqual(r.messages[1].files, ['מכתב.pdf']);
});

test('correspondence: an unsent draft falls back to its Description', async () => {
  const root = { Id: '500000000000003AAA', CaseNumber: '00039000', Description: 'נוסח הטיוטה', ParentId: null };
  const sf = fakeSf(['Id', 'CaseNumber', 'ParentId', 'Description']);
  sf.query = async (q) => (/FROM Case/.test(q) ? [root] : []);
  const r = await data.correspondence(sf, root.Id);
  assert.deepEqual(r.request, { draft: true, text: 'נוסח הטיוטה' });
  assert.equal(r.messages.length, 0);
  await assert.rejects(data.correspondence(sf, "x' OR Id != '"), /מזהה/);
});

test('current and former commissioners: the role decides, older contacts fall back to the title and the "NOT" checkbox', () => {
  const T = 'ממונה על חוק חופש המידע';
  assert.ok(data.isCommissioner({ HTL_Contact_Role__c: data.COMMISSIONER_ROLE, Title: T }));
  assert.ok(!data.isCommissioner({ HTL_Contact_Role__c: data.FORMER_ROLE, Title: T, FoiCommissioner__c: true }));
  assert.ok(data.isFormerCommissioner({ HTL_Contact_Role__c: data.FORMER_ROLE, Title: T, FoiCommissioner__c: true }));
  assert.ok(data.isCommissioner({ Title: T, FoiCommissioner__c: false }));
  assert.ok(!data.isCommissioner({ Title: T, FoiCommissioner__c: true }));
  assert.ok(data.isFormerCommissioner({ Title: T, FoiCommissioner__c: true }));
  assert.ok(!data.isCommissioner({ HTL_Contact_Role__c: 'פניות ציבור', Title: T }));
  assert.ok(!data.isFormerCommissioner({ HTL_Contact_Role__c: 'פניות ציבור', Title: T, FoiCommissioner__c: true }));
});
