// Alerts and tasks. Each workspace has an "התראות" tab: my tasks due today or overdue and my unread incoming email,
// split by workspace (חופש מידע: requests and their families; פניות: everything else), each with read / done and snooze.
// "משימות" (#/tasks) is the full list of my open Tasks. "Email: …" Tasks (logged emails) are never shown. Below both:
// the phone notification settings.

import { $, $$, view, h, render, api, dateOnly, when, deadlineTag, toast, skeleton, chips, bindChips } from './lib.js';

const GROUPS = [['late', 'באיחור'], ['today', 'היום'], ['later', 'בהמשך']];
const state = { scope: 'mine' };

// YYYY-MM-DD plus n calendar days
const addDays = (day, n) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

// what the task asks for, as a link that opens the composer on the request with the right template picked
function nextStep(t) {
  const c = t.case;
  if (!c) return '';
  if (t.kind === 'receipt') return h`<a class="button" href="#/case/${c.Id}?compose=receipt">מייל לאישור קבלה (תבנית 10)</a>`;
  if (t.kind === 'overdue') return h`<a class="button" href="#/case/${c.Id}?compose=reminder">תזכורת</a><a class="button ghost" href="#/case/${c.Id}?compose=prepetition">התראה לפני עתירה</a>`;
  return '';
}

function taskRow(t, day) {
  const c = t.case;
  const late = t.date && t.date < day;
  return h`<div class="row task" data-task="${t.id}">
    <div class="l1"><span class="who">${t.subject || '(ללא כותרת)'}</span><time class="${late ? 'bad-text' : ''}">${t.date ? dateOnly(t.date) : 'ללא תאריך'}</time></div>
    ${c ? h`<a class="l3 case-link" href="#/case/${c.Id}"><span class="ltr">#${c.CaseNumber}</span><span>${c.Account?.Name || ''}</span>
      ${c.HTL_Legal_Deadline__c ? h`<span>מועד לפי החוק ${dateOnly(c.HTL_Legal_Deadline__c)}</span>` : ''}${deadlineTag(c)}${c.IsClosed ? h`<span class="tag grey">סגורה</span>` : ''}</a>
      ${c.Subject && !(t.subject || '').includes(c.Subject) ? h`<div class="small muted">${c.Subject}</div>` : ''}` : ''}
    <div class="actions">${nextStep(t)}
      <button class="ghost" data-done>בוצע</button>
      <details class="snooze"><summary>דחייה</summary><div class="menu">
        <button class="ghost" data-snooze="1">מחר</button><button class="ghost" data-snooze="3">בעוד 3 ימים</button><button class="ghost" data-snooze="7">בעוד שבוע</button>
        <input type="date" data-snooze-date min="${addDays(day, 1)}" aria-label="תאריך אחר"></div></details>
    </div></div>`;
}

// a reminder the app worked out on an open request: ask for a receipt, or the deadline is today or tomorrow
function reminderRow(r, day) {
  const c = r.case;
  const receipt = r.kind === 'receipt';
  return h`<div class="row task" data-rem="${r.id}">
    <div class="l1"><span class="who">${receipt ? 'לשלוח בקשה לאישור קבלה' : r.date === day ? 'המועד לפי החוק היום: לשלוח תזכורת' : 'המועד לפי החוק מחר: לשלוח תזכורת'}</span>
      <time>${receipt ? `הוגשה ${dateOnly(c.Request_d__c)}` : dateOnly(r.date)}</time></div>
    <a class="l3 case-link" href="#/case/${c.Id}"><span class="ltr">#${c.CaseNumber}</span><span>${c.Account?.Name || ''}</span>
      ${c.HTL_Legal_Deadline__c ? h`<span>מועד לפי החוק ${dateOnly(c.HTL_Legal_Deadline__c)}</span>` : ''}${deadlineTag(c)}</a>
    ${c.Subject ? h`<div class="small muted">${c.Subject}</div>` : ''}
    ${receipt ? h`<div class="small muted">עברו 14 ימים ויותר מההגשה, ולא הגיע מהרשות אישור קבלה או מייל אחר.</div>` : ''}
    <div class="actions">
      <a class="button" href="#/case/${c.Id}?compose=${receipt ? 'receipt' : 'reminder'}">${receipt ? 'מייל לאישור קבלה (תבנית 10)' : 'תזכורת (תבנית 08)'}</a>
      <button class="ghost" data-rem-done>בוצע</button>
      <details class="snooze"><summary>דחייה</summary><div class="menu">
        <button class="ghost" data-rem-snooze="morning">מחר ב-08:00</button><button class="ghost" data-rem-snooze="3">בעוד 3 ימים</button><button class="ghost" data-rem-snooze="7">בעוד שבוע</button></div></details>
    </div></div>`;
}

// a request written but not sent: the request page shows its full text and the send button
function draftRow(c) {
  return h`<a class="row" href="#/case/${c.Id}">
    <div class="l1"><span class="who">${c.Subject || '(ללא נושא)'}</span><time>עודכנה ${when(c.LastModifiedDate)}</time></div>
    <div class="l3"><span class="tag warn">טיוטה</span><span class="ltr">#${c.CaseNumber}</span><span>${c.Account?.Name || ''}</span>
      ${c.ContactEmail ? h`<span class="ltr">${c.ContactEmail}</span>` : h`<span class="bad-text">אין נמען</span>`}</div></a>`;
}

