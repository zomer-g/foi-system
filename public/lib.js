// Shared by the views: html with escaping, the /api client, formatting, tags, toasts, sheets, and a few list rows.

export const $ = (sel, el = document) => el.querySelector(sel);
export const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
export const view = $('#view');
const sheet = $('#sheet');

// ---------- html with escaping ----------

class Raw { constructor(s) { this.s = s; } }
export const raw = (s) => new Raw(s);
export const escHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function h(strings, ...values) {
  let out = strings[0];
  values.forEach((v, i) => {
    out += Array.isArray(v) ? v.map((x) => (x instanceof Raw ? x.s : escHtml(x))).join('') : v instanceof Raw ? v.s : escHtml(v);
    out += strings[i + 1];
  });
  return raw(out);
}
export const render = (el, r) => { el.innerHTML = r instanceof Raw ? r.s : escHtml(r); };
export const checked = (on) => (on ? raw('checked') : '');
export const selected = (on) => (on ? raw('selected') : '');

// ---------- api ----------

// To the sign-in page, remembering where the user was going (an approval link, a case): the Salesforce sign-in
// returns to "/", and app.js goes back there once signed in
export const AFTER_LOGIN = 'foi:after-login';
export function toLogin() {
  if (/^#\/(?!login|share)[\w/-]/.test(location.hash)) sessionStorage.setItem(AFTER_LOGIN, location.hash.slice(0, 300));
  location.hash = '#/login';
}

export async function api(path, { method = 'GET', body, headers = {} } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: { Accept: 'application/json', ...(method !== 'GET' ? { 'X-FOI': '1' } : {}),
        ...(body !== undefined && !(body instanceof Blob) ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body),
    });
  } catch {
    // the network, not the server (fetch rejects only then): no "Failed to fetch" in English
    throw new Error(navigator.onLine ? 'אין תשובה מהשרת. נסו שוב בעוד רגע.' : 'אין חיבור לרשת. הנתונים יוצגו כשהחיבור יחזור.');
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.login) {
    toLogin();
    throw Object.assign(new Error(data.error || 'לא מחובר'), { login: true });
  }
  if (!res.ok) throw new Error(data.error || `שגיאה ${res.status}`);
  return data;
}
export const apex = (action, body = {}) => api('/api/apex', { method: 'POST', body: { action, ...body } });

export const session = { me: null };

// ---------- formatting ----------

export const TZ = 'Asia/Jerusalem';
const dayKey = (d) => d.toLocaleDateString('en-CA', { timeZone: TZ });
export function when(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (dayKey(d) === dayKey(new Date())) return d.toLocaleTimeString('he-IL', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
  const sameYear = d.toLocaleDateString('en-CA', { timeZone: TZ, year: 'numeric' }) === new Date().toLocaleDateString('en-CA', { timeZone: TZ, year: 'numeric' });
  return d.toLocaleDateString('he-IL', { timeZone: TZ, day: 'numeric', month: 'numeric', ...(sameYear ? {} : { year: '2-digit' }) });
}
export const fullWhen = (iso) => (iso ? new Date(iso).toLocaleString('he-IL', { timeZone: TZ, dateStyle: 'medium', timeStyle: 'short' }) : '');
// a Salesforce date ("2026-11-03") is a calendar day: no time zone shift
export const dateOnly = (s) => (s ? s.split('-').reverse().join('.') : '');
export const size = (n) => (n == null ? '' : n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
export const today = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ });

// <input type="datetime-local"> values are read as Israel time, whatever the device's zone
export function localToIso(local) {
  if (!local) return null;
  const guess = new Date(`${local}:00Z`);
  const offset = new Date(guess.toLocaleString('en-US', { timeZone: TZ })) - new Date(guess.toLocaleString('en-US', { timeZone: 'UTC' }));
  return new Date(guess - offset).toISOString();
}
export const isoToLocal = (iso) => (iso ? new Date(iso).toLocaleString('sv-SE', { timeZone: TZ }).replace(' ', 'T').slice(0, 16) : '');

