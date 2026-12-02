// The freedom-of-information module: new requests (single, bulk, scheduled), the existing requests with their deadlines,
// and the intake of incoming mail that is not linked to its request yet. New requests go through the org's own bulk
// request engine (one authority is a bulk of one) and bulk schedules, by way of HtlWorkspaceApi.

import {
  $, $$, view, h, raw, render, checked, selected, api, apex, session, when, fullWhen, size, localToIso, isoToLocal,
  catTag, toast, mailFrame, skeleton, empty, caseRow, tabBar, chips, bindChips, pagedList, openLink,
} from './lib.js';
import { petitionHub } from './petition.js';
import { controlView } from './control.js';

export const foiTabs = (active) => tabBar([
  ['alerts', '#/foi/alerts', 'התראות', raw('<b class="badge" data-alerts-foi hidden></b>')],
  ['new', '#/foi/new', 'בקשה חדשה'],
  ['requests', '#/foi/requests', 'בקשות קיימות'],
  ['control', '#/foi/control', 'בקרה'],
  ['intake', '#/foi/intake', 'קליטה', raw('<b class="badge" data-intake hidden></b>')],
  ['petition', '#/foi/petition', 'עתירה'],
  ['search', '#/foi/search', 'חיפוש'],
], active);

export async function refreshIntake() {
  try {
    const { count } = await api('/api/intake/count');
    $$('[data-intake]').forEach((b) => { b.hidden = !count; b.textContent = count > 99 ? '99+' : count; });
  } catch { /* offline or signed out */ }
}

export async function route(parts, q) {
  const [, page, sub, extra] = parts;
  if (!page || page === 'requests') return requestsView();
  if (page === 'intake') return intakeView();
  if (page === 'control') return controlView(foiTabs('control'));
  if (page === 'petition') return petitionHub(foiTabs('petition'));
  if (page === 'new' && !sub) return newHub();
  if (page === 'new' && (sub === 'single' || sub === 'bulk')) return composerView(sub, q);
  if (page === 'bulk' && sub) return bulkView(sub);
  if (page === 'schedules') return schedulesView();
  if (page === 'schedule' && sub === 'new') return scheduleForm(null, q);
  if (page === 'schedule' && sub && extra === 'edit') return scheduleForm(sub, q);
  if (page === 'schedule' && sub) return scheduleView(sub);
  location.hash = '#/foi/requests';
}

// ---------- existing requests ----------

const reqState = { mode: 'list', status: 'open', scope: 'mine', q: '', receipt: '' };
async function requestsView() {
  render(view, h`${foiTabs('requests')}
    <form class="search" data-search><input type="search" name="q" placeholder="נושא, רשות, מספר תיק או אסמכתא" value="${reqState.q}" enterkeyhint="search"><button>סינון</button></form>
    ${chips(reqState, 'mode', [['list', 'כל הבקשות'], ['deadlines', 'לפי מועד']])}
    <div class="chips">${reqState.mode === 'list' ? h`${[['open', 'פתוחות'], ['closed', 'סגורות'], ['all', 'הכל']].map(([v, l]) => h`<button class="chip ${reqState.status === v ? 'on' : ''}" data-ck="status" data-cv="${v}">${l}</button>`)}` : ''}
      ${[['mine', 'שלי'], ['all', 'כל מה שמותר לי']].map(([v, l]) => h`<button class="chip ${reqState.scope === v ? 'on' : ''}" data-ck="scope" data-cv="${v}">${l}</button>`)}</div>
    ${reqState.mode === 'list' ? h`<div class="chips"><span class="small muted">אישור קבלה:</span>${[['', 'הכל'], ['yes', 'נרשם'], ['no', 'לא נרשם']].map(([v, l]) => h`<button class="chip ${reqState.receipt === v ? 'on' : ''}" data-ck="receipt" data-cv="${v}">${l}</button>`)}</div>` : ''}
    <div data-list>${skeleton()}</div>`);
  bindChips(view, reqState, requestsView);
  $('[data-search]', view).addEventListener('submit', (ev) => { ev.preventDefault(); reqState.q = ev.target.q.value; reqState.mode = 'list'; requestsView(); });
  const box = $('[data-list]', view);
  if (reqState.mode === 'deadlines') return deadlines(box);
  await pagedList(box, (offset) => api(`/api/cases?${new URLSearchParams({ kind: 'foi', status: reqState.status, scope: reqState.scope, q: reqState.q, receipt: reqState.receipt, offset })}`),
    caseRow, 'לא נמצאו בקשות');
}

async function deadlines(box) {
  const { due, scheduled, hidden } = await api(`/api/deadlines?days=14&scope=${reqState.scope}`);
  if (hidden) return render(box, h`<div class="note">אין לכם הרשאה לשדות המועדים. בקשו מהאדמין את ההרשאה HTL_Authority_Page.</div>`);
  const overdue = due.filter((c) => (c.HTL_Days_Left__c ?? 0) < 0);
  const week = due.filter((c) => (c.HTL_Days_Left__c ?? 0) >= 0 && c.HTL_Days_Left__c <= 6);
  const later = due.filter((c) => (c.HTL_Days_Left__c ?? 0) > 6);
  const block = (title, list, none) => h`<h2>${title} (${list.length})</h2>${list.length ? h`<div class="list">${list.map(caseRow)}</div>` : empty(none)}`;
  render(box, h`
    ${block('חלף המועד', overdue, 'אין בקשות באיחור')}
    ${block('השבוע', week, 'אין מועדים השבוע')}
    ${block('בשבועיים הקרובים', later, 'אין')}
    <h2>מתוזמנות לשליחה (${scheduled.length})</h2>
    ${scheduled.length ? h`<div class="list">${scheduled.map(scheduledRow)}</div>` : empty('אין')}`);
}

