import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Scope, NotFound, BadRequest, filesOf, fileDownload, mimeOf } from '../../src/bridge/data.js';

const A = '0058d00000285wPAAQ';
const B = '0058d0000028M4DAAU';
const CASE_A = '500000000000001AAA';
const CASE_B = '500000000000002AAA';
const MAIL_A = '02s000000000001AAA';
const DOC = '069000000000001AAA';
const VER = '068000000000001AAA';
const ATT = '00P000000000001AAA';

// A fake Salesforce: answers the file queries from a tiny org where CASE_A and MAIL_A belong to A, CASE_B to B
function fakeSf({ links = [], atts = [], versions = [] } = {}) {
  const calls = [];
  const owner = { [CASE_A]: A, [CASE_B]: B, [MAIL_A]: A };
  return {
    calls,
    async query(soql) {
      calls.push(soql);
      const ids = [...soql.matchAll(/'([a-zA-Z0-9]{15,18})'/g)].map((m) => m[1]);
      if (/FROM ContentDocumentLink\s+WHERE LinkedEntityId IN/.test(soql)) return links.filter((l) => ids.includes(l.LinkedEntityId));
      if (/FROM ContentDocumentLink WHERE ContentDocumentId/.test(soql)) return links.filter((l) => ids.includes(l.ContentDocumentId));
      if (/FROM Attachment\s+WHERE ParentId IN/.test(soql)) return atts.filter((a) => ids.includes(a.ParentId));
      if (/FROM Attachment WHERE Id/.test(soql)) return atts.filter((a) => ids.includes(a.Id));
      if (/FROM ContentVersion/.test(soql)) return versions.filter((v) => ids.includes(v.Id));
      const user = (/OwnerId = '([a-zA-Z0-9]+)'/.exec(soql) || [])[1];
      if (/FROM Case WHERE/.test(soql) || /FROM EmailMessage WHERE/.test(soql)) return ids.filter((id) => owner[id] && owner[id] === user).map((Id) => ({ Id }));
      throw new Error(`unexpected query ${soql}`);
    },
    async binary(path) {
      calls.push(path);
      return Buffer.from('bytes');
    },
  };
}

const LINK = { ContentDocumentId: DOC, LinkedEntityId: MAIL_A, ContentDocument: { Title: 'החלטה', FileExtension: 'pdf', ContentSize: 5, LatestPublishedVersionId: VER, CreatedDate: '2026-11-03T08:00:00.000+0000' } };

test('files of a request: Salesforce Files once each, plus email attachments, with their case and email', async () => {
  const sf = fakeSf({
    links: [LINK, { ...LINK, LinkedEntityId: CASE_A }],
    atts: [{ Id: ATT, Name: 'scan.jpg', BodyLength: 9, ParentId: MAIL_A, CreatedDate: '2026-11-04T08:00:00.000+0000' }],
  });
  const items = await filesOf(sf, [{ Id: CASE_A, CaseNumber: '00012345' }], [{ Id: MAIL_A, Parent: { CaseNumber: '00012345' } }]);
  assert.deepEqual(items.map((f) => [f.id, f.name, f.caseNumber]), [[VER, 'החלטה.pdf', '12345'], [ATT, 'scan.jpg', '12345']]);
  assert.equal(items.filter((f) => f.id === VER).length, 1, 'a file linked to the case and the email is listed once');
});

test('download: only a file linked to the token user\'s own case or email', async () => {
  const versions = [{ Id: VER, Title: 'החלטה', FileExtension: 'pdf', ContentDocumentId: DOC, ContentSize: 5 }];
  const mine = fakeSf({ links: [LINK], versions });
  const f = await fileDownload(mine, new Scope(A), VER);
  assert.equal(f.name, 'החלטה.pdf');
  assert.equal(f.type, 'application/pdf');
  assert.match(mine.calls.at(-1), /ContentVersion\/068000000000001AAA\/VersionData$/);
  // the same file for another user: not found, and no bytes are fetched
  const other = fakeSf({ links: [LINK], versions });
  await assert.rejects(fileDownload(other, new Scope(B), VER), NotFound);
  assert.ok(!other.calls.some((c) => c.includes('VersionData')));
  // a file linked only to someone else's case
  const theirs = fakeSf({ links: [{ ...LINK, LinkedEntityId: CASE_B }], versions });
  await assert.rejects(fileDownload(theirs, new Scope(A), VER), NotFound);
});

test('download: email attachments by their email; bad ids refused', async () => {
  const atts = [{ Id: ATT, Name: 'scan.jpg', ContentType: 'image/jpeg', BodyLength: 9, ParentId: MAIL_A }];
  const f = await fileDownload(fakeSf({ atts }), new Scope(A), ATT);
  assert.equal(f.type, 'image/jpeg');
  await assert.rejects(fileDownload(fakeSf({ atts }), new Scope(B), ATT), NotFound);
  await assert.rejects(fileDownload(fakeSf(), new Scope(A), CASE_A), BadRequest);
  await assert.rejects(fileDownload(fakeSf(), new Scope(A), "068' OR Id != '"), BadRequest);
  assert.equal(mimeOf('a.DOCX'), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
});