const STATUS = { New: 'הוגש', Pending: 'ארכה', Closed: 'סגור', Open: 'פתוח', Merged: 'מוזג', Working: 'בטיפול', Escalated: 'הוסלם' };
export const status = (s) => STATUS[s] || s || '';
export const CATEGORY = { FOI: 'בקשת מידע', Inquiry: 'פנייה לעמותה', Confidentiality_Notice: 'הודעת חיסיון', Spam: 'ספאם' };
export const REQUEST_RTS = new Set(['requestRT', 'HTL_Request']);
export const RT_LABEL = { requestRT: 'בקשת מידע', HTL_Request: 'בקשת מידע - הצלחה', generalRT: 'פנייה כללית', TollatRT: 'תולעת המשפט', AppealRT: 'עתירה' };
export const isFoi = (c) => REQUEST_RTS.has(c?.RecordType?.DeveloperName);

export function deadlineTag(c) {
  if (!c || !c.HTL_Legal_Deadline__c) return '';
  const days = c.HTL_Days_Left__c;
  const cls = days == null ? 'grey' : days < 0 ? 'bad' : days <= 6 ? 'warn' : 'ok';
  const text = days == null ? dateOnly(c.HTL_Legal_Deadline__c)
    : days < 0 ? `חלף לפני ${-days} ימים` : days === 0 ? 'היום' : `עוד ${days} ימים`;
  return h`<span class="tag ${cls}" title="מועד לפי החוק: ${dateOnly(c.HTL_Legal_Deadline__c)}">${text}</span>`;
}
export const catTag = (c) => (c && c.HTL_Mail_Category__c ? h`<span class="tag ${c.HTL_Mail_Category__c === 'Spam' ? 'grey' : ''}">${CATEGORY[c.HTL_Mail_Category__c] || c.HTL_Mail_Category__c}</span>` : '');

let toastTimer;
export function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast${bad ? ' bad' : ''}`;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, bad ? 7000 : 3500);
}

export async function copy(text, label = 'הועתק') {
  try {
    await navigator.clipboard.writeText(text);
    toast(label);
  } catch {
    toast('ההעתקה נכשלה', true);
  }
}
// buttons with data-copy="text" copy it
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-copy]');
  if (b) { e.preventDefault(); copy(b.dataset.copy); }
});

// ---------- sanitizing template / reply HTML for the editor ----------

const OK_TAGS = new Set(['P', 'BR', 'DIV', 'SPAN', 'B', 'STRONG', 'I', 'EM', 'U', 'UL', 'OL', 'LI', 'A', 'TABLE', 'TBODY', 'THEAD', 'TR', 'TD', 'TH',
  'H1', 'H2', 'H3', 'H4', 'BLOCKQUOTE', 'FONT', 'HR', 'CENTER']);
const OK_ATTRS = new Set(['href', 'style', 'dir', 'align', 'colspan', 'rowspan', 'color', 'size', 'face']);
export function sanitize(html) {
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
  const walk = (el) => {
    for (const child of [...el.children]) {
      if (!OK_TAGS.has(child.tagName)) {
        if (['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META', 'IMG', 'SVG', 'MATH', 'FORM', 'INPUT', 'TEXTAREA', 'BUTTON'].includes(child.tagName)) child.remove();
        else { walk(child); child.replaceWith(...child.childNodes); }
        continue;
      }
      for (const a of [...child.attributes]) {
        const v = a.value.trim().toLowerCase();
        // a style may not lift the mail out of its place (a fixed layer over the page, a fake dialog)
        if (!OK_ATTRS.has(a.name) || (a.name === 'href' && !/^(https?:|mailto:)/.test(v))
          || (a.name === 'style' && /url\(|expression|javascript|position\s*:\s*(fixed|absolute|sticky)|z-index/.test(v))) child.removeAttribute(a.name);
      }
      if (child.tagName === 'A') { child.setAttribute('target', '_blank'); child.setAttribute('rel', 'noopener noreferrer'); }
      walk(child);
    }
  };
  walk(doc.body.firstChild);
  return doc.body.firstChild.innerHTML;
}

// an email (or a sample of one) in a sandboxed frame: no scripts, and web images stay blocked by the CSP
export function mailFrame(frame, html) {
  frame.srcdoc = `<!doctype html><meta charset="utf-8"><base target="_blank"><style>body{font:15px/1.5 Arial,sans-serif;margin:8px;color:#111;background:#fff;overflow-wrap:anywhere}img{max-width:100%}</style>${html}`;
  frame.addEventListener('load', () => {
    try { frame.style.height = `${Math.min(frame.contentDocument.documentElement.scrollHeight + 20, 1600)}px`; } catch { frame.style.height = '480px'; }
  });
  setTimeout(() => { if (frame.offsetHeight < 200) frame.style.height = '480px'; }, 400);
}