const scheduledRow = (c) => h`<a class="row" href="#/case/${c.Id}">
  <div class="l1"><span class="who">${c.Subject}</span><time>${c.HTL_Scheduled_Send__c ? fullWhen(c.HTL_Scheduled_Send__c) : ''}</time></div>
  <div class="l3"><span class="ltr">#${c.CaseNumber}</span><span>${c.Account?.Name || ''}</span><span class="tag">מתוזמנת</span></div></a>`;

// ---------- intake: incoming mail about requests that is not linked yet ----------

const intakeState = { scope: 'all' };
async function intakeView() {
  render(view, h`${foiTabs('intake')}
    <p class="muted small">מענים של רשויות ומיילים בנושא בקשות מידע שהנתב לא הצליח לשייך לבקשה. שיוך מעדכן את תאריכי הבקשה, הסטטוס והמועד.</p>
    ${chips(intakeState, 'scope', [['mine', 'שלי'], ['all', 'כל מה שמותר לי']])}
    <div data-list>${skeleton()}</div>`);
  bindChips(view, intakeState, intakeView);
  const box = $('[data-list]', view);
  const row = (c) => h`<div class="row split">
    <a href="#/case/${c.Id}" class="grow">
      <div class="l1"><span class="who">${c.SuppliedName || c.SuppliedEmail || c.Subject || '(ללא שולח)'}</span><time>${when(c.CreatedDate)}</time></div>
      <div class="l2">${c.Subject || '(ללא נושא)'}</div>
      <div class="l3"><span class="ltr">#${c.CaseNumber}</span>${c.HTL_Email_Type__c ? h`<span class="tag">${c.HTL_Email_Type__c}</span>` : ''}${catTag(c)}${intakeState.scope === 'all' && c.Owner?.Name ? h`<span>${c.Owner.Name}</span>` : ''}</div>
    </a>
    <button class="ghost" data-link="${c.Id}">שיוך</button></div>`;
  const load = async () => {
    await pagedList(box, async (offset) => {
      const r = await api(`/api/intake?${new URLSearchParams({ scope: intakeState.scope, offset })}`);
      if (r.hidden) return { items: [], more: false };
      return r;
    }, row, 'אין מיילים שממתינים לשיוך');
  };
  box.addEventListener('click', (e) => {
    const b = e.target.closest('[data-link]');
    if (b) openLink(b.dataset.link, () => { load(); refreshIntake(); });
  });
  await load();
}

// ---------- new request: the hub ----------

async function newHub() {
  render(view, h`${foiTabs('new')}
    <div class="cards">
      <a class="card choice" href="#/foi/new/single"><b>בקשה לרשות אחת</b><span>מתבניות הבקשה ב-Salesforce, לרשות אחת. אפשר לשלוח עכשיו או לקבוע מועד.</span></a>
      <a class="card choice" href="#/foi/new/bulk"><b>בקשה רוחבית</b><span>אותה בקשה להרבה רשויות, לפי סוג רשות או שם. תצוגה מקדימה ושליחת ניסיון לפני השליחה.</span></a>
      <a class="card choice" href="#/foi/schedules"><b>בקשות מתוזמנות</b><span>שליחה חד פעמית במועד עתידי, או בקשה מחזורית (חודשית, רבעונית, שנתית) עם תקופה מתעדכנת.</span></a>
    </div>
    <h2>תזמונים קרובים</h2><div data-sched>${skeleton(2)}</div>`);
  try {
    const st = await apex('schedules');
    const active = st.schedules.filter((s) => s.status !== 'הסתיים').slice(0, 5);
    render($('[data-sched]', view), active.length ? h`<div class="list">${active.map(scheduleRow)}</div>` : empty('אין תזמונים פעילים'));
  } catch (e) {
    render($('[data-sched]', view), h`<div class="note bad">${e.message}</div>`);
  }
}

// ---------- shared pieces of the request forms ----------

let contextCache = null;
async function newContext() {
  if (!contextCache) contextCache = await apex('newContext');
  return contextCache;
}