function mailRow(m) {
  const c = m.Parent || {};
  return h`<div class="row" data-mail="${m.Id}">
    <a class="plain" href="#/case/${m.ParentId}?email=${m.Id}">
      <div class="l1"><span class="who">${m.FromName || m.FromAddress || ''}</span><time>${when(m.MessageDate)}</time></div>
      <div class="l2">${m.Subject || '(ללא נושא)'}</div>
      <div class="l3"><span class="ltr">#${c.CaseNumber || ''}</span><span>${c.Account?.Name || ''}</span>${c.Subject && c.Subject !== m.Subject ? h`<span>${c.Subject}</span>` : ''}</div></a>
    <div class="actions"><button class="ghost" data-read>סמן כנקרא</button>
      <details class="snooze"><summary>נודניק</summary><div class="menu">
        <button class="ghost" data-mail-snooze="60">בעוד שעה</button><button class="ghost" data-mail-snooze="180">בעוד 3 שעות</button><button class="ghost" data-mail-snooze="morning">מחר ב-08:00</button></div></details>
    </div></div>`;
}

// run an action on a row, then drop it from the list and refresh the counters
async function rowAction(row, run, done) {
  $$('button, input', row).forEach((b) => { b.disabled = true; });
  try {
    await run();
    toast(done);
    row.remove();
    window.dispatchEvent(new Event('foi:alerts'));
  } catch (e) {
    toast(e.message, true);
    $$('button, input', row).forEach((b) => { b.disabled = false; });
  }
}

function bindRows(root, today) {
  const task = (row, body, done) => rowAction(row, () => api(`/api/task/${row.dataset.task}`, { method: 'POST', body }), done);
  $$('[data-task]', root).forEach((row) => {
    $('[data-done]', row).addEventListener('click', () => task(row, { done: true }, 'המשימה סומנה כבוצעה'));
    $$('[data-snooze]', row).forEach((b) => b.addEventListener('click', () => {
      const day = addDays(today, Number(b.dataset.snooze));
      task(row, { date: day }, `נדחתה ל-${dateOnly(day)}`);
    }));
    $('[data-snooze-date]', row).addEventListener('change', (ev) => ev.target.value && task(row, { date: ev.target.value }, `נדחתה ל-${dateOnly(ev.target.value)}`));
  });
  const rem = (row, body, done) => rowAction(row, () => api('/api/alerts/act', { method: 'POST', body: { ...body, ids: [row.dataset.rem] } }), done);
  $$('[data-rem]', root).forEach((row) => {
    $('[data-rem-done]', row).addEventListener('click', () => rem(row, { op: 'remDone' }, 'התזכורת הוסרה'));
    $$('[data-rem-snooze]', row).forEach((b) => b.addEventListener('click', () => {
      const v = b.dataset.remSnooze;
      rem(row, v === 'morning' ? { op: 'remSnooze', until: 'morning' } : { op: 'remSnooze', days: Number(v) }, `נדחתה: ${b.textContent}`);
    }));
  });
  const mail = (row, body, done) => rowAction(row, () => api('/api/alerts/act', { method: 'POST', body: { ...body, ids: [row.dataset.mail] } }), done);
  $$('[data-mail]', root).forEach((row) => {
    $('[data-read]', row).addEventListener('click', () => mail(row, { op: 'mailRead' }, 'סומן כנקרא'));
    $$('[data-mail-snooze]', row).forEach((b) => b.addEventListener('click', () => {
      const v = b.dataset.mailSnooze;
      mail(row, v === 'morning' ? { op: 'mailSnooze', until: 'morning' } : { op: 'mailSnooze', minutes: Number(v) }, `נודניק: ${b.textContent}`);
    }));
  });
}

const pushSection = h`<h2>התראות לטלפון</h2><div class="card" data-push><div class="small muted">טוען…</div></div>`;

// ws: 'foi' or 'general'; tabs: that workspace's tab bar
export async function alertsView(ws, tabs) {
  render(view, h`${tabs}${skeleton(4)}`);
  const a = await api('/api/alerts');
  const box = a[ws];
  const rems = box.reminders || [];
  render(view, h`${tabs}
    ${ws === 'foi' ? h`<h2>תזכורות לבקשות (${rems.length})</h2>
    <div class="list">${rems.length ? rems.map((r) => reminderRow(r, a.today)) : h`<div class="empty">אין בקשות שמחכות לתזכורת</div>`}</div>
    <h2>טיוטות שלא נשלחו (${(box.drafts || []).length})</h2>
    <div class="list">${(box.drafts || []).length ? box.drafts.map(draftRow) : h`<div class="empty">אין טיוטות</div>`}</div>` : ''}
    <h2>משימות להיום ובאיחור (${box.tasks.length})</h2>
    <div class="list">${box.tasks.length ? box.tasks.map((t) => taskRow(t, a.today)) : h`<div class="empty">אין משימות להיום</div>`}</div>
    <div class="small"><a href="#/tasks">כל המשימות שלי</a></div>
    <h2>מיילים שלא נקראו (${box.mail.length})</h2>
    <div class="list">${box.mail.length ? box.mail.map(mailRow) : h`<div class="empty">אין מיילים שלא נקראו</div>`}</div>
    ${a.more ? h`<div class="small muted">מוצגים 200 הראשונים.</div>` : ''}
    ${pushSection}`);
  bindRows(view, a.today);
  pushCard($('[data-push]', view));
}