// ---------- shared bits of views ----------

export const skeleton = (n = 6) => raw(`<div class="list">${'<div class="skel"></div>'.repeat(n)}</div>`);
export const empty = (text) => h`<div class="list"><div class="empty">${text}</div></div>`;

export const caseRow = (c) => h`<a class="row" href="#/case/${c.Id}">
  <div class="l1"><span class="who">${c.Subject || '(ללא נושא)'}</span><time>${when(c.CreatedDate)}</time></div>
  <div class="l3"><span class="ltr">#${c.CaseNumber}</span>${c.Account?.Name ? h`<span>${c.Account.Name}</span>` : ''}<span class="tag grey">${status(c.Status)}</span>${deadlineTag(c)}${catTag(c)}${receiptTag(c)}</div>
</a>`;

// set by /api/cases for requests (kind=foi): did the authority confirm receipt
const RECEIPT_TAG = {
  yes: ['ok', 'אושרה קבלה'],
  found: ['ok', 'אושרה קבלה (לא נרשם)'],
  reply: ['warn', 'מענה מהרשות, בלי אישור קבלה'],
  no: ['grey', 'אין אישור קבלה'],
};
export const receiptTag = (c) => {
  const t = RECEIPT_TAG[c.receipt];
  return t ? h`<span class="tag ${t[0]}">${t[1]}</span>` : '';
};

// the tabs of a section: [key, href, label, badge?]
export const tabBar = (items, active) => h`<nav class="tabs" aria-label="תפריט המדור">${items.map(([key, href, label, badge]) => h`<a href="${href}" class="${key === active ? 'on' : ''}" ${key === active ? raw('aria-current="page"') : ''}>${label}${badge || ''}</a>`)}</nav>`;

// a row of filter chips bound to a state object (bindChips sets state[key] on a click)
export const chips = (state, key, options) => h`<div class="chips">${options.map(([v, label]) => h`<button class="chip ${state[key] === v ? 'on' : ''}" data-ck="${key}" data-cv="${v}">${label}</button>`)}</div>`;
export function bindChips(root, state, onChange) {
  $$('[data-ck]', root).forEach((b) => b.addEventListener('click', () => { state[b.dataset.ck] = b.dataset.cv; onChange(); }));
}

// paged list: load(offset) → { items, more }; rows rendered by row()
export async function pagedList(box, load, row, emptyText) {
  let offset = 0;
  const next = async () => {
    const { items, more } = await load(offset);
    const html = h`${items.map(row)}`;
    if (!offset) render(box, items.length ? h`<div class="list" data-rows>${html}</div>` : empty(emptyText));
    else $('[data-rows]', box).insertAdjacentHTML('beforeend', html.s);
    $('[data-more]', box)?.remove();
    offset += items.length;
    if (more) {
      box.insertAdjacentHTML('beforeend', '<button class="ghost more" data-more>עוד</button>');
      $('[data-more]', box).addEventListener('click', next);
    }
  };
  await next();
}

// ---------- sheets ----------