// Picks authorities. multi: a checklist with filters by type and name; otherwise one authority by name.
// picked: Map id → authority row from HtlBulkRequestController ({id, name, type, emails, commissioner, hasEmail}).
function authorityPicker(box, ctx, picked, { multi, onChange = () => {} }) {
  const st = { types: new Set(), withEmail: true, rows: [] };
  const draw = () => {
    render(box, h`
      ${multi ? h`<div class="field"><label>סוג רשות</label><div class="chips wrap">${ctx.types.map((t) => h`<button type="button" class="chip ${st.types.has(t.value) ? 'on' : ''}" data-type="${t.value}">${t.label}</button>`)}</div></div>` : ''}
      <form class="search" data-find><input type="search" name="term" placeholder="${multi ? 'סינון לפי שם (לא חובה)' : 'שם הרשות'}" enterkeyhint="search"><button>${multi ? 'הצגת רשויות' : 'חיפוש'}</button></form>
      ${multi ? h`<label class="check"><input type="checkbox" data-withemail ${checked(st.withEmail)}> רק רשויות שיש להן כתובת</label>` : ''}
      <div data-found></div>
      <div data-picked></div>`);
    $$('[data-type]', box).forEach((b) => b.addEventListener('click', () => {
      if (st.types.has(b.dataset.type)) st.types.delete(b.dataset.type); else st.types.add(b.dataset.type);
      b.classList.toggle('on');
    }));
    $('[data-withemail]', box)?.addEventListener('change', (e) => { st.withEmail = e.target.checked; });
    $('[data-find]', box).addEventListener('submit', find);
    drawPicked();
  };
  const find = async (ev) => {
    ev.preventDefault();
    const term = ev.target.term.value.trim();
    if (!multi && term.length < 2) return toast('יש להקליד לפחות שני תווים', true);
    if (multi && !term && !st.types.size) return toast('בחרו סוג רשות או הקלידו שם', true);
    const found = $('[data-found]', box);
    render(found, h`<div class="spinner">מחפש…</div>`);
    try {
      st.rows = (await apex('authorities', { types: [...st.types], term, withEmail: multi && st.withEmail })).authorities;
      drawFound();
    } catch (e) {
      render(found, h`<div class="note bad">${e.message}</div>`);
    }
  };
  const authLine = (a) => h`<span><b>${a.name}</b>${a.type ? h` <span class="small muted">${a.type}</span>` : ''}<br>
    <span class="small ${a.hasEmail ? 'muted' : 'bad-text'} ltr">${a.emails}</span>${a.commissioner ? h`<span class="small muted"> · ${a.commissioner}</span>` : ''}</span>`;
  const drawFound = () => {
    const found = $('[data-found]', box);
    if (!st.rows.length) return render(found, empty('לא נמצאו רשויות'));
    render(found, h`${multi ? h`<div class="toolbar"><span class="small muted">${st.rows.length} רשויות</span><button type="button" class="ghost small-btn" data-all>בחירת כולן</button><button type="button" class="ghost small-btn" data-none>ניקוי</button></div>` : ''}
      <div class="list picker">${st.rows.map((a) => h`<label class="row check"><input type="${multi ? 'checkbox' : 'radio'}" name="auth" value="${a.id}" ${checked(picked.has(a.id))}>${authLine(a)}</label>`)}</div>`);
    $$('input[name=auth]', found).forEach((i) => i.addEventListener('change', () => {
      const a = st.rows.find((r) => r.id === i.value);
      if (!multi) picked.clear();
      if (i.checked) picked.set(a.id, a); else picked.delete(a.id);
      drawPicked();
    }));
    $('[data-all]', found)?.addEventListener('click', () => { st.rows.forEach((a) => picked.set(a.id, a)); drawFound(); drawPicked(); });
    $('[data-none]', found)?.addEventListener('click', () => { st.rows.forEach((a) => picked.delete(a.id)); drawFound(); drawPicked(); });
  };
  const drawPicked = () => {
    const el = $('[data-picked]', box);
    const list = [...picked.values()];
    if (!list.length) { render(el, h`<div class="small muted">${multi ? 'לא נבחרו רשויות' : 'לא נבחרה רשות'}</div>`); onChange(); return; }
    const noMail = list.filter((a) => !a.hasEmail).length;
    render(el, multi
      ? h`<div class="note ok">נבחרו ${list.length} רשויות${noMail ? h`, מהן ${noMail} בלי כתובת (לא יישלח אליהן)` : ''}.</div>`
      : h`<div class="picked card">${authLine(list[0])}<a class="small" href="#/account/${list[0].id}">דף הרשות</a></div>`);
    onChange();
  };
  draw();
}

// files for a new request: uploaded to the user's library, attached by ContentDocumentId
function filesBox(box, docs) {
  const draw = () => {
    render(box, h`${docs.size ? h`<ul class="files">${[...docs].map(([id, f]) => h`<li><span>📄</span><span class="grow">${f.title}</span><span class="muted small">${size(f.size)}</span><button type="button" class="ghost small-btn" data-rm="${id}">הסרה</button></li>`)}</ul>` : h`<div class="small muted">אין קבצים. קבצי התבנית מצורפים מעצמם.</div>`}
      <label class="ghost upload"><input type="file" multiple data-up> <span class="small muted">הוספת קובץ</span></label>`);
    $$('[data-rm]', box).forEach((b) => b.addEventListener('click', () => { docs.delete(b.dataset.rm); draw(); }));
    $('[data-up]', box).addEventListener('change', async (ev) => {
      for (const f of ev.target.files) {
        if (f.size > 10 * 1024 * 1024) { toast(`${f.name}: גדול מ-10MB`, true); continue; }
        try {
          toast(`מעלה ${f.name}…`);
          const r = await api('/api/library/upload', { method: 'POST', body: f, headers: { 'X-Filename': encodeURIComponent(f.name), 'Content-Type': 'application/octet-stream' } });
          docs.set(r.documentId, { title: f.name, size: r.size });
          draw();
        } catch (e) {
          toast(e.message, true);
        }
      }
    });
  };
  draw();
}

// the template, subject and the fields the template asks for
function requestFields(ctx, values = {}) {
  return h`
    <div class="field"><label for="r-tpl">תבנית</label><select id="r-tpl" data-tpl>
      <option value="">ללא תבנית: נוסח חופשי</option>
      ${ctx.templates.map((t) => h`<option value="${t.value}" ${selected(t.value === values.templateId)}>${t.label}</option>`)}</select></div>
    <div class="field"><label for="r-subj">נושא הבקשה</label><input id="r-subj" type="text" data-subject maxlength="200" value="${values.subject || ''}" placeholder="למשל: נתוני אכיפה 2025">
      <div class="small muted">כותרת המייל: "בקשת חופש מידע - " ואחריו הנושא.</div></div>
    <div class="field" data-need="period"><label for="r-period">תקופת הבקשה</label><input id="r-period" type="text" data-period value="${values.period || ''}" placeholder="למשל: 1.1.2025 עד 31.12.2025"></div>
    <div class="field" data-need="detail"><label for="r-detail">בעלי התפקידים</label><textarea id="r-detail" data-detail>${values.detail || ''}</textarea></div>
    <div class="field" data-need="body"><label for="r-body">נוסח הבקשה</label><textarea id="r-body" data-body style="min-height:180px">${values.body || ''}</textarea></div>`;
}
function bindRequestFields(root, ctx) {
  const show = (need, on) => { const el = $(`[data-need=${need}]`, root); if (el) el.hidden = !on; };
  const sync = () => {
    const t = ctx.templates.find((x) => x.value === $('[data-tpl]', root).value);
    show('period', t?.needsPeriod);
    show('detail', t?.needsDetail);
    show('body', !t || t.needsBody);
  };
  $('[data-tpl]', root).addEventListener('change', sync);
  sync();
}
const readRequestFields = (root) => {
  const val = (sel) => ($(sel, root).closest('[data-need]')?.hidden ? '' : $(sel, root).value.trim());
  return { templateId: $('[data-tpl]', root).value || null, subject: $('[data-subject]', root).value.trim(), period: val('[data-period]'), detail: val('[data-detail]'), body: val('[data-body]') };
};

