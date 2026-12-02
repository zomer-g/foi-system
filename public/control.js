// The control screen of the FOI requests (#/foi/control): a Gantt with a line per sent request, colored by the stage it
// was in on each day (public/gantt.js works the stages out from the request's dates), the legal deadline and today,
// and a count per current stage that filters the lines.

import { $, view, h, render, api, chips, bindChips, skeleton, empty, dateOnly } from './lib.js';
import { STAGES, STAGE_BY_KEY, timeline, range, months, daysBetween } from './gantt.js';

const PX_PER_DAY = 6;
const state = { status: 'open', scope: 'mine', sort: 'deadline', stage: '' };
const ilToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });

export async function controlView(tabs) {
  render(view, h`${tabs}
    <p class="muted small">כל בקשה היא שורה, והצבע מראה באיזה שלב הייתה בכל תקופה. הקו האנכי הוא היום, והסימון ▼ הוא המועד לפי החוק. לחיצה על שורה פותחת את הבקשה.</p>
    ${chips(state, 'status', [['open', 'פתוחות'], ['recent', 'כולל שנסגרו ב-90 הימים האחרונים']])}
    ${chips(state, 'scope', [['mine', 'שלי'], ['all', 'כל מה שמותר לי']])}
    ${chips(state, 'sort', [['deadline', 'לפי מועד'], ['filed', 'לפי תאריך הגשה']])}
    <div data-g>${skeleton(4)}</div>`);
  bindChips(view, state, () => controlView(tabs));
  const box = $('[data-g]', view);
  let data;
  try {
    data = await api(`/api/foi/control?${new URLSearchParams({ status: state.status, scope: state.scope })}`);
  } catch (e) {
    return render(box, h`<div class="note bad">${e.message}</div>`);
  }
  if (data.hidden) return render(box, h`<div class="note">אין לכם הרשאה לשדות התאריכים של הבקשות.</div>`);
  const today = ilToday();
  const all = data.items.map((c) => ({ c, t: timeline(c, today) })).filter((x) => x.t);
  draw(box, all, today, data.truncated);
}

function draw(box, all, today, truncated) {
  const count = (pred) => all.filter(pred).length;
  const keys = [...STAGES.map((s) => s.key), 'closed'];
  const filters = [['', `הכל (${all.length})`], ['overdue', `באיחור (${count((x) => x.t.overdue)})`],
    ...keys.map((k) => [k, `${STAGE_BY_KEY[k].label} (${count((x) => x.t.current === k)})`]).filter(([k]) => count((x) => x.t.current === k))];
  if (!filters.some(([k]) => k === state.stage)) state.stage = '';
  const shown = all.filter((x) => !state.stage || (state.stage === 'overdue' ? x.t.overdue : x.t.current === state.stage));
  shown.sort(state.sort === 'filed' ? (a, b) => b.t.start.localeCompare(a.t.start) : byDeadline);

  if (!all.length) return render(box, empty('אין בקשות להצגה'));
  const win = range(shown.length ? shown.map((x) => x.t) : all.map((x) => x.t), today);
  const pos = (d) => Math.min(Math.max(daysBetween(win.from, d) / win.days, 0), 1) * 100;
  const span = (a, b) => `inset-inline-start:${pos(a).toFixed(2)}%;width:${Math.max(pos(b) - pos(a), 0.4).toFixed(2)}%`;

  render(box, h`
    <div class="chips g-stages">${filters.map(([k, l]) => h`<button class="chip ${state.stage === k ? 'on' : ''} ${k ? `st-${k}` : ''}" data-stage="${k}">${l}</button>`)}</div>
    ${truncated ? h`<div class="note">מוצגות 400 הבקשות האחרונות בלבד.</div>` : ''}
    <div class="gantt">
      <div class="g-labels"><div class="g-cell g-head"></div>
        ${shown.map(({ c, t }) => h`<a class="g-cell g-label" href="#/case/${c.Id}" data-row="${c.Id}">
          <div class="g-subj">${c.Subject || '(ללא נושא)'}</div>
          <div class="small muted g-line"><span class="ltr">#${c.CaseNumber}</span>${c.Account?.Name ? ` · ${c.Account.Name}` : ''}</div>
          <div class="small g-line"><span class="tag st-${t.current}">${STAGE_BY_KEY[t.current].label}</span> ${left(c, t)}</div></a>`)}</div>
      <div class="g-scroll"><div class="g-tracks" style="width:max(100%, ${win.days * PX_PER_DAY}px)">
        <div class="g-cell g-head g-track">
          ${months(win.from, win.to).map((m) => h`<span class="g-month" style="inset-inline-start:${pos(m).toFixed(2)}%">${dateOnly(m).slice(3)}</span>`)}
          <span class="g-today" style="inset-inline-start:${pos(today).toFixed(2)}%"></span></div>
        ${shown.map(({ c, t }) => h`<a class="g-cell g-track" href="#/case/${c.Id}" data-row="${c.Id}">
          ${t.segments.map((s) => h`<span class="g-seg st-${s.stage} ${s.overdue ? 'overdue' : ''}" style="${span(s.from, s.to)}"
            title="${STAGE_BY_KEY[s.stage].label}: ${dateOnly(s.from)}–${dateOnly(s.to)}${s.overdue ? ' (אחרי המועד)' : ''}"></span>`)}
          ${t.deadline && !c.IsClosed ? h`<span class="g-deadline" style="inset-inline-start:${pos(t.deadline).toFixed(2)}%" title="המועד לפי החוק: ${dateOnly(t.deadline)}">▼</span>` : ''}
          <span class="g-today" style="inset-inline-start:${pos(today).toFixed(2)}%"></span></a>`)}
      </div></div>
    </div>
    <div class="g-legend small">${STAGES.map((s) => h`<span><i class="g-seg st-${s.key}"></i>${s.label}</span>`)}<span><i class="g-seg st-extB overdue"></i>אחרי המועד לפי החוק</span></div>`);
  // the chart opens on today (in RTL the oldest days come first)
  const sc = box.querySelector('.g-scroll');
  const mark = box.querySelector('.g-head .g-today');
  if (sc && mark) sc.scrollLeft += mark.getBoundingClientRect().left - sc.getBoundingClientRect().left - sc.clientWidth / 2;
  // a row is one link in each column: light both on hover
  box.querySelectorAll('[data-row]').forEach((a) => {
    const pair = () => box.querySelectorAll(`[data-row="${CSS.escape(a.dataset.row)}"]`);
    a.addEventListener('mouseenter', () => pair().forEach((x) => x.classList.add('hover')));
    a.addEventListener('mouseleave', () => pair().forEach((x) => x.classList.remove('hover')));
  });
  box.querySelectorAll('[data-stage]').forEach((b) => b.addEventListener('click', () => {
    state.stage = b.dataset.stage;
    draw(box, all, today, truncated);
  }));
}

// overdue first (longest overdue on top), then by the nearest deadline; closed ones last
function byDeadline(a, b) {
  const k = (x) => (x.c.IsClosed ? '9' : x.t.overdue ? '0' : '1') + (x.t.deadline || '9999');
  return k(a).localeCompare(k(b));
}

function left(c, t) {
  if (c.IsClosed || !t.deadline || t.current === 'decided' || t.current === 'delivered') return '';
  const n = c.HTL_Days_Left__c;
  if (n == null) return h`<span class="muted">מועד: ${dateOnly(t.deadline)}</span>`;
  if (n < 0) return h`<span class="bad-text">באיחור ${-n} ימים</span>`;
  return h`<span class="muted">${n === 0 ? 'המועד היום' : `נותרו ${n} ימים`}</span>`;
}
