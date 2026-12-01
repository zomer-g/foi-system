import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDraft, updateDraft, BadRequest } from '../src/data.js';

const ME = '0058d0000028ThqAAE';
const ACC = '0018d000007jLgUAAU';
const BOSS = '0038d000006OgF6AAK';
const OTHER = '0038d000006OgF7AAK';
const CASE = '500Q500000wIg94IAC';

function fakeSf({ contacts = [], existing = null } = {}) {
  const writes = [];
  return {
    writes,
    session: { sf_user_id: ME },
    async query(soql) {
      if (/FROM RecordType/.test(soql)) return [{ Id: '012000000000001AAA' }];
      if (/FROM Account/.test(soql)) return [{ Id: ACC, Name: 'משרד החקלאות' }];
      if (/FROM Contact WHERE AccountId/.test(soql)) return contacts;
      if (/FROM Contact WHERE Id/.test(soql)) return contacts.filter((c) => soql.includes(c.Id));
      if (/SELECT Id, CaseNumber, Status FROM Case/.test(soql)) return [{ Id: CASE, CaseNumber: '00038500', Status: 'טיוטה' }];
      if (/SELECT Id, Status, AccountId/.test(soql)) return existing ? [existing] : [];
      throw new Error(`unexpected ${soql}`);
    },
    async request(method, path, body) {
      writes.push({ method, path, body });
      return method === 'POST' ? { id: CASE } : null;
    },
  };
}

test('a draft is a request case in status טיוטה, addressed to the commissioner', async () => {
  const sf = fakeSf({ contacts: [{ Id: BOSS, Name: 'ממונה', Email: 'a@b', Title: 'ממונה על חוק חופש המידע' }, { Id: OTHER, Name: 'x', Email: 'c@d', Title: 'דוברות' }] });
  const out = await createDraft(sf, { accountId: ACC, subject: ' DEM ', text: 'שורה\r\n\r\nשורה' });
  const w = sf.writes[0];
  assert.equal(w.method, 'POST');
  assert.equal(w.body.Status, 'טיוטה');
  assert.equal(w.body.ContactId, BOSS);
  assert.equal(w.body.Subject, 'DEM');
  assert.equal(w.body.Description, 'שורה\n\nשורה');
  assert.equal(out.caseNumber, '00038500');
  assert.equal(out.warning, null);
});

test('a draft with two commissioners gets no contact and a warning; bad input refused', async () => {
  const two = [{ Id: BOSS, Email: 'a@b', Title: 'ממונה' }, { Id: OTHER, Email: 'c@d', Title: 'ממונה' }];
  const out = await createDraft(fakeSf({ contacts: two }), { accountId: ACC, subject: 's', text: 't' });
  assert.ok(out.warning);
  await assert.rejects(createDraft(fakeSf(), { accountId: ACC, subject: '', text: 't' }), BadRequest);
  await assert.rejects(createDraft(fakeSf(), { accountId: "x' OR", subject: 's', text: 't' }), BadRequest);
  await assert.rejects(createDraft(fakeSf({ contacts: two }), { accountId: ACC, subject: 's', text: 't', contactId: '0038d000006OgF8AAK' }), BadRequest);
});

test('only my own unsent draft can be edited', async () => {
  const draft = { Id: CASE, Status: 'טיוטה', AccountId: ACC, OwnerId: ME, ParentId: null };
  const sf = fakeSf({ existing: draft });
  assert.deepEqual((await updateDraft(sf, CASE, { text: 'חדש' })).changed, ['Description']);
  await assert.rejects(updateDraft(fakeSf({ existing: { ...draft, Status: 'הוגש' } }), CASE, { text: 'x' }), BadRequest);
  await assert.rejects(updateDraft(fakeSf({ existing: { ...draft, OwnerId: '0058d00000285wPAAQ' } }), CASE, { text: 'x' }), BadRequest);
});
