import { test } from 'node:test';
import assert from 'node:assert/strict';
import { score, sections } from '../bench/score.js';

const BENCH = {
  id: 'x', meta: { kind: 'refusal', sections: ['9(ב)(4)'], filingDeadline: '2025-12-10', balanceAddressed: false },
  structure: ['הצדדים', 'החלק העובדתי', 'הטענות המשפטיות', 'סוף דבר', 'תצהיר'],
  facts: [{ date: '2025-07-20', what: 'בקשה', in: 'record' }, { date: '2025-09-09', what: 'החלטה', in: 'record' }, { date: '2016-08-30', what: 'החלטת ממשלה', in: 'outside' }],
  citations: [{ cite: 'עע"מ 3300/11', file: '3300-11', for: '10-11' }, { cite: 'עת"מ 61714-02-15', file: '61714-02-15', for: 'פנימי' }],
  claims: ['טענה'],
};
const RUN = { id: 'r1', kind: 'partial', text: [
  'המועד האחרון להגשת עתירה: 10.12.2025', '== הצדדים ==', '1. העותר', '== החלק העובדתי ==', '2. ביום 20.7.2025 הגיש.', '3. ביום 1.1.2025 העביר.',
  '== הטענות המשפטיות ==', '4. סעיף 9(ב)(4) ... (עע"מ 3300/11 גישה). סעיפים 10 ו-11 לחוק.', '== סוף דבר ==', '5. לפיכך'].join('\n') };

test('bench: sections by chapter heading', () => {
  assert.deepEqual(Object.keys(sections(RUN.text)), ['שער', 'הצדדים', 'החלק העובדתי', 'הטענות המשפטיות', 'סוף דבר']);
});

test('bench: dates, citations by file number, extra dates, chapters', () => {
  const r = score(BENCH, RUN);
  assert.equal(r.facts.recall, 0.5);
  assert.deepEqual(r.facts.extra, ['1.1.2025']);
  assert.equal(r.citations.recall, 0.5);
  assert.match(r.citations.missing[0], /61714-02-15/);
  const c = Object.fromEntries(r.checks.map((x) => [x.name, x.ok]));
  assert.equal(c['סוג העתירה'], true);
  assert.equal(c['המועד להגשה'], true);
  assert.equal(c['פרקים'], true);
  assert.equal(c['סעיפים 10 ו-11'], true);
});
