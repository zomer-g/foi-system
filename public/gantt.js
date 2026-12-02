// The stages of an FOI request on a time line, for the control screen's Gantt (#/foi/control). Pure: no DOM, tested in
// node. Each stage opens on its date field (the router and the manual link fill them in); a stage lasts until the next
// dated stage, and the last one until the request closed, or today. While the request is open and undecided, the part
// past the legal deadline is marked overdue.

export const STAGES = [
  { key: 'waiting', label: 'ממתינה לאישור קבלה', fields: ['Request_d__c'] },
  { key: 'receipt', label: 'בטיפול, אחרי אישור קבלה', fields: ['Receipt_d__c'] },
  { key: 'extB', label: 'ארכה 7(ב)', fields: ['EB_d__c'] },
  { key: 'extC', label: 'ארכה 7(ג)', fields: ['EC_d__c'] },
  { key: 'third', label: 'צד שלישי', fields: ['ETA_d__c'] },
  { key: 'thirdDone', label: 'אחרי התנגדות צד שלישי', fields: ['ETC_d__c', 'HTL_3P_Accepted_d__c'] },
  { key: 'decided', label: 'הוחלט, ממתין למסירה', fields: ['Approve_d__c'] },
  { key: 'delivered', label: 'המידע נמסר', fields: ['Del_d__c'] },
];
export const CLOSED = { key: 'closed', label: 'סגורה' };
export const STAGE_BY_KEY = Object.fromEntries([...STAGES, CLOSED].map((s) => [s.key, s]));

const day = (v) => (v ? String(v).slice(0, 10) : null);
const DAY_MS = 86_400_000;
export const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY_MS);

// one request → { start, end, segments: [{ stage, from, to, overdue }], current, overdue, deadline }
export function timeline(c, today) {
  const events = [];
  STAGES.forEach((s, order) => {
    const dates = s.fields.map((f) => day(c[f])).filter(Boolean).sort();
    if (dates.length) events.push({ stage: s.key, date: dates[0], order });
  });
  if (!events.length || events[0].stage !== 'waiting') return null; // not a sent request
  // a later stage recorded on an earlier day (a receipt typed after the extension) still sorts by its date
  events.sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order);
  const closed = !!c.IsClosed;
  const end = closed ? (day(c.ClosedDate) || events[events.length - 1].date) : today;
  const segments = events.map((e, i) => {
    const to = i + 1 < events.length ? events[i + 1].date : end;
    return { stage: e.stage, from: e.date, to: to < e.date ? e.date : to, overdue: false };
  });
  const deadline = day(c.HTL_Legal_Deadline__c);
  const decided = events.some((e) => e.stage === 'decided' || e.stage === 'delivered');
  const overdue = !closed && !decided && !!deadline && deadline < today;
  if (overdue) {
    // split the segment the deadline falls in; everything after the deadline is overdue
    const out = [];
    for (const s of segments) {
      if (s.to <= deadline) out.push(s);
      else if (s.from >= deadline) out.push({ ...s, overdue: true });
      else out.push({ ...s, to: deadline }, { ...s, from: deadline, overdue: true });
    }
    segments.splice(0, segments.length, ...out);
  }
  const last = events[events.length - 1].stage;
  return { start: events[0].date, end, segments, current: closed ? 'closed' : last, overdue, deadline };
}

// the window the chart draws: from the earliest start shown (but no more than `maxBack` days back) to a little past
// the latest deadline or today
export function range(lines, today, maxBack = 240) {
  const floor = new Date(Date.parse(today) - maxBack * DAY_MS).toISOString().slice(0, 10);
  let from = today;
  let to = today;
  for (const l of lines) {
    if (l.start < from) from = l.start;
    if (l.deadline && l.deadline > to) to = l.deadline;
    if (l.end > to) to = l.end;
  }
  if (from < floor) from = floor;
  to = new Date(Date.parse(to) + 7 * DAY_MS).toISOString().slice(0, 10);
  return { from, to, days: Math.max(daysBetween(from, to), 1) };
}

// the first day of each month inside the window, for the scale
export function months(from, to) {
  const out = [];
  const d = new Date(`${from.slice(0, 7)}-01T00:00:00Z`);
  if (d.toISOString().slice(0, 10) < from) d.setUTCMonth(d.getUTCMonth() + 1);
  while (d.toISOString().slice(0, 10) <= to) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCMonth(d.getUTCMonth() + 1);
  }
  return out;
}
