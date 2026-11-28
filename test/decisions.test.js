import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decisionEmails, readDecisions, partial, findSections, mainRef, lastDecision, forPage, balanceIn } from '../src/decisions.js';

// the shape of 00001128: our forwards on 20.3.2022, a partial decision on 14.7, a complementary one on 2.11, and a
// decision about another request (2015-21-0728) that ended up on the same Case
const EMAILS = [
  { Id: 'e1', Subject: 'Fwd: אישור בקשה לפי חוק חופש המידע | סימוכין 2015-21-0750', FromAddress: 'zomer@octopus.org.il', MessageDate: '2022-03-20T19:56:26.000+0000', ParentId: 'R' },
  { Id: 'e2', Subject: 'החלטה בבקשה לפי חוק חופש המידע | סימוכין 2015-21-0728', FromAddress: 'hofesh.meida@justice.gov.il', MessageDate: '2022-05-04T15:51:30.000+0000', ParentId: 'R' },
  { Id: 'e3', Subject: 'החלטה חלקית: בקשה לפי חוק חופש המידע | סימוכין 2015-21-0750', FromAddress: 'hofesh.meida@justice.gov.il', MessageDate: '2022-07-14T09:55:42.000+0000', ParentId: 'R' },
  { Id: 'e4', Subject: 'RE: החלטה חלקית: בקשה לפי חוק חופש המידע | סימוכין 2015-21-0750', FromAddress: 'zomer@octopus.org.il', MessageDate: '2022-07-14T10:13:43.000+0000', ParentId: 'R' },
  { Id: 'e5', Subject: 'החלטה משלימה בבקשה לפי חוק חופש המידע | סימוכין 2015-21-0750', FromAddress: 'hofesh.meida@justice.gov.il', MessageDate: '2022-11-02T19:23:46.000+0000', ParentId: 'R' },
  { Id: 'e6', Subject: 'RE: החלטה משלימה בבקשה לפי חוק חופש המידע', FromAddress: 'hofesh.meida@justice.gov.il', MessageDate: '2022-11-13T11:54:02.000+0000', ParentId: 'R' },
];
const notOurs = (a) => !/octopus\.org\.il|htl\.org\.il/.test(a || '');

test('decisions are the authority\'s own "החלטה" mails, not bare replies, in date order', () => {
  const noRefs = EMAILS.map((e) => ({ ...e, Subject: e.Subject.replace(/ \| סימוכין .*/, '') }));
  assert.deepEqual(decisionEmails(noRefs, [], notOurs).map((e) => e.Id), ['e2', 'e3', 'e5']);
});

test('with the authority\'s reference number, a decision about another request on the same Case is dropped', () => {
  assert.deepEqual(decisionEmails(EMAILS, [], notOurs, '2015-21-0750').map((e) => e.Id), ['e3', 'e5']);
  // an unknown reference keeps them all
  assert.deepEqual(decisionEmails(EMAILS, [], notOurs, '9999').map((e) => e.Id), ['e2', 'e3', 'e5']);
});

test('a mail on a reply Case typed "החלטה או מענה" counts even without the word in its subject', () => {
  const emails = [{ Id: 'x', Subject: 'מענה לבקשתכם', FromAddress: 'foi@court.gov.il', MessageDate: '2026-08-11T15:39:00Z', ParentId: 'C1' }];
  assert.deepEqual(decisionEmails(emails, [{ Id: 'C1', HTL_Email_Type__c: 'החלטה או מענה' }], notOurs).map((e) => e.Id), ['x']);
  assert.deepEqual(decisionEmails(emails, [], notOurs), []);
});

test('partial: a decision that says "חלקית"', () => {
  assert.equal(partial([{ subject: 'החלטה חלקית: בקשה' }, { subject: 'החלטה משלימה' }]), true);
  assert.equal(partial([{ subject: 'החלטה בבקשה' }]), false);
});

test('section extraction copes with the spacing PDFs come out with', () => {
  // as extracted from the 2.11.2022 letter
  assert.deepEqual(findSections('הרינילהשיבך כיהתכתובות ... לא תימסרנה לפיסעיף9(ב)(4) לחוק חופש המידע'), ['9(ב)(4)']);
  // the right to petition and an amendment's section are not grounds
  assert.deepEqual(findSections('לפי סעיף17לחוק חופש המידע יש בידך לעתור; הנחיות לפי סעיף9ד(ב) לתיקון15'), []);
});

test('readDecisions reads each decision\'s PDFs as the user and collects their grounds', async () => {
  const requested = [];
  const sf = {
    query: async (soql) => {
      assert.match(soql, /FROM ContentDocumentLink WHERE LinkedEntityId IN \('e3','e5'\)/);
      return [
        { LinkedEntityId: 'e3', ContentDocument: { Title: 'החלטה חלקית', FileExtension: 'pdf', ContentSize: 150000, LatestPublishedVersionId: 'v3' } },
        { LinkedEntityId: 'e5', ContentDocument: { Title: 'image001', FileExtension: 'png', ContentSize: 9000, LatestPublishedVersionId: 'vi' } },
        { LinkedEntityId: 'e5', ContentDocument: { Title: 'החלטה משלימה', FileExtension: 'pdf', ContentSize: 200000, LatestPublishedVersionId: 'v5' } },
      ];
    },
    request: async (method, path) => {
      requested.push(path);
      return { arrayBuffer: async () => new TextEncoder().encode(path.includes('v5') ? 'לא תימסרנה לפי סעיף 9(ב)(4) לחוק' : 'לפי סעיף 17 לחוק').buffer };
    },
  };
  const text = async (bytes) => Buffer.from(bytes).toString('utf8');
  const picked = decisionEmails(EMAILS, [], notOurs, '2015-21-0750');
  const out = await readDecisions(sf, picked, new Map(), { text });
  assert.deepEqual(requested.sort(), ['/sobjects/ContentVersion/v3/VersionData', '/sobjects/ContentVersion/v5/VersionData']);
  assert.deepEqual(out.map((d) => [d.date, d.sections]), [['2022-07-14', []], ['2022-11-02', ['9(ב)(4)']]]);
  assert.equal(out[1].files[0].title, 'החלטה משלימה');
});

