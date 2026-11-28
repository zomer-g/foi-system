import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyEdits, bodyText, renumber, hebNum, fromMarkup, toMarkup } from '../src/petdoc.js';
import { bundle, visual } from '../src/annexes.js';

process.env.SESSION_KEY ||= 'test-session-key-0123456789abcdef0123456789';
const { migrate } = await import('../src/db.js');
const petition = await import('../src/petition.js');
await migrate();

const doc = () => ({
  cover: { file: ['עת"מ'], court: [['בית המשפט']], petitioner: [['העותר']], respondents: [['המשיב']], respondentLines: [] },
  blocks: [
    { h: 'החלק העובדתי' },
    { p: ['ביום 1.1.2025 הגיש העותר בקשה (', { b: 'נספח א\'' }, ').'] },
    { p: ['המשיב השיב (נספח ב\').'] },
    { p: ['ההתכתבות כולה מצורפת כנספח ג\'; ראו גם נספח א\'.'] },
  ],
  annexes: [
    { id: 'a1', title: 'הבקשה', source: { type: 'request' } },
    { id: 'a2', title: 'תשובת המשיב', source: { type: 'email', emailId: '02s000000000001AAA' } },
    { id: 'a3', title: 'ההתכתבות', source: { type: 'correspondence' } },
  ],
});

test('hebNum: Hebrew letters as numbers, with 15 and 16 written the usual way', () => {
  assert.deepEqual([1, 9, 10, 11, 15, 16, 20, 21].map(hebNum), ['א', 'ט', 'י', 'יא', 'טו', 'טז', 'כ', 'כא']);
});

test('markup round trip: **bold** and [[to fill in]]', () => {
  const parts = fromMarkup('ביום **1.1** הגיש [[שם]] בקשה');
  assert.deepEqual(parts, ['ביום ', { b: '1.1' }, ' הגיש ', { ph: 'שם' }, ' בקשה']);
  assert.equal(toMarkup(parts), 'ביום **1.1** הגיש [[שם]] בקשה');
});

test('applyEdits: numbers are the original ones, whatever the order of the edits', () => {
  const { doc: d, applied, errors } = applyEdits(doc(), [
    { op: 'insert_after', n: 1, text: 'פסקה חדשה' },
    { op: 'delete', n: 2 },
    { op: 'replace', n: 3, text: 'נוסח **חדש**' },
    { op: 'replace', n: 9, text: 'אין' },
    { op: 'replace_text', from: 'העותר', to: 'המבקש' },
  ]);
  assert.equal(applied.length, 4);
  assert.match(errors[0], /אין פסקה 9/);
  assert.equal(bodyText(d), '== החלק העובדתי ==\n1. ביום 1.1.2025 הגיש המבקש בקשה (**נספח א\'**).\n2. פסקה חדשה\n3. נוסח **חדש**');
  assert.deepEqual(d.cover.petitioner, [['המבקש']]);
});

test('renumber: annexes by first mention, references rewritten, {נספח: …} adds one', () => {
  const d = doc();
  d.blocks[1].p = ['ביום 1.1.2025 הגיש העותר בקשה (נספח ג\').'];
  d.blocks[2].p = ['המשיב השיב ({נספח: מכתב נוסף}) ובהמשך (נספח א\').'];
  const { doc: out, warnings } = renumber(d);
  assert.deepEqual(out.annexes.map((a) => a.title), ['ההתכתבות', 'מכתב נוסף', 'הבקשה', 'תשובת המשיב']);
  assert.equal(out.annexes[1].source.type, 'none');
  const t = bodyText(out);
  assert.match(t, /בקשה \(נספח א'\)/);
  assert.match(t, /השיב \(נספח ב'\) ובהמשך \(נספח ג'\)/);
  assert.match(t, /כנספח א'; ראו גם נספח ג'/);
  assert.ok(warnings.some((w) => /תשובת המשיב/.test(w)), 'an annex no paragraph mentions is flagged');
  // a second pass changes nothing
  assert.equal(bodyText(renumber(out).doc), t);
});

test('renumber: a new annex after an old one in the same paragraph comes after it', () => {
  const d = doc();
  d.blocks[1].p = ['הבקשה (נספח א\') והמכתב {נספח: מכתב}.'];
  const { doc: out } = renumber(d);
  assert.deepEqual(out.annexes.slice(0, 2).map((a) => a.title), ['הבקשה', 'מכתב']);
  assert.match(bodyText(out), /הבקשה \(נספח א'\) והמכתב נספח ב'\./);
});

test('visual: Hebrew with numbers and brackets in reading order for the PDF', () => {
  const v = visual('ביום 1.1.2025 (נספח א\')');
  assert.ok(v.includes('1.1.2025'), 'numbers keep their order');
  assert.ok(!v.includes('(נ'), 'brackets are mirrored inside the right-to-left run');
});

test('bundle: a list page, then a cover page and the content of each annex, numbered', async () => {
  const bytes = await bundle([
    { title: 'הבקשה', parts: [{ text: 'נוסח הבקשה\nשורה שנייה' }] },
    { title: 'תשובה', parts: [{ text: 'תשובת הרשות' }] },
  ], { caseNumber: '00038015' });
  const { PDFDocument } = await import('pdf-lib');
  const pdf = await PDFDocument.load(bytes);
  assert.equal(pdf.getPageCount(), 5); // list + (cover + text) × 2
});

test('a saved run: edit, save from the page, final, annexes; the PDF only once final', async () => {
  const id = await petition.saveRun('005U', { caseId: '500A', caseNumber: '1', kind: 'no-answer', model: 'x', warnings: [], doc: doc(), stages: [] });
  let r = await petition.run('005U', id, { doc: true });
  assert.equal(r.status, 'draft');
  assert.equal(r.annexes[0].letter, 'א\'');

  const e = await petition.edit('005U', id, [{ op: 'replace', n: 2, text: 'המשיב השיב ({נספח: החלטה})' }]);
  assert.equal(e.applied.length, 1);
  await assert.rejects(petition.annexPdf('005U', null, null, id), /כסופית/);

  const f = await petition.finalize('005U', id);
  assert.equal(f.status, 'final');
  assert.deepEqual(f.annexes.map((a) => `${a.letter} ${a.title}`), ['א\' הבקשה', 'ב\' החלטה', 'ג\' ההתכתבות', 'ד\' תשובת המשיב']);

  const s = await petition.setAnnexes('005U', id, [
    { id: f.annexes[1].id, title: 'החלטת המשיב', source: { type: 'file', kind: 'cv', fileId: '068000000000001AAA', name: 'x.pdf' } },
    { id: f.annexes[3].id, remove: true },
    { title: 'תצהיר', source: { type: 'email', emailId: 'not-an-id' } },
  ]);
  r = await petition.run('005U', id, { doc: true });
  assert.equal(r.annexes.find((a) => a.title === 'החלטת המשיב').source.fileId, '068000000000001AAA');
  assert.ok(!r.annexes.some((a) => a.title === 'תשובת המשיב'));
  const added = r.annexes.find((a) => a.title === 'תצהיר');
  assert.equal(added.source.emailId, null, 'a bad id is dropped');
  assert.ok(s);

  // saving from the page keeps the sources and makes it a draft again
  await petition.setDoc('005U', id, { cover: r.doc.cover, blocks: r.doc.blocks });
  r = await petition.run('005U', id, { doc: true });
  assert.equal(r.status, 'draft');
  assert.equal(r.annexes.find((a) => a.title === 'החלטת המשיב').source.type, 'file');
  await assert.rejects(petition.edit('005OTHER', id, []), /לא נמצאה/);
});