export function openSheet(title, content, foot) {
  render(sheet, h`<div class="panel" role="dialog" aria-modal="true" aria-label="${title}">
    <div class="bar"><button class="ghost" data-close aria-label="סגירה">✕</button><h2>${title}</h2></div>
    <div class="content">${content}</div>
    <div class="foot">${foot}</div></div>`);
  sheet.hidden = false;
  document.body.style.overflow = 'hidden';
  $('[data-close]', sheet).addEventListener('click', closeSheet);
  history.pushState({ sheet: true }, '');
  return $('.panel', sheet);
}
export function closeSheet() {
  if (sheet.hidden) return;
  sheet.hidden = true;
  sheet.innerHTML = '';
  document.body.style.overflow = '';
}
window.addEventListener('popstate', () => closeSheet());
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });

// ---------- link an incoming case to its request ----------

export async function openLink(caseId, onDone) {
  const panel = openSheet('שיוך לבקשה', h`<div class="spinner">טוען…</div>`, h`<button data-save disabled>שיוך</button><button class="ghost" data-cancel>ביטול</button>`);
  $('[data-cancel]', panel).addEventListener('click', () => history.back());
  let ctx;
  try {
    ctx = await apex('linkContext', { caseId });
  } catch (e) {
    return render($('.content', panel), h`<div class="note bad">${e.message}</div>`);
  }
  render($('.content', panel), h`
    ${ctx.isLinked ? h`<div class="note">משויך כרגע לבקשה <span class="ltr">#${ctx.currentParentNumber}</span>. שיוך חדש יחליף אותו.</div>` : ''}
    <div class="small muted" style="margin-bottom:8px">${ctx.fromAddress || ''} · ${ctx.subject || ''}</div>
    <div class="field"><label for="l-type">סוג המסמך</label><select id="l-type" data-type>${ctx.types.map((t) => h`<option value="${t.value}" ${selected(t.value === (ctx.detectedType || ctx.suggestedType))}>${t.label}</option>`)}</select></div>
    <div class="field"><label for="l-date">תאריך המסמך</label><input id="l-date" type="date" data-date value="${ctx.messageDate || today()}"></div>
    <form class="search" data-find><input type="search" name="term" placeholder="חיפוש בקשה: נושא, רשות, מספר"><button>חיפוש</button></form>
    <div class="list" data-reqs></div>`);
  const drawReqs = (rows) => {
    render($('[data-reqs]', panel), rows.length ? h`${rows.map((r) => h`<label class="row check" style="align-items:flex-start">
      <input type="radio" name="req" value="${r.id}" ${checked(r.id === ctx.currentParentId)}>
      <span><b>${r.subject || ''}</b><br><span class="small muted"><span class="ltr">#${r.caseNumber}</span> · ${r.account || ''} · ${dateOnly(r.requestDate)} · ${status(r.status)}</span>
      ${r.suggested ? h` <span class="tag ok">מוצע</span>` : ''}</span></label>`)}` : h`<div class="empty">לא נמצאו בקשות</div>`);
    $$('input[name=req]', panel).forEach((i) => i.addEventListener('change', () => { $('[data-save]', panel).disabled = false; }));
  };
  drawReqs(ctx.requests || []);
  $('[data-find]', panel).addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try { drawReqs((await apex('linkFind', { caseId, term: ev.target.term.value })).requests); } catch (e) { toast(e.message, true); }
  });
  $('[data-save]', panel).addEventListener('click', async (ev) => {
    const requestId = $('input[name=req]:checked', panel)?.value;
    if (!requestId) return;
    ev.target.disabled = true;
    try {
      await apex('link', { caseId, requestId, docType: $('[data-type]', panel).value, docDate: $('[data-date]', panel).value });
      toast('שויך לבקשה. המועדים עודכנו.');
      history.back();
      setTimeout(() => onDone?.(requestId), 300);
    } catch (e) {
      toast(e.message, true);
      ev.target.disabled = false;
    }
  });
}