function previewHtml(p) {
  return h`<div class="card">
    <div class="note ${p.recipients.length ? 'ok' : 'bad'}">${p.recipients.length} רשויות עם כתובת${p.missing.length ? h` · ${p.missing.length} בלי כתובת, לא יישלח אליהן: ${p.missing.map((a) => a.name).join(', ')}` : ''}</div>
    <dl class="kv"><dt>נושא</dt><dd>${p.subject}</dd><dt>רשות לדוגמה</dt><dd>${p.sampleAuthority || ''}</dd><dt>אל</dt><dd class="ltr">${p.sampleTo || ''}</dd>
      <dt>מאת</dt><dd class="ltr">${p.fromAddress || 'אין הרשאת שליחה'}</dd>${p.emailsLeftToday != null ? h`<dt>מכסה יומית</dt><dd>נותרו ${p.emailsLeftToday} מיילים היום</dd>` : ''}</dl>
    ${p.sendAs ? h`<p class="small muted">${p.sendAs}</p>` : ''}
    ${p.sampleHtml ? h`<iframe class="sample" sandbox="allow-same-origin allow-popups" title="המייל לדוגמה" referrerpolicy="no-referrer"></iframe>` : ''}</div>`;
}

// ---------- new request: one authority or many ----------

async function composerView(mode, q) {
  const multi = mode === 'bulk';
  render(view, h`${foiTabs('new')}<div class="crumbs"><a href="#/foi/new">בקשה חדשה</a> › ${multi ? 'בקשה רוחבית' : 'בקשה לרשות אחת'}</div><div data-form>${skeleton(3)}</div>`);
  const { context: ctx, sendersText } = await newContext();
  const picked = new Map();
  const docs = new Map();
  if (q.get('account')) {
    try {
      const { authority } = await apex('authority', { accountId: q.get('account') });
      if (authority) picked.set(authority.id, authority);
    } catch (e) { toast(e.message, true); }
  }
  const form = $('[data-form]', view);
  render(form, h`
    ${ctx.canSend ? h`<div class="small muted">נשלח מ-<b class="ltr">${ctx.fromAddress}</b>. ${ctx.sendAs || ''}</div>`
      : h`<div class="note bad">רק ${sendersText} יכולים לשלוח בקשות. אפשר להכין ולראות תצוגה מקדימה.</div>`}
    <section class="card"><h3>${multi ? 'רשויות' : 'רשות'}</h3><div data-picker></div></section>
    <section class="card"><h3>הבקשה</h3>${requestFields(ctx)}</section>
    <section class="card"><h3>קבצים מצורפים</h3><div data-files></div></section>
    <section class="card"><h3>שליחה</h3>
      <label class="check"><input type="checkbox" data-bcc checked> עותק מוסתר אל <span class="ltr">${ctx.bccAddress || 'תיבת השולח'}</span></label>
      <div class="chips"><label class="chip-radio"><input type="radio" name="when" value="now" checked> עכשיו</label><label class="chip-radio"><input type="radio" name="when" value="later"> במועד מאוחר יותר</label></div>
      <div class="field" data-at hidden><label for="r-at">מועד השליחה (שעון ישראל)</label><input id="r-at" type="datetime-local" data-atv></div>
      <div class="actions">
        <button class="ghost" data-preview>תצוגה מקדימה</button>
        <button class="ghost" data-test ${ctx.canSend ? '' : raw('disabled')}>שליחת ניסיון אליי</button>
        <button data-send ${ctx.canSend ? '' : raw('disabled')}>שליחה</button>
      </div>
      <div data-confirm></div>
      <div data-out></div>
    </section>`);
  authorityPicker($('[data-picker]', form), ctx, picked, { multi });
  bindRequestFields(form, ctx);
  filesBox($('[data-files]', form), docs);
  const later = () => $('input[name=when]:checked', form).value === 'later';
  $$('input[name=when]', form).forEach((r) => r.addEventListener('change', () => {
    $('[data-at]', form).hidden = !later();
    $('[data-send]', form).textContent = later() ? 'קביעת התזמון' : 'שליחה';
    $('[data-test]', form).hidden = later();
  }));

  const request = (extra = {}) => ({ accountIds: [...picked.keys()], ...readRequestFields(form), bcc: $('[data-bcc]', form).checked,
    contentDocumentIds: [...docs.keys()], ...extra });
  const out = $('[data-out]', form);
  const confirmBox = $('[data-confirm]', form);
  const check = (req) => {
    if (!req.accountIds.length) return multi ? 'לא נבחרו רשויות' : 'לא נבחרה רשות';
    if (!req.subject) return 'חסר נושא לבקשה';
    if (!req.templateId && !req.body) return 'חסר נוסח הבקשה';
    return null;
  };

  const preview = async () => {
    const req = request();
    const bad = check(req);
    if (bad) { toast(bad, true); return null; }
    render(out, h`<div class="spinner">מכין תצוגה מקדימה…</div>`);
    try {
      const p = await apex('bulkPreview', { req });
      render(out, previewHtml(p));
      if (p.sampleHtml) mailFrame($('iframe', out), p.sampleHtml);
      return p;
    } catch (e) {
      render(out, h`<div class="note bad">${e.message}</div>`);
      return null;
    }
  };
  $('[data-preview]', form).addEventListener('click', preview);

  // a second, explicit step before anything leaves
  const confirm = (text, yes, run) => {
    render(confirmBox, h`<div class="note"><b>${text}</b><div class="actions"><button data-yes>${yes}</button><button class="ghost" data-no>ביטול</button></div></div>`);
    $('[data-no]', confirmBox).addEventListener('click', () => render(confirmBox, ''));
    $('[data-yes]', confirmBox).addEventListener('click', async (ev) => {
      ev.target.disabled = true;
      ev.target.textContent = 'רגע…';
      try { await run(); } catch (e) { toast(e.message, true); ev.target.disabled = false; ev.target.textContent = yes; }
    });
  };

  $('[data-test]', form).addEventListener('click', async () => {
    const p = await preview();
    if (!p) return;
    confirm(`שליחת ניסיון אחת אל ${session.me.email}, בנוסח של ${p.sampleAuthority || 'הרשות הראשונה'}. נפתח תיק אחד לרשות הזו.`, 'לשלוח ניסיון', async () => {
      const { bulkId } = await apex('bulkSend', { req: request({ testAddress: session.me.email }) });
      toast('מייל הניסיון בדרך');
      location.hash = `#/foi/bulk/${bulkId}`;
    });
  });

  $('[data-send]', form).addEventListener('click', async () => {
    if (later()) return scheduleOnce();
    const p = await preview();
    if (!p) return;
    if (!p.recipients.length) return toast('אין לאף רשות כתובת מייל', true);
    confirm(`לשלוח עכשיו ל-${p.recipients.length} ${p.recipients.length === 1 ? 'רשות' : 'רשויות'} מ-${p.fromAddress}?`, 'כן, לשלוח', async () => {
      const { bulkId } = await apex('bulkSend', { req: request() });
      toast('השליחה התחילה');
      location.hash = `#/foi/bulk/${bulkId}`;
    });
  });

  // "later": a one-off bulk schedule with a fixed list
  const scheduleOnce = async () => {
    const req = request();
    const bad = check(req);
    if (bad) return toast(bad, true);
    const at = localToIso($('[data-atv]', form).value);
    if (!at || new Date(at) <= new Date()) return toast('מועד השליחה חייב להיות בעתיד', true);
    confirm(`לתזמן ל-${fullWhen(at)}? הבקשות ייפתחו עכשיו בסטטוס "מתוזמנת" ויישלחו במועד.`, 'כן, לתזמן', async () => {
      const draft = { name: req.subject.slice(0, 80), frequency: 'חד פעמי', nextRun: at, selectionMode: 'רשימה קבועה', accountIds: req.accountIds,
        templateId: req.templateId, subject: req.subject, body: req.body, periodMode: req.period ? 'קבועה' : 'ללא', period: req.period,
        detail: req.detail, bcc: req.bcc, contentDocumentIds: req.contentDocumentIds };
      const { scheduleId } = await apex('scheduleSave', { draft });
      toast('התזמון נשמר');
      location.hash = `#/foi/schedule/${scheduleId}`;
    });
  };
}