test('readDecisions: a PDF that fails to read is reported, not fatal; no decisions, no query', async () => {
  const sf = {
    query: async () => [{ LinkedEntityId: 'e5', ContentDocument: { Title: 'פגום', FileExtension: 'pdf', ContentSize: 10, LatestPublishedVersionId: 'v' } }],
    request: async () => ({ arrayBuffer: async () => new ArrayBuffer(4) }),
  };
  const out = await readDecisions(sf, [EMAILS[4]], new Map(), { text: async () => { throw new Error('bad pdf'); } });
  assert.equal(out[0].files[0].error, 'bad pdf');
  assert.deepEqual(await readDecisions({ query: () => assert.fail('no query') }, []), []);
});

test('mainRef: the reference most subjects carry; none when it is unclear', () => {
  assert.equal(mainRef(EMAILS), '2015-21-0750');
  assert.equal(mainRef([{ Subject: 'סימוכין 2015-21-0750' }, { Subject: 'סימוכין 2015-21-0728' }]), null);
  // without the Case's reference, the decision of another request is still dropped
  assert.deepEqual(decisionEmails(EMAILS, [], notOurs).map((e) => e.Id), ['e3', 'e5']);
});

test('a reply from the authority counts as a decision only with a letter attached', () => {
  const re = { Id: 'r', Subject: 'RE: החלטה מעודכנת בבקשה', FromAddress: 'hofesh.meida@justice.gov.il', MessageDate: '2026-06-11T10:00:00Z' };
  assert.deepEqual(decisionEmails([{ ...re, HasAttachment: true }], [], notOurs).map((e) => e.Id), ['r']);
  assert.deepEqual(decisionEmails([re], [], notOurs), []);
});

test('lastDecision: the last one that came with a letter', () => {
  const d = [{ date: '2022-11-02', files: [{ title: 'החלטה משלימה' }] }, { date: '2022-11-06', files: [] }];
  assert.equal(lastDecision(d).date, '2022-11-02');
  assert.equal(lastDecision([{ date: 'x', files: [] }]).date, 'x');
});

test('a forwarded or replied mail with only signature images is dropped after reading', async () => {
  const picked = [{ Id: 'f', Subject: 'RE: FW: מענה לבקשת הצלחה', FromAddress: 'a@court.gov.il', MessageDate: '2026-10-14T10:00:00Z' },
    { Id: 'm', Subject: 'מענה לבקשת הצלחה', FromAddress: 'a@court.gov.il', MessageDate: '2026-08-11T10:00:00Z' }];
  const sf = { query: async () => [{ LinkedEntityId: 'f', ContentDocument: { Title: 'image001', FileExtension: 'png', ContentSize: 900, LatestPublishedVersionId: 'v' } }] };
  assert.deepEqual((await readDecisions(sf, picked)).map((d) => d.id), ['m']);
});

test('forPage: the letters\' text stays on the server', () => {
  const page = forPage([{ date: 'x', files: [{ title: 't', text: 'סודי', sections: [] }] }]);
  assert.equal(page[0].files[0].text, undefined);
  assert.equal(page[0].files[0].title, 't');
});

test('balanceIn: finds where a decision weighed the interests or offered partial disclosure', () => {
  assert.match(balanceIn(['לא תימסרנה לפי סעיף 9(ב)(4). יחד עם זאת, להלן פרפרזה רחבה ביחס להתייעצויות']), /פרפרזה/);
  assert.match(balanceIn(['לאחר שקילת האינטרס הציבורי בגילוי']), /האינטרס הציבורי/);
  assert.equal(balanceIn(['הבקשה נדחית לפי סעיף 9(ב)(4) לחוק.', 'לפי סעיף 17 לחוק יש בידך לעתור']), null);
  assert.equal(balanceIn(['סעיף 100 לפקודה']), null);
});

test('a reply Case typed as a decision counts, even as "RE:" with no letter (the decision is the mail)', async () => {
  const { decisionEmails } = await import('../src/decisions.js');
  const family = [{ Id: 'C1', HTL_Email_Type__c: 'החלטה או מענה' }, { Id: 'C2', HTL_Email_Type__c: 'אחר' }];
  const emails = [
    { Id: 'M1', ParentId: 'C1', FromAddress: 'meida@mapi.gov.il', Subject: 'RE: בקשה לפי חוק חופש המידע', HasAttachment: false, MessageDate: '2025-09-09' },
    { Id: 'M2', ParentId: 'C2', FromAddress: 'meida@mapi.gov.il', Subject: 'RE: בקשה לפי חוק חופש המידע', HasAttachment: false, MessageDate: '2025-11-16' },
    { Id: 'M3', ParentId: 'R', FromAddress: 'meida@mapi.gov.il', Subject: 'RE: החלטה מעודכנת', HasAttachment: false, MessageDate: '2025-10-01' },
  ];
  assert.deepEqual(decisionEmails(emails, family, () => true).map((e) => e.Id), ['M1']);
});
