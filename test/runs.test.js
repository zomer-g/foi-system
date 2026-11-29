import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.SESSION_KEY ||= 'test-session-key-0123456789abcdef0123456789';
const { migrate, pool } = await import('../src/db.js');
const petition = await import('../src/petition.js');
const { petitionDoc, docText } = await import('../src/template.js');
await migrate();

const DRAFT = {
  caseId: '500A', caseNumber: '00001128', kind: 'partial', model: 'gemini-x', warnings: ['לבדוק'], subject: 'נציבות',
  court: { key: 'jerusalem' }, authority: { name: 'משרד המשפטים', type: 'משרד ממשלתי' }, commissioners: [], timeline: [],
  sections: ['9(ב)(4)'], tests: [{ title: 'ההתכתבות אינה דיון פנימי', rules: [], examples: [], application: ['הנילון גוף חיצוני.'] }],
  facts: ['ביום 19.12.2021 הגיש העותר בקשה.'], generated: true, decisions: [], balance: [], balanceSaid: null,
  stages: [{ key: 'legal', status: 'done', output: { tests: [] }, prompt: 'הפרומפט המלא' }, { key: 'claims', status: 'failed', error: 'Gemini 402' }],
};
DRAFT.doc = petitionDoc(DRAFT, { name: 'גיא זומר' });

test('docText: the petition as numbered plain text', () => {
  const t = docText(DRAFT.doc);
  assert.match(t, /עתירה מנהלית/);
  assert.match(t, /== החלק העובדתי ==\n\d+\. ביום 19\.12\.2021 הגיש העותר בקשה\./);
  assert.match(t, /-- ההתכתבות אינה דיון פנימי --\n\d+\. הנילון גוף חיצוני\./);
  assert.match(t, /רשימת נספחים:\nנספח א' - /);
});

test('a run is saved and read back by its owner only; prompts only on request', async () => {
  const id = await petition.saveRun('005USER1', DRAFT);
  const list = await petition.runs('005USER1');
  assert.equal(list[0].id, id);
  assert.deepEqual(list[0].stages, ['legal=done', 'claims=failed (Gemini 402)']);
  const r = await petition.run('005USER1', id);
  assert.match(r.text, /הנילון גוף חיצוני/);
  assert.deepEqual(r.warnings, ['לבדוק']);
  assert.equal(r.stages[0].prompt, undefined);
  assert.equal((await petition.run('005USER1', id, { prompts: true })).stages[0].prompt, 'הפרומפט המלא');
  await assert.rejects(petition.run('005OTHER', id), /לא נמצאה/);
  assert.deepEqual(await petition.runs('005OTHER'), []);
});

test("an admin sees everyone's runs; others only their own", async () => {
  const id = await petition.saveRun('005OCTOPUS', DRAFT);
  assert.ok((await petition.runs('005ADMIN', 20, { all: true })).some((r) => r.id === id && r.user === '005OCTOPUS'));
  assert.ok(!(await petition.runs('005ADMIN')).some((r) => r.id === id));
  assert.match((await petition.run('005ADMIN', id, { all: true })).text, /עתירה מנהלית/);
});

test('a run is kept encrypted at rest and old runs are removed', async () => {
  const id = await petition.saveRun('005USER1', DRAFT);
  const { rows: [raw] } = await pool.query('SELECT stages, text, doc FROM petition_runs WHERE id=$1', [id]);
  for (const v of Object.values(raw)) {
    assert.match(v, /^enc:v1\./);
    assert.ok(!v.includes('הפרומפט'));
  }
  assert.match((await petition.run('005USER1', id)).text, /עתירה מנהלית/);
  await pool.query("UPDATE petition_runs SET updated_at = now() - interval '181 days' WHERE id=$1", [id]);
  await petition.cleanup();
  await assert.rejects(petition.run('005USER1', id), petition.NotFoundRun);
});

test("an admin opens another user's run only when Salesforce shows the admin its case", async () => {
  const id = await petition.saveRun('005OTHER', DRAFT);
  const admin = { sf_user_id: '005ADMIN' };
  const sees = (n) => ({ query: async () => (n ? [{ Id: '500A' }] : []) });
  assert.equal(await petition.adminAll(admin, sees(0), id, true), false);
  assert.equal(await petition.adminAll(admin, sees(1), id, false), false);
  assert.equal(await petition.adminAll({ sf_user_id: '005OTHER' }, sees(1), id, true), false);
});