// ---------- a bulk request's progress ----------

async function bulkView(bulkId) {
  render(view, h`${foiTabs('new')}<div data-b>${skeleton(3)}</div>`);
  const box = $('[data-b]', view);
  let tries = 0;
  const draw = async () => {
    if (!location.hash.includes(bulkId)) return;
    const { bulk: b, cases } = await api(`/api/bulk/${bulkId}`);
    const running = b.Status__c === 'בשליחה';
    render(box, h`<div class="card">
      <div class="small muted ltr">${b.Name}</div>
      <h1>${b.Subject__c || ''}</h1>
      <div class="meta"><span class="tag ${running ? 'warn' : b.Status__c === 'נשלחה' ? 'ok' : 'bad'}">${b.Status__c}</span>${b.Test_Address__c ? h`<span class="tag">ניסיון אל <span class="ltr">${b.Test_Address__c}</span></span>` : ''}</div>
      <dl class="kv"><dt>נבחרו</dt><dd>${b.Selected_Count__c ?? ''}</dd><dt>נשלחו</dt><dd>${b.Sent_Count__c ?? (running ? '…' : 0)}</dd>
        <dt>נכשלו</dt><dd>${b.Failed_Count__c ?? ''}</dd><dt>בלי כתובת</dt><dd>${b.Missing_Email_Count__c ?? ''}</dd>
        ${b.Template_Name__c ? h`<dt>תבנית</dt><dd>${b.Template_Name__c}</dd>` : ''}<dt>נוצרה</dt><dd>${fullWhen(b.CreatedDate)}</dd></dl>
      ${b.Errors__c ? h`<div class="note bad" style="white-space:pre-wrap">${b.Errors__c}</div>` : ''}
      ${b.Missing_Email__c ? h`<details><summary class="muted">רשויות בלי כתובת</summary><pre class="plain">${b.Missing_Email__c}</pre></details>` : ''}
      ${running ? h`<p class="small muted">השליחה רצה ברקע ב-Salesforce. הדף מתעדכן מעצמו.</p>` : ''}</div>
      <h2>הבקשות שנפתחו (${cases.length})</h2>${cases.length ? h`<div class="list">${cases.map(caseRow)}</div>` : empty(running ? 'עוד לא נפתחו' : 'אין')}`);
    if (running && tries++ < 40) setTimeout(() => draw().catch(() => {}), 3000);
  };
  await draw();
}