export async function tasksView(q) {
  if (q.has('scope')) state.scope = q.get('scope') === 'all' ? 'all' : 'mine';
  render(view, h`<h1>משימות</h1>${skeleton(4)}`);
  const d = await api(`/api/tasks?scope=${state.scope}`);
  const by = Object.fromEntries(GROUPS.map(([k]) => [k, d.items.filter((t) => t.group === k)]));
  render(view, h`
    <h1>משימות ${state.scope === 'mine' ? 'שלי' : 'של כולם'}</h1>
    ${chips(state, 'scope', [['mine', 'שלי'], ['all', 'כל מה שמותר לי']])}
    ${d.items.length ? GROUPS.filter(([k]) => by[k].length).map(([k, label]) => h`<h2>${label} (${by[k].length})</h2>
      <div class="list">${by[k].map((t) => taskRow(t, d.today))}</div>`) : h`<div class="list"><div class="empty">אין משימות פתוחות</div></div>`}
    ${d.more ? h`<div class="small muted">מוצגות 300 המשימות הראשונות.</div>` : ''}
    ${pushSection}`);
  bindChips(view, state, () => tasksView(new URLSearchParams()));
  bindRows(view, d.today);
  pushCard($('[data-push]', view));
}

// ---------- Web Push opt-in ----------

const keyBytes = (b64) => Uint8Array.from(atob(b64.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0));

async function pushCard(box) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return render(box, h`<div class="small">הדפדפן הזה לא תומך בהתראות. בטלפון: פתחו את האתר בכרום, התקינו אותו (תפריט ⋮ ← "הוספה למסך הבית") והפעילו כאן.</div>`);
  }
  let st;
  try {
    st = await api('/api/push');
  } catch (e) {
    return render(box, h`<div class="bad-text">${e.message}</div>`);
  }
  if (!st.enabled) return render(box, h`<div class="small muted">ההתראות עוד לא הוגדרו בשרת.</div>`);
  const reg = await navigator.serviceWorker.getRegistration();
  if (!reg) return render(box, h`<div class="small muted">רכיב הרקע של האפליקציה עוד לא נטען. רעננו את הדף ונסו שוב.</div>`);
  let sub = await reg.pushManager.getSubscription();
  const on = !!sub && Notification.permission === 'granted' && st.subscriptions > 0;
  render(box, h`
    <div class="small">${on ? 'ההתראות פעילות במכשיר הזה.' : Notification.permission === 'denied' ? 'ההתראות חסומות בדפדפן. אפשר לשחרר אותן בהגדרות האתר (סמל המנעול).' : 'כבויות במכשיר הזה.'}
      ${st.subscriptions ? h` <span class="muted">(${st.subscriptions} מכשירים רשומים)</span>` : ''}</div>
    <div class="small muted">כל כמה דקות: מייל נכנס לתיק שלך (רק מספר התיק). כל בוקר אחרי 07:15: משימות להיום ותזכורות לבקשות (אישור קבלה, מועד מתקרב).</div>
    <div class="actions">
      ${on ? h`<button data-test>שליחת התראת בדיקה</button><button class="ghost" data-off>כיבוי</button>` : Notification.permission === 'denied' ? '' : h`<button data-on>הפעלת התראות במכשיר הזה</button>`}
    </div>`);
  $('[data-on]', box)?.addEventListener('click', async (ev) => {
    ev.target.disabled = true;
    try {
      if ((await Notification.requestPermission()) !== 'granted') throw new Error('לא ניתנה הרשאה להתראות');
      const key = keyBytes(st.publicKey);
      try {
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      } catch {
        // an old subscription made with another server key: replace it
        await (await reg.pushManager.getSubscription())?.unsubscribe();
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      }
      await api('/api/push/subscribe', { method: 'POST', body: sub.toJSON() });
      toast('ההתראות הופעלו');
    } catch (e) {
      toast(e.message, true);
    }
    pushCard(box);
  });
  $('[data-off]', box)?.addEventListener('click', async () => {
    await api('/api/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } }).catch(() => {});
    await sub.unsubscribe().catch(() => {});
    toast('ההתראות כובו במכשיר הזה');
    pushCard(box);
  });
  $('[data-test]', box)?.addEventListener('click', async (ev) => {
    ev.target.disabled = true;
    try {
      const r = await api('/api/push/test', { method: 'POST', body: {} });
      toast(r.sent ? `נשלחה ל-${r.sent} מכשירים` : 'לא נשלחה: אין מכשיר רשום', !r.sent);
    } catch (e) {
      toast(e.message, true);
    }
    ev.target.disabled = false;
  });
}
