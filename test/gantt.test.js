import { test } from 'node:test';
import assert from 'node:assert/strict';
import { timeline, range, months } from '../public/gantt.js';

const today = '2026-12-02';

test('a request moves through its dated stages, the last one until today', () => {
  const t = timeline({ Request_d__c: '2026-10-01', Receipt_d__c: '2026-10-03', EB_d__c: '2026-10-30', HTL_Legal_Deadline__c: '2026-11-30' }, today);
  assert.deepEqual(t.segments.map((s) => [s.stage, s.from, s.to, s.overdue]), [
    ['waiting', '2026-10-01', '2026-10-03', false],
    ['receipt', '2026-10-03', '2026-10-30', false],
    ['extB', '2026-10-30', '2026-11-30', false],
    ['extB', '2026-11-30', today, true],
  ]);
  assert.equal(t.current, 'extB');
  assert.equal(t.overdue, true);
});

test('a decision stops the overdue clock; a closed request ends on its close date', () => {
  const decided = timeline({ Request_d__c: '2026-09-01', Approve_d__c: '2026-10-20', HTL_Legal_Deadline__c: '2026-10-01' }, today);
  assert.equal(decided.overdue, false);
  assert.equal(decided.current, 'decided');
  const closed = timeline({ Request_d__c: '2026-09-01', IsClosed: true, ClosedDate: '2026-09-20T10:00:00.000+0000', HTL_Legal_Deadline__c: '2026-10-01' }, today);
  assert.equal(closed.current, 'closed');
  assert.equal(closed.end, '2026-09-20');
  assert.equal(closed.overdue, false);
});

test('stages sort by date; the third-party round takes its first date; a draft has no line', () => {
  const t = timeline({ Request_d__c: '2026-11-01', EB_d__c: '2026-11-10', Receipt_d__c: '2026-11-12', ETC_d__c: '2026-11-25', HTL_3P_Accepted_d__c: '2026-11-20' }, today);
  assert.deepEqual(t.segments.map((s) => s.stage), ['waiting', 'extB', 'receipt', 'thirdDone']);
  assert.equal(t.segments[3].from, '2026-11-20');
  assert.equal(timeline({ Receipt_d__c: '2026-11-12' }, today), null);
});

test('the window covers the lines and the deadlines, at most so far back, and the month starts in it', () => {
  const r = range([{ start: '2025-01-01', end: today, deadline: '2026-12-20' }], today, 120);
  assert.equal(r.from, '2026-08-04');
  assert.equal(r.to, '2026-12-27');
  assert.deepEqual(months('2026-08-04', '2026-12-27'), ['2026-09-01', '2026-10-01', '2026-11-01', '2026-12-01']);
});