// ---------- schedules ----------

const scheduleRow = (s) => h`<a class="row" href="#/foi/schedule/${s.id}">
  <div class="l1"><span class="who">${s.name}</span><time>${s.nextRun ? fullWhen(s.nextRun) : ''}</time></div>
  <div class="l3"><span class="tag ${s.status === 'פעיל' ? 'ok' : s.status === 'ממתין לאישור' ? 'warn' : 'grey'}">${s.status}</span><span>${s.frequency}</span>
    ${s.pendingCount ? h`<span>${s.pendingCount} מתוזמנות</span>` : ''}<span>${s.owner}</span>${s.lastResult ? h`<span>${s.lastResult}</span>` : ''}</div></a>`;

async function schedulesView() {
  render(view, h`${foiTabs('new')}<div class="crumbs"><a href="#/foi/new">בקשה חדשה</a> › בקשות מתוזמנות</div><div data-s>${skeleton()}</div>`);
  const st = await apex('schedules');
  const box = $('[data-s]', view);
  const groups = [['פעיל', 'פעילים'], ['ממתין לאישור', 'ממתינים לאישור'], ['מושהה', 'מושהים'], ['הסתיים', 'הסתיימו']];
  render(box, h`
    ${st.pausedAll ? h`<div class="note bad">כל התזמונים מושהים ("השהה הכול"). שום תזמון לא ירוץ עד שההשהיה תבוטל ב-Salesforce.</div>` : ''}
    <div class="actions">${st.canSchedule ? h`<a class="button" href="#/foi/schedule/new">תזמון חדש</a>` : h`<div class="note">תזמון רץ בשם מי שיצר אותו, ולכן רק השולחים המורשים יוצרים תזמונים.</div>`}</div>
    ${groups.map(([value, title]) => {
      const rows = st.schedules.filter((s) => s.status === value);
      return rows.length ? h`<h2>${title} (${rows.length})</h2><div class="list">${rows.map(scheduleRow)}</div>` : '';
    })}
    ${st.schedules.length ? '' : empty('אין תזמונים')}`);
}

async function scheduleView(id) {
  render(view, h`${foiTabs('new')}<div class="crumbs"><a href="#/foi/new">בקשה חדשה</a> › <a href="#/foi/schedules">בקשות מתוזמנות</a></div><div data-s>${skeleton(3)}</div>`);
  const d = await apex('schedule', { scheduleId: id });
  const r = d.row;
  const g = d.draft;
  const box = $('[data-s]', view);
  render(box, h`<div class="card">
      <h1>${r.name}</h1>
      <div class="meta"><span class="tag ${r.status === 'פעיל' ? 'ok' : r.status === 'ממתין לאישור' ? 'warn' : 'grey'}">${r.status}</span><span class="tag grey">${r.frequency}</span></div>
      <dl class="kv">
        <dt>ההרצה הבאה</dt><dd>${r.nextRun ? fullWhen(r.nextRun) : '—'}</dd>
        <dt>הרצה אחרונה</dt><dd>${r.lastRun ? fullWhen(r.lastRun) : '—'}${r.lastResult ? ` · ${r.lastResult}` : ''}</dd>
        ${r.lastError ? h`<dt>שגיאה</dt><dd class="bad-text">${r.lastError}</dd>` : ''}
        <dt>בעלים</dt><dd>${r.owner}</dd>
        <dt>רשויות</dt><dd>${r.selection || ''}</dd>
        <dt>תבנית</dt><dd>${r.templateName || 'נוסח חופשי'}</dd>
        <dt>נושא</dt><dd>${r.subject || g.subject || ''}</dd>
        ${g.periodMode && g.periodMode !== 'ללא' ? h`<dt>תקופה</dt><dd>${g.periodMode === 'קבועה' ? g.period : `התקופה הקודמת (${g.periodUnit})`}</dd>` : ''}
        <dt>תקרה להרצה</dt><dd>${r.maxRecipients ?? ''}</dd>
        ${d.files.length ? h`<dt>קבצים</dt><dd>${d.files.map((f) => f.title).join(', ')}</dd>` : ''}
      </dl>
      <div class="actions">
        <button class="ghost" data-dry>הרצת ניסיון</button>
        ${r.isMine ? h`<a class="button ghost" href="#/foi/schedule/${id}/edit">עריכה</a>
          ${r.status === 'מושהה' ? h`<button class="ghost" data-pause="0">חידוש</button>` : r.status !== 'הסתיים' ? h`<button class="ghost" data-pause="1">השהיה</button>` : ''}
          ${r.status === 'ממתין לאישור' ? h`<button data-run>אישור והרצה עכשיו</button>` : ''}` : ''}
      </div>
      <div data-confirm></div><div data-out></div></div>
    <h2>בקשות מתוזמנות שנפתחו (${d.cases.length})</h2>
    ${d.cases.length ? h`<div class="list">${d.cases.map((c) => h`<a class="row" href="#/case/${c.id}"><div class="l1"><span class="who">${c.authority || ''}</span><time>${c.sendAt ? fullWhen(c.sendAt) : ''}</time></div>
      <div class="l3"><span class="ltr">#${c.caseNumber}</span><span>${c.subject || ''}</span>${c.files ? h`<span>📎 ${c.files}</span>` : ''}</div></a>`)}</div>` : empty('אין')}
    <h2>הרצות קודמות (${d.history.length})</h2>
    ${d.history.length ? h`<div class="list">${d.history.map((x) => h`<a class="row" href="#/foi/bulk/${x.id}"><div class="l1"><span class="who">${x.period || x.name}</span><time>${when(x.createdDate)}</time></div>
      <div class="l3"><span class="tag grey">${x.status}</span><span>${x.sent ?? 0} נשלחו מתוך ${x.selected ?? 0}</span>${x.failed ? h`<span class="bad-text">${x.failed} נכשלו</span>` : ''}${x.missing ? h`<span>${x.missing} בלי כתובת</span>` : ''}</div></a>`)}</div>` : empty('עוד לא רץ')}`);

  const out = $('[data-out]', box);
  $('[data-dry]', box).addEventListener('click', async () => {
    render(out, h`<div class="spinner">מריץ ניסיון…</div>`);
    try {
      const dry = await apex('scheduleDryRun', { scheduleId: id });
      render(out, h`<div class="note ${dry.overMax ? 'bad' : 'ok'}">ההרצה ב-${dry.runAt ? fullWhen(dry.runAt) : '—'}${dry.period ? ` · תקופה: ${dry.period}` : ''} · ${dry.count} רשויות
        ${dry.overMax ? ` · מעל התקרה (${dry.maxRecipients}): תיעצר לאישור` : ''}${dry.pausedAll ? ' · כל התזמונים מושהים' : ''}</div>
        ${dry.noAddress?.length ? h`<div class="note">בלי כתובת: ${dry.noAddress.join(', ')}</div>` : ''}
        ${dry.preview ? previewHtml(dry.preview) : ''}`);
      if (dry.preview?.sampleHtml) mailFrame($('iframe', out), dry.preview.sampleHtml);
    } catch (e) {
      render(out, h`<div class="note bad">${e.message}</div>`);
    }
  });
  $('[data-pause]', box)?.addEventListener('click', async (ev) => {
    ev.target.disabled = true;
    try {
      await apex('schedulePause', { scheduleId: id, paused: ev.target.dataset.pause === '1' });
      toast(ev.target.dataset.pause === '1' ? 'התזמון הושהה' : 'התזמון חודש');
      scheduleView(id);
    } catch (e) { toast(e.message, true); ev.target.disabled = false; }
  });
  $('[data-run]', box)?.addEventListener('click', () => {
    const c = $('[data-confirm]', box);
    render(c, h`<div class="note"><b>להריץ עכשיו ולשלוח לכל הרשויות של התזמון, גם מעל התקרה?</b><div class="actions"><button data-yes>כן, להריץ</button><button class="ghost" data-no>ביטול</button></div></div>`);
    $('[data-no]', c).addEventListener('click', () => render(c, ''));
    $('[data-yes]', c).addEventListener('click', async (ev) => {
      ev.target.disabled = true;
      try {
        const o = await apex('scheduleRunNow', { scheduleId: id });
        toast(o.message || 'ההרצה התחילה');
        if (o.bulkId) location.hash = `#/foi/bulk/${o.bulkId}`; else scheduleView(id);
      } catch (e) { toast(e.message, true); ev.target.disabled = false; }
    });
  });
}

const FREQUENCIES = ['חד פעמי', 'חודשי', 'רבעוני', 'חצי שנתי', 'שנתי'];
const PERIOD_UNITS = ['חודש', 'רבעון', 'חצי שנה', 'שנה'];

async function scheduleForm(id) {
  render(view, h`${foiTabs('new')}<div class="crumbs"><a href="#/foi/new">בקשה חדשה</a> › <a href="#/foi/schedules">בקשות מתוזמנות</a> › ${id ? 'עריכה' : 'תזמון חדש'}</div><div data-f>${skeleton(3)}</div>`);
  const [{ context: ctx }, st, detail] = await Promise.all([newContext(), apex('schedules'), id ? apex('schedule', { scheduleId: id }) : null]);
  const g = detail?.draft || { frequency: 'חודשי', selectionMode: 'לפי סוג רשות', types: [], periodMode: 'ללא', bcc: true, maxRecipients: st.defaultMax };
  const picked = new Map((detail?.accounts || []).map((a) => [a.id, a]));
  const docs = new Map();
  const types = new Set(g.types || []);
  const form = $('[data-f]', view);
  render(form, h`
    <section class="card"><h3>מתי</h3>
      <div class="field"><label for="s-name">שם התזמון</label><input id="s-name" type="text" data-name maxlength="80" value="${g.name || ''}"></div>
      <div class="field"><label for="s-freq">תדירות</label><select id="s-freq" data-freq>${FREQUENCIES.map((f) => h`<option ${selected(f === g.frequency)}>${f}</option>`)}</select></div>
      <div class="field"><label for="s-at">${id ? 'ההרצה הבאה' : 'ההרצה הראשונה'} (שעון ישראל)</label><input id="s-at" type="datetime-local" data-at value="${isoToLocal(g.nextRun)}"></div>
    </section>
    <section class="card"><h3>רשויות</h3>
      <div class="chips"><label class="chip-radio"><input type="radio" name="sel" value="לפי סוג רשות" ${checked(g.selectionMode !== 'רשימה קבועה')}> לפי סוג רשות (מתעדכן בכל הרצה)</label>
        <label class="chip-radio"><input type="radio" name="sel" value="רשימה קבועה" ${checked(g.selectionMode === 'רשימה קבועה')}> רשימה קבועה</label></div>
      <div data-bytype><div class="chips wrap">${ctx.types.map((t) => h`<button type="button" class="chip ${types.has(t.value) ? 'on' : ''}" data-type="${t.value}">${t.label}</button>`)}</div></div>
      <div data-fixed></div>
    </section>
    <section class="card"><h3>הבקשה</h3>${requestFields(ctx, g)}
      <div class="field"><label for="s-pmode">תקופה בבקשה</label><select id="s-pmode" data-pmode>${['ללא', 'קבועה', 'התקופה הקודמת'].map((m) => h`<option ${selected(m === g.periodMode)}>${m}</option>`)}</select>
        <div class="small muted">"התקופה הקודמת": בכל הרצה התקופה שהסתיימה (למשל הרבעון הקודם). בנוסח חופשי אפשר לכתוב {תקופה}.</div></div>
      <div class="field" data-punit><label for="s-unit">יחידת התקופה</label><select id="s-unit" data-unit>${PERIOD_UNITS.map((u) => h`<option ${selected(u === g.periodUnit)}>${u}</option>`)}</select></div>
    </section>
    <section class="card"><h3>קבצים</h3>${detail?.files.length ? h`<div class="small muted">כבר מצורפים: ${detail.files.map((f) => f.title).join(', ')}</div>` : ''}<div data-files></div></section>
    <section class="card"><h3>בקרה</h3>
      <label class="check"><input type="checkbox" data-bcc ${checked(g.bcc)}> עותק מוסתר לתיבת השולח</label>
      <div class="field"><label for="s-max">תקרת רשויות להרצה (מעליה ההרצה נעצרת לאישור)</label><input id="s-max" type="text" inputmode="numeric" data-max value="${g.maxRecipients ?? st.defaultMax}"></div>
      <div class="field"><label for="s-notify">הודעה על כל הרצה אל</label><input id="s-notify" type="email" dir="ltr" data-notify value="${g.notifyEmail || ''}" placeholder="${st.userEmail}"></div>
      <p class="small muted">בשמירה רצה הרצת ניסיון של ההרצה הבאה. הבקשות של ההרצה הבאה נפתחות בסטטוס "מתוזמנת" ונשלחות במועד, בשם ${st.userName}.</p>
      <div class="actions"><button data-save>שמירה</button><a class="button ghost" href="${id ? `#/foi/schedule/${id}` : '#/foi/schedules'}">ביטול</a></div>
    </section>`);
  bindRequestFields(form, ctx);
  // a period field of the template is filled by the period mode here
  $('[data-need=period]', form).remove();
  filesBox($('[data-files]', form), docs);
  authorityPicker($('[data-fixed]', form), ctx, picked, { multi: true });
  $$('[data-type]', $('[data-bytype]', form)).forEach((b) => b.addEventListener('click', () => {
    if (types.has(b.dataset.type)) types.delete(b.dataset.type); else types.add(b.dataset.type);
    b.classList.toggle('on');
  }));
  const fixed = () => $('input[name=sel]:checked', form).value === 'רשימה קבועה';
  const syncSel = () => { $('[data-bytype]', form).hidden = fixed(); $('[data-fixed]', form).hidden = !fixed(); };
  $$('input[name=sel]', form).forEach((r) => r.addEventListener('change', syncSel));
  syncSel();
  const syncPeriod = () => {
    const m = $('[data-pmode]', form).value;
    $('[data-punit]', form).hidden = m !== 'התקופה הקודמת';
    $('[data-fixedperiod]', form)?.remove();
    if (m === 'קבועה') {
      $('[data-pmode]', form).closest('.field').insertAdjacentHTML('afterend', h`<div class="field" data-fixedperiod><label for="s-period">התקופה</label><input id="s-period" type="text" data-period value="${g.period || ''}"></div>`.s);
    }
  };
  $('[data-pmode]', form).addEventListener('change', syncPeriod);
  syncPeriod();

  $('[data-save]', form).addEventListener('click', async (ev) => {
    const f = readRequestFieldsNoPeriod(form);
    const draft = {
      id: id || null, name: $('[data-name]', form).value.trim(), frequency: $('[data-freq]', form).value, nextRun: localToIso($('[data-at]', form).value),
      selectionMode: fixed() ? 'רשימה קבועה' : 'לפי סוג רשות', types: fixed() ? [] : [...types], accountIds: fixed() ? [...picked.keys()] : [],
      ...f, periodMode: $('[data-pmode]', form).value, period: $('[data-period]', form)?.value.trim() || null, periodUnit: $('[data-unit]', form).value,
      bcc: $('[data-bcc]', form).checked, maxRecipients: Number.parseInt($('[data-max]', form).value, 10) || null,
      notifyEmail: $('[data-notify]', form).value.trim() || null, contentDocumentIds: [...docs.keys()],
    };
    if (!draft.name) return toast('חסר שם לתזמון', true);
    if (!draft.nextRun) return toast('חסר מועד', true);
    if (!fixed() && !draft.types.length) return toast('בחרו לפחות סוג רשות אחד', true);
    if (fixed() && !draft.accountIds.length) return toast('לא נבחרו רשויות', true);
    ev.target.disabled = true;
    ev.target.textContent = 'שומר ומריץ ניסיון…';
    try {
      const { scheduleId } = await apex('scheduleSave', { draft });
      toast('התזמון נשמר');
      location.hash = `#/foi/schedule/${scheduleId}`;
    } catch (e) {
      toast(e.message, true);
      ev.target.disabled = false;
      ev.target.textContent = 'שמירה';
    }
  });
}

function readRequestFieldsNoPeriod(root) {
  const val = (sel) => ($(sel, root).closest('[data-need]')?.hidden ? '' : $(sel, root).value.trim());
  return { templateId: $('[data-tpl]', root).value || null, subject: $('[data-subject]', root).value.trim(), detail: val('[data-detail]'), body: val('[data-body]') };
}
