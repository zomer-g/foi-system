// FOI-zomerg front end. No framework: hash routes, one view at a time, sheets for compose / link / edit.
// Two workspaces: "פניות", generic over every case and incoming email, and "חופש מידע" (foi.js), built around the
// request process. Both have a search over cases, authorities (accounts) and contacts.
// Everything shown comes from /api, which reads Salesforce as the signed-in user.

import {
  $, $$, view, h, raw, render, checked, selected, api, apex, session, when, fullWhen, dateOnly, size, status, CATEGORY, RT_LABEL,
  isFoi, deadlineTag, catTag, toast, sanitize, escHtml, mailFrame, skeleton, empty, caseRow, tabBar, chips, bindChips, pagedList,
  openSheet, closeSheet, openLink, toLogin, AFTER_LOGIN,
} from './lib.js';
import * as foi from './foi.js';
import { tasksView, alertsView } from './tasks.js';
import { downloadMarkdown, printView, openOdata } from './export.js';
import { connectView } from './connect.js';
import { petitionView, petitionRunView } from './petition.js';
import { adminAiView } from './admin.js';
import { helpView } from './help.js';
import { registerWorker, bindInstallButtons, watchNetwork } from './pwa.js';
import { shareView } from './share.js';
import { parseBank } from './bank.js';
import { approveView } from './approve.js';
import { openTab, draw as drawTabs } from './opentabs.js';

// ---------- shell ----------

async function loadMe() {
  try {
    session.me = await api('/api/me');
    // two users here share the name Gai Zomer / גיא זומר, so the address says which one this is
    $('[data-me]').textContent = `${session.me.name} · ${session.me.username}${session.me.dev ? ' (פיתוח)' : ''}`;
    $('[data-admin]').hidden = !session.me.admin;
    return true;
  } catch (e) {
    session.me = null;
    return e.login ? false : 'down'; // false = signed out; 'down' = no network or no answer
  }
}

const signOut = (switchUser) => {
  const f = document.createElement('form');
  f.method = 'POST';
  f.action = switchUser ? '/logout?switch=1' : '/logout';
  document.body.append(f);
  f.submit();
};
$('[data-logout]').addEventListener('click', () => signOut(false));
$('[data-switch]').addEventListener('click', () => signOut(true));

let section = 'general';
function setNav(name) {
  if (name) section = name;
  $$('[data-nav]').forEach((a) => a.classList.toggle('on', a.dataset.nav === section && name !== 'login'));
  const hideChrome = name === 'login';
  $('.bottom').hidden = hideChrome;
  $('.side').hidden = hideChrome;
  $('.me').hidden = hideChrome;
}

async function refreshBadges() {
  if (!session.me || document.hidden) return;
  try {
    const { unread } = await api('/api/inbox/count');
    $$('[data-unread]').forEach((b) => { b.hidden = !unread; b.textContent = unread > 99 ? '99+' : unread; });
  } catch { /* offline or signed out */ }
  try {
    // each workspace's alerts (tasks due by today + unread mail) on its nav item and its "התראות" tab
    const { counts } = await api('/api/alerts');
    for (const ws of ['foi', 'general']) {
      const n = counts[ws];
      $$(`[data-alerts-${ws}]`).forEach((b) => { b.hidden = !n; b.textContent = n > 99 ? '99+' : n; });
    }
    const total = counts.foi + counts.general;
    if (navigator.setAppBadge) (total ? navigator.setAppBadge(total) : navigator.clearAppBadge()).catch(() => {});
  } catch { /* offline or signed out */ }
  foi.refreshIntake();
}
window.addEventListener('foi:alerts', refreshBadges);
setInterval(refreshBadges, 60_000);
document.addEventListener('visibilitychange', refreshBadges);

function parseHash() {
  const [path, qs] = location.hash.replace(/^#/, '').split('?');
  const parts = (path || '/foi/alerts').split('/').filter(Boolean);
  return { parts, q: new URLSearchParams(qs || '') };
}

const GENERAL = ['alerts', 'inbox', 'cases', 'search'];

async function route() {
  closeSheet();
  const { parts, q } = parseHash();
  const name = parts[0] || 'foi';
  if (name === 'login') { setNav('login'); return loginView(q); }
  // a share that could not be taken (signed out, no worker, refused) explains itself without a session
  if (name === 'share' && !q.get('id')) { setNav(null); return shareView(q); }
  if (!session.me) {
    const me = await loadMe();
    // no network (or no answer) is not signed out: keep the page and offer a retry; watchNetwork re-routes when back
    if (me === 'down') {
      render(view, h`<div class="note warn">${navigator.onLine ? 'אין תשובה מהשרת.' : 'אין חיבור לרשת.'} הנתונים לא נשמרים על המכשיר, ולכן הם יוצגו כשהחיבור יחזור.</div>
        <button type="button" data-retry>לנסות שוב</button>`);
      $('[data-retry]', view).addEventListener('click', route);
      return;
    }
    // signed out: remember where the link pointed (an approval, a case), since the Salesforce sign-in returns to "/"
    if (!me) { toLogin(); return; }
    const back = sessionStorage.getItem(AFTER_LOGIN);
    sessionStorage.removeItem(AFTER_LOGIN);
    if (back && /^#\/[\w/?=&.-]+$/.test(back) && back !== location.hash) { location.hash = back; return; }
  }
  if (name === 'foi' || name === 'petition' || name === 'petition-run') setNav('foi');
  else if (GENERAL.includes(name)) setNav('general');
  else if (name === 'help') setNav('help');
  else setNav(null);
  // from inside a case, "חופש מידע" leads back to the request list, not to the alerts
  $$('a[data-nav=foi]').forEach((a) => { a.href = name === 'case' ? '#/foi/requests' : '#/foi/alerts'; });
  drawTabs();
  view.focus({ preventScroll: true });
  window.scrollTo(0, 0);
  try {
    if (name === 'alerts') await alertsView('general', generalTabs('alerts'));
    else if (name === 'foi' && parts[1] === 'alerts') await alertsView('foi', foi.foiTabs('alerts'));
    else if (name === 'inbox') await inboxView(q);
    else if (name === 'cases') await casesView();
    else if (name === 'search') await searchView('all', q);
    else if (name === 'foi' && parts[1] === 'search') await searchView('foi', q);
    else if (name === 'foi') await foi.route(parts, q);
    else if (name === 'case' && parts[1]) await caseView(parts[1], q);
    else if (name === 'account' && parts[1]) await accountView(parts[1]);
    else if (name === 'contact' && parts[1]) await contactView(parts[1]);
    else if (name === 'tasks') await tasksView(q);
    else if (name === 'print' && parts[1]) await printView(parts[1], parts[2], parts[3]);
    else if (name === 'petition' && parts[1]) await petitionView(parts[1], q);
    else if (name === 'petition-run' && parts[1]) await petitionRunView(parts[1]);
    else if (name === 'connect') await connectView();
    else if (name === 'help') helpView(parts);
    else if (name === 'share') await shareView(q);
    else if (name === 'approve' && parts[1]) await approveView(parts[1]);
    else if (name === 'admin' && parts[1] === 'ai') await adminAiView();
    else location.hash = '#/foi/alerts';
  } catch (e) {
    const tabs = name === 'foi' ? foi.foiTabs(['intake', 'search', 'alerts', 'petition'].includes(parts[1]) ? parts[1] : parts[1] === 'requests' || !parts[1] ? 'requests' : 'new')
      : GENERAL.includes(name) ? generalTabs(name) : '';
    render(view, h`${tabs}<div class="note bad">${e.message}</div>`);
  }
  refreshBadges();
}
window.addEventListener('hashchange', route);

const generalTabs = (active) => tabBar([
  ['alerts', '#/alerts', 'התראות', raw('<b class="badge" data-alerts-general hidden></b>')],
  ['inbox', '#/inbox', 'דואר נכנס', raw('<b class="badge" data-unread hidden></b>')],
  ['cases', '#/cases', 'כל התיקים'],
  ['search', '#/search', 'חיפוש'],
], active);

function loginView(q) {
  const err = q.get('error');
  render(view, h`<div class="login card">
    <img src="/icons/icon-192.png" alt="" width="72" height="72">
    <h1>FOI · סביבת עבודה</h1>
    <p class="muted">כניסה עם חשבון Salesforce הקיים שלכם. ההרשאות שלכם ב-Salesforce חלות גם כאן.</p>
    ${err ? h`<div class="note bad">${err}</div>` : ''}
    <button data-go>כניסה עם Salesforce</button>
  </div>`);
  $('[data-go]', view).addEventListener('click', () => { location.href = '/login?next=/'; });
}

// ---------- inbox ----------

const inboxState = { unread: '1', category: '', scope: 'mine' };
async function inboxView(q) {
  for (const k of ['unread', 'category', 'scope']) if (q.has(k)) inboxState[k] = q.get(k);
  render(view, h`${generalTabs('inbox')}
    ${chips(inboxState, 'unread', [['1', 'לא נקראו'], ['', 'הכל']])}
    ${chips(inboxState, 'category', [['', 'כל הסוגים'], ['FOI', 'בקשות מידע'], ['Inquiry', 'פניות'], ['none', 'לא מסווג'], ['Spam', 'ספאם'], ['Confidentiality_Notice', 'עדכונים']])}
    ${inboxState.category === 'Confidentiality_Notice' ? h`${chips(inboxState, 'scope', [['mine', 'שלי'], ['all', 'כל התיבות']])}
      <p class="muted">עדכונים מבתי המשפט על שינוי רמת החיסיון של תיקים. נשמרים ב-Salesforce בשקט: בלי התראות, ולא בדואר הנכנס.</p>` : ''}
    <div data-list>${skeleton()}</div>`);
  // the "all mailboxes" choice belongs to the updates view only: leaving it returns the inbox to my own mail
  bindChips(view, inboxState, () => {
    if (inboxState.category !== 'Confidentiality_Notice') inboxState.scope = 'mine';
    inboxView(new URLSearchParams());
  });
  await loadInbox($('[data-list]', view), null);
}

async function loadInbox(box, before) {
  const p = new URLSearchParams({ unread: inboxState.unread, category: inboxState.category, scope: inboxState.scope });
  if (before) p.set('before', before);
  const { items, more } = await api(`/api/inbox?${p}`);
  const rows = items.map((e) => {
    const c = e.Parent || {};
    return h`<a class="row ${e.Status === '0' ? 'unread' : ''}" href="#/case/${e.ParentId}?email=${e.Id}">
      <div class="l1"><span class="who">${e.FromName || e.FromAddress}</span><time datetime="${e.MessageDate}">${when(e.MessageDate)}</time></div>
      <div class="l2">${e.Subject || '(ללא נושא)'}</div>
      <div class="l3"><span class="ltr">#${c.CaseNumber}</span>${c.Account?.Name ? h`<span>${c.Account.Name}</span>` : ''}${c.ParentId ? h`<span class="tag ok">מענה ל-${c.Parent?.CaseNumber || ''}</span>` : ''}${catTag(c)}${e.HasAttachment ? h`<span title="קבצים מצורפים">📎</span>` : ''}</div>
    </a>`;
  });
  const html = h`${rows}`;
  if (!before) render(box, rows.length ? h`<div class="list" data-rows>${html}</div>` : empty('אין מיילים כאן'));
  else $('[data-rows]', box).insertAdjacentHTML('beforeend', html.s);
  $('[data-more]', box)?.remove();
  if (more) {
    box.insertAdjacentHTML('beforeend', '<button class="ghost more" data-more>עוד</button>');
    $('[data-more]', box).addEventListener('click', () => loadInbox(box, items.at(-1).MessageDate));
  }
}

// ---------- every case, of every record type ----------

const casesState = { type: '', status: 'open', scope: 'mine', q: '' };
async function casesView() {
  render(view, h`${generalTabs('cases')}
    <form class="search" data-search><input type="search" name="q" placeholder="נושא, רשות, מספר תיק" value="${casesState.q}" enterkeyhint="search"><button>סינון</button></form>
    ${chips(casesState, 'type', [['', 'כל הסוגים'], ['generalRT', 'פניות כלליות'], ['requestRT', 'בקשות מידע'], ['HTL_Request', 'בקשות הצלחה'], ['TollatRT', 'תולעת המשפט'], ['AppealRT', 'עתירות'], ['none', 'ללא סוג']])}
    <div class="chips">${[['open', 'פתוחים'], ['closed', 'סגורים'], ['all', 'הכל']].map(([v, l]) => h`<button class="chip ${casesState.status === v ? 'on' : ''}" data-ck="status" data-cv="${v}">${l}</button>`)}
      ${[['mine', 'שלי'], ['all', 'כל מה שמותר לי']].map(([v, l]) => h`<button class="chip ${casesState.scope === v ? 'on' : ''}" data-ck="scope" data-cv="${v}">${l}</button>`)}</div>
    <div data-list>${skeleton()}</div>`);
  $('[data-search]', view).addEventListener('submit', (ev) => { ev.preventDefault(); casesState.q = ev.target.q.value; casesView(); });
  bindChips(view, casesState, casesView);
  const row = (c) => h`<a class="row" href="#/case/${c.Id}">
    <div class="l1"><span class="who">${c.Subject || '(ללא נושא)'}</span><time>${when(c.CreatedDate)}</time></div>
    <div class="l3"><span class="ltr">#${c.CaseNumber}</span>${casesState.type ? '' : h`<span class="tag grey">${RT_LABEL[c.RecordType?.DeveloperName] || 'ללא סוג'}</span>`}${c.Account?.Name ? h`<span>${c.Account.Name}</span>` : ''}<span class="tag grey">${status(c.Status)}</span>${catTag(c)}</div></a>`;
  await pagedList($('[data-list]', view), (offset) => api(`/api/cases?${new URLSearchParams({ kind: 'all', ...casesState, offset })}`), row, 'לא נמצאו תיקים');
}

// ---------- search: cases, authorities, contacts ----------

const searchState = { q: '' };
async function searchView(scope, q) {
  if (q.has('q')) searchState.q = q.get('q');
  const foiScope = scope === 'foi';
  render(view, h`${foiScope ? foi.foiTabs('search') : generalTabs('search')}
    <form class="search" data-search><input type="search" name="q" value="${searchState.q}" enterkeyhint="search" autofocus
      placeholder="${foiScope ? 'בקשות, רשויות, ממונים: שם, נושא, מייל, מספר תיק' : 'תיקים, ארגונים ואנשי קשר: שם, נושא, מייל, טלפון, מספר תיק'}"><button>חיפוש</button></form>
    <p class="small muted">${foiScope ? 'בבקשות מידע בלבד, ברשויות ובאנשי הקשר שלהן.' : 'בכל התיקים, הארגונים ואנשי הקשר שמותר לכם לראות.'}</p>
    <div data-res></div>`);
  $('[data-search]', view).addEventListener('submit', (ev) => {
    ev.preventDefault();
    location.hash = `${foiScope ? '#/foi/search' : '#/search'}?q=${encodeURIComponent(ev.target.q.value.trim())}`;
  });
  if (searchState.q.trim().length < 2) return;
  const box = $('[data-res]', view);
  render(box, skeleton(4));
  const r = await api(`/api/search?${new URLSearchParams({ q: searchState.q, scope })}`);
  const total = r.cases.length + r.accounts.length + r.contacts.length;
  render(box, total ? h`
    ${r.accounts.length ? h`<h2>${foiScope ? 'רשויות' : 'ארגונים ורשויות'} (${r.accounts.length})</h2><div class="list">${r.accounts.map(accountRow)}</div>` : ''}
    ${r.contacts.length ? h`<h2>אנשי קשר (${r.contacts.length})</h2><div class="list">${r.contacts.map(contactRow)}</div>` : ''}
    ${r.cases.length ? h`<h2>${foiScope ? 'בקשות' : 'תיקים'} (${r.cases.length}${r.cases.length >= 30 ? '+' : ''})</h2><div class="list">${r.cases.map(caseRow)}</div>` : ''}` : empty('לא נמצאו תוצאות'));
}

const accountRow = (a) => h`<a class="row" href="#/account/${a.Id}">
  <div class="l1"><span class="who">${a.Name}</span></div>
  <div class="l3">${a.Type ? h`<span class="tag grey">${a.Type}</span>` : ''}${a.Parent?.Name ? h`<span>תחת ${a.Parent.Name}</span>` : ''}</div></a>`;
const contactRow = (c) => h`<a class="row" href="#/contact/${c.Id}">
  <div class="l1"><span class="who">${c.Name}</span></div>
  <div class="l3">${c.Title ? h`<span>${c.Title}</span>` : ''}${c.Account?.Name ? h`<span>${c.Account.Name}</span>` : ''}${c.Email ? h`<span class="ltr">${c.Email}</span>` : ''}</div></a>`;

// ---------- authority (account) and contact ----------

const copyBtn = (text, label = 'העתקה') => (text ? h`<button type="button" class="ghost small-btn" data-copy="${text}">${label}</button>` : '');

async function accountView(id) {
  render(view, h`<div class="card"><div class="skel"></div></div>${skeleton(3)}`);
  const d = await api(`/api/account/${id}`);
  const a = d.account;
  const bank = a.FOI_Bank_Details__c || a.Parent?.FOI_Bank_Details__c;
  const address = [a.BillingStreet, a.BillingCity, a.BillingPostalCode].filter(Boolean).join(', ');
  const commissioners = d.contacts.filter((c) => c.commissioner);
  render(view, h`
    <div class="card case-head">
      <div class="small muted">${a.Type || 'ארגון'}${a.Parent?.Name ? h` · תחת <a href="#/account/${a.ParentId}">${a.Parent.Name}</a>` : ''}</div>
      <h1>${a.Name}</h1>
      <div class="actions">
        <a class="button" href="#/foi/new/single?account=${a.Id}">בקשת מידע חדשה לרשות</a>
        <a class="button ghost" href="${d.url}" target="_blank" rel="noopener">פתיחה ב-Salesforce</a>
      </div>
    </div>
    <div class="case-grid">
      <section>
        <h2>ממונים על חופש המידע (${commissioners.length})</h2>
        ${commissioners.length ? h`<div class="list">${commissioners.map(personRow)}</div>` : empty('לא רשום ממונה')}
        ${d.formerCommissioners?.length ? h`<h2>ממונים קודמים (${d.formerCommissioners.length})</h2>
          <div class="list">${d.formerCommissioners.map(personRow)}</div>` : ''}
        <h2>בקשות מידע (${d.requests.length})</h2>
        ${d.requests.length ? h`<div class="list">${d.requests.map(caseRow)}</div>` : empty('אין בקשות')}
        ${d.other.length ? h`<h2>תיקים אחרים (${d.other.length})</h2><div class="list">${d.other.map(caseRow)}</div>` : ''}
      </section>
      <aside>
        <h2>פרטים</h2>
        <div class="card"><dl class="kv">
          ${a.Phone ? h`<dt>טלפון</dt><dd class="ltr"><a href="tel:${a.Phone}">${a.Phone}</a></dd>` : ''}
          ${a.Website ? h`<dt>אתר</dt><dd class="ltr"><a href="${/^https?:/i.test(a.Website) ? a.Website : `https://${a.Website}`}" target="_blank" rel="noopener">${a.Website}</a></dd>` : ''}
          ${address ? h`<dt>כתובת</dt><dd>${address}</dd>` : ''}
          ${a.Owner?.Name ? h`<dt>בעלים</dt><dd>${a.Owner.Name}</dd>` : ''}
        </dl>${a.Description ? h`<p class="small" style="white-space:pre-wrap">${a.Description}</p>` : ''}</div>
        <h2>תשלום אגרה</h2>
        <div class="card">${bank ? h`<pre class="plain">${bank}</pre>${a.FOI_Bank_Details__c ? '' : h`<div class="small muted">מהרשות שמעליה</div>`}<div class="actions">${copyBtn(bank, 'העתקת פרטי הבנק')}</div>` : h`<div class="muted">אין פרטי חשבון</div>`}</div>
        <h2>אנשי קשר (${d.contacts.length})</h2>
        ${d.contacts.length ? h`<div class="list">${d.contacts.map(personRow)}</div>` : empty('אין')}
        ${d.children.length ? h`<h2>רשויות משנה (${d.children.length})</h2><div class="list">${d.children.map((c) => h`<a class="row" href="#/account/${c.Id}"><div class="l1"><span class="who">${c.Name}</span></div>${c.Type ? h`<div class="l3"><span>${c.Type}</span></div>` : ''}</a>`)}</div>` : ''}
      </aside>
    </div>`);
}

const personRow = (c) => h`<div class="row split"><a class="grow" href="#/contact/${c.Id}">
    <div class="l1"><span class="who">${c.Name}</span>${c.commissioner ? h`<span class="tag ok">ממונה</span>`
      : c.former ? h`<span class="tag">ממונה קודם${c.HTL_Commissioner_Until__c ? ` עד ${c.HTL_Commissioner_Until__c.split('-').reverse().join('.')}` : ''}</span>`
      : c.HTL_Contact_Role__c ? h`<span class="tag">${c.HTL_Contact_Role__c}</span>` : ''}</div>
    ${c.former && c.replacedBy ? h`<div class="l3"><span>הוחלף על ידי ${c.replacedBy}</span></div>` : ''}
    <div class="l3">${c.Title ? h`<span>${c.Title}</span>` : ''}${c.Email ? h`<span class="ltr">${c.Email}</span>` : ''}${c.Phone ? h`<span class="ltr">${c.Phone}</span>` : ''}</div></a>
  ${copyBtn(c.Email, 'מייל')}</div>`;

async function contactView(id) {
  render(view, h`<div class="card"><div class="skel"></div></div>${skeleton(3)}`);
  const d = await api(`/api/contact/${id}`);
  const c = d.contact;
  render(view, h`
    <div class="card case-head">
      <div class="small muted">${c.Title || 'איש קשר'}${c.Account?.Name ? h` · <a href="#/account/${c.AccountId}">${c.Account.Name}</a>` : ''}</div>
      <h1>${c.Name}</h1>
      <dl class="kv">
        ${c.Email ? h`<dt>מייל</dt><dd><a class="ltr" href="mailto:${c.Email}">${c.Email}</a> ${copyBtn(c.Email)}</dd>` : ''}
        ${c.Phone ? h`<dt>טלפון</dt><dd class="ltr"><a href="tel:${c.Phone}">${c.Phone}</a></dd>` : ''}
        ${c.MobilePhone ? h`<dt>נייד</dt><dd class="ltr"><a href="tel:${c.MobilePhone}">${c.MobilePhone}</a></dd>` : ''}
        ${c.Department ? h`<dt>מחלקה</dt><dd>${c.Department}</dd>` : ''}
        ${c.MailingCity ? h`<dt>עיר</dt><dd>${c.MailingCity}</dd>` : ''}
      </dl>
      ${c.Description ? h`<p class="small" style="white-space:pre-wrap">${c.Description}</p>` : ''}
      <div class="actions">${c.AccountId ? h`<a class="button" href="#/foi/new/single?account=${c.AccountId}">בקשת מידע חדשה לרשות</a>` : ''}
        <a class="button ghost" href="${d.url}" target="_blank" rel="noopener">פתיחה ב-Salesforce</a></div>
    </div>
    <h2>תיקים (${d.cases.length})</h2>${d.cases.length ? h`<div class="list">${d.cases.map(caseRow)}</div>` : empty('אין תיקים')}`);
}

// ---------- case ----------

let current = null; // the loaded case detail

// The stages of a request, from its dates and the replies linked to it, in time order.
// a Case's own date is when Salesforce opened it; replies forwarded in later (old correspondence) were opened
// long after the mail itself, so a reply's date is its first message's date when the family's mail is known
const firstMail = (emails) => {
  const m = {};
  for (const e of emails || []) if (e.ParentId && e.MessageDate && (!m[e.ParentId] || e.MessageDate < m[e.ParentId])) m[e.ParentId] = e.MessageDate;
  return m;
};
const caseDate = (x, mail) => mail[x.Id] || x.CreatedDate;

// the Israel calendar day and clock time of a mail's timestamp
const ilDay = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
const ilTime = (iso) => new Date(iso).toLocaleTimeString('he-IL', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit' });
// what a mail on the request itself was, from its subject (the follow-up templates name themselves)
function mailStep(e, first) {
  const sub = e.Subject || '';
  if (e.Incoming) return e.receipt ? 'התקבל אישור קבלה' : e.authority ? 'התקבל מייל מהרשות' : 'מייל התקבל';
  if (/אישור קבל/.test(sub)) return 'נשלחה בקשה לאישור קבלה';
  if (/התראה לפני עתירה/.test(sub)) return 'נשלחה התראה לפני עתירה';
  if (/תזכורת/.test(sub)) return 'נשלחה תזכורת';
  return first ? 'הבקשה נשלחה' : 'נשלח מייל';
}

function stages(c, family, rootId, mail = {}, emails = []) {
  const s = [];
  const add = (date, label, extra = {}) => { if (date) s.push({ date, label, ...extra }); };
  add(c.HTL_Scheduled_Send__c && c.Status === 'מתוזמנת' ? c.HTL_Scheduled_Send__c.slice(0, 10) : null, 'מתוזמנת לשליחה', { note: fullWhen(c.HTL_Scheduled_Send__c) });
  // every mail on the request itself (the request, a receipt request, a reminder...) is a dated line that opens it;
  // the first one we sent stands for "the request was filed" when it went out that day
  // the authority's own mails are lines too, wherever they landed: a reply often threads onto our BCC copy's case
  // (typed "בקשה"), which no step stands for; replies typed as a step (extension, decision...) keep their own line
  const typeOf = Object.fromEntries(family.map((x) => [x.Id, x.HTL_Email_Type__c]));
  const stepType = (t) => t && !['בקשה', 'מייל מערכת', 'אחר'].includes(t);
  const own = emails.filter((e) => e.MessageDate && (e.ParentId === rootId || (e.authority && !stepType(typeOf[e.ParentId]))))
    .sort((a, b) => a.MessageDate.localeCompare(b.MessageDate));
  const shownOn = new Set(own.map((e) => e.ParentId));
  const firstOut = own.find((e) => !e.Incoming);
  const filedByMail = !!firstOut && ilDay(firstOut.MessageDate) === c.Request_d__c;
  const receiptMail = own.find((e) => e.receipt);
  for (const e of own) {
    const who = e.Incoming ? e.FromName || e.FromAddress : e.ToAddress;
    const recorded = e === receiptMail ? (c.Receipt_d__c ? 'נרשם בבקשה' : 'לא נרשם בבקשה') : '';
    add(ilDay(e.MessageDate), mailStep(e, e === firstOut), { sort: e.MessageDate, mail: e, kind: e.Incoming ? 'reply' : 'sent',
      note: [ilTime(e.MessageDate), who, e === firstOut && filedByMail ? 'סעיף 7: 30 יום' : '', recorded].filter(Boolean).join(' · ') });
  }
  if (!filedByMail) add(c.Request_d__c, 'הבקשה הוגשה', { note: 'סעיף 7: 30 יום' });
  if (!receiptMail) add(c.Receipt_d__c, 'אישור קבלה');
  add(c.EB_d__c, 'הארכה לפי 7(ב)', { note: '+30 יום' });
  add(c.EC_d__c, 'הארכה לפי 7(ג)', { note: '+60 יום' });
  add(c.ETA_d__c, 'הודעה לצד שלישי, 13(א)', { note: 'המועד עוצר' });
  add(c.ETC_d__c, 'דחיית ההתנגדות, 13(ב)', { note: '45 יום לעתירה' });
  add(c.HTL_3P_Accepted_d__c, 'ההתנגדות התקבלה');
  add(c.Approve_d__c, 'החלטה');
  add(c.ClosedDate ? c.ClosedDate.slice(0, 10) : null, 'הבקשה נסגרה', { note: c.close_reason__c });
  // replies that move the request (receipt, extension, decision...) each get a line; copies and "other" mail are counted
  let other = 0;
  let last = '';
  for (const x of family) {
    if (x.Id === rootId) continue;
    const type = x.HTL_Email_Type__c;
    const at = caseDate(x, mail);
    // our own copies of mail we sent (BCC comes back typed "בקשה") and system notices are no step: the mail itself is
    // already a line above; only unknown mail is counted
    if (type === 'בקשה' || type === 'מייל מערכת') continue;
    if (!type || type === 'אחר') { if (!shownOn.has(x.Id)) { other += 1; if (at > last) last = at; } continue; }
    add(at.slice(0, 10), type, { reply: x, kind: 'reply' });
  }
  if (other) add(last.slice(0, 10), `${other} מיילים נוספים בתיקי המשנה`, { note: 'ברשימת "בקשה ומענים"', kind: 'reply' });
  // the legal deadline sits in date order too: a deadline that passed before the replies came shows before them
  if (c.HTL_Legal_Deadline__c && !c.IsClosed) s.push({ date: c.HTL_Legal_Deadline__c, label: 'המועד לפי החוק', kind: 'deadline' });
  s.sort((x, y) => (x.sort || x.date).localeCompare(y.sort || y.date));
  return s;
}

const stagesHtml = (c, list) => h`<ol class="timeline">${list.map((x) => h`<li class="${x.kind || ''}">
  <time>${dateOnly(x.date)}</time><div><b>${x.label}</b>${x.kind === 'deadline' ? h` ${deadlineTag(c)}` : ''}${x.note ? h` <span class="small muted">${x.note}</span>` : ''}
  ${x.reply ? h` <a class="small" href="#/case/${x.reply.Id}"><span class="ltr">#${x.reply.CaseNumber}</span></a>` : ''}
  ${x.mail ? h` <a class="small" href="#" data-goto-mail="${x.mail.Id}">הצגת המייל</a>` : ''}</div></li>`)}</ol>`;

// the authority's fee account, with each number on its own copy button (as read from the text, so a misread shows)
function bankBox(text, fromParent) {
  if (!text) return '';
  const b = parseBank(text);
  return h`<div class="bank"><div class="small">${text}</div>${fromParent ? h`<div class="small muted">מהרשות שמעליה</div>` : ''}
    <div class="bank-copy">${b?.bank ? copyBtn(b.bank, `בנק ${b.bank}`) : ''}${b?.branch ? copyBtn(b.branch, `סניף ${b.branch}`) : ''}${b?.account ? copyBtn(b.account, `חשבון ${b.account}`) : ''}${copyBtn(text, 'הכול')}</div></div>`;
}

async function caseView(caseId, q) {
  render(view, h`<div class="card"><div class="skel"></div></div>${skeleton(4)}`);
  const d = await api(`/api/case/${caseId}`);
  current = d;
  const c = d.case;
  openTab(c);
  const byId = Object.fromEntries(d.family.map((x) => [x.Id, x]));
  const root = byId[d.rootId] || c;
  const isReply = !!c.ParentId;
  const request = isFoi(c);
  setNav(request ? 'foi' : 'general');
  // a request that was written but never sent: its text and the send button come first, and no legal clock runs yet
  const draft = request && !isReply && c.Status === 'טיוטה';
  const mail = firstMail(d.emails);
  const steps = request && !isReply && !draft ? stages(c, d.family, d.rootId, mail, d.emails) : [];
  const dl = [
    ['סוג', c.RecordType?.Name || RT_LABEL[c.RecordType?.DeveloperName]],
    ['רשות', c.Account?.Name ? h`<a href="#/account/${c.AccountId}">${c.Account.Name}</a>` : ''],
    ['ממונה', c.Contact?.Name ? h`<a href="#/contact/${c.ContactId}">${c.Contact.Name}</a>${c.ContactEmail ? h` <span class="ltr small">${c.ContactEmail}</span>` : ''}` : c.ContactEmail],
    ['מועד לפי החוק', draft ? '' : dateOnly(c.HTL_Legal_Deadline__c)], ['מצב מועד', draft ? '' : c.HTL_Deadline_Status__c],
    ['אסמכתא ברשות', c.Authority_Ref__c], ['סוג מסמך', c.HTL_Email_Type__c], ['תקופה', c.HTL_Period__c],
    ['סיווג', CATEGORY[c.HTL_Mail_Category__c] || c.HTL_Mail_Category__c], ['בעלים', c.Owner?.Name], ['נפתח', fullWhen(c.CreatedDate)],
    ['פונה', c.SuppliedEmail],
    ['חשבון לאגרה', request && !isReply ? bankBox(c.Account?.FOI_Bank_Details__c || c.Account?.Parent?.FOI_Bank_Details__c, !c.Account?.FOI_Bank_Details__c) : ''],
    ['בקשה רוחבית', c.HTL_Bulk_Request__c ? h`<a href="#/foi/bulk/${c.HTL_Bulk_Request__c}">${c.HTL_Bulk_Request__r?.Name || 'פתיחה'}</a>` : ''],
    ['תזמון', c.HTL_Bulk_Schedule__c ? h`<a href="#/foi/schedule/${c.HTL_Bulk_Schedule__c}">${c.HTL_Bulk_Schedule__r?.Name || 'פתיחה'}</a>` : ''],
  ].filter(([, v]) => v);
  // a mail from the authority that confirms receipt, while the request has no receipt date yet
  const receiptHint = request && !draft && !isReply && !c.Receipt_d__c
    ? d.emails.filter((e) => e.receipt).sort((a, b) => a.MessageDate.localeCompare(b.MessageDate))[0] : null;
  const canLink = isReply || c.HTL_Mail_Category__c || (request && c.HTL_Email_Type__c && c.HTL_Email_Type__c !== 'בקשה');

  render(view, h`
    <div class="crumbs">${request ? h`<a class="back" href="#/foi/requests">→ בקשות קיימות</a>` : h`<a class="back" href="#/cases">→ כל התיקים</a>`}</div>
    <div class="card case-head">
      <div class="small muted"><span class="ltr">#${c.CaseNumber}</span>${isReply ? h` · מענה לבקשה <a href="#/case/${d.rootId}" class="ltr">#${root.CaseNumber}</a>` : ''}</div>
      <h1>${c.Subject || '(ללא נושא)'}</h1>
      <div class="meta"><span class="tag grey">${status(c.Status)}</span>${draft ? '' : deadlineTag(c)}${catTag(c)}${c.odata_link__c ? h`<a class="tag ok" href="${c.odata_link__c}" target="_blank" rel="noopener">מידע לעם</a>` : ''}</div>
      <div class="actions">
        ${draft ? h`<button data-act="send-draft">שליחת הבקשה</button><button class="ghost" data-act="compose">כתיבת מייל</button>` : h`<button data-act="compose">כתיבת מייל</button>`}
        ${canLink ? h`<button class="ghost" data-act="link">שיוך לבקשה</button>` : ''}
        <button class="ghost" data-act="edit">עריכה</button>
        <a class="button ghost" href="${d.url}" target="_blank" rel="noopener">פתיחה ב-Salesforce</a>
      </div>
      <div class="actions export">
        <a class="button ghost" href="#/print/${d.rootId}/request">PDF של הבקשה</a>
        <a class="button ghost" href="#/print/${d.rootId}">PDF של כל ההתכתבות</a>
        <button class="ghost" data-act="md">Markdown</button>
        ${request ? h`<button class="ghost" data-act="odata">מידע לעם</button>` : ''}
        ${request ? h`<a class="button ghost" href="#/petition/${d.rootId}">מחולל עתירה</a>` : ''}
      </div>
    </div>
    ${receiptHint ? h`<div class="note receipt-note">הרשות אישרה את קבלת הבקשה ב-${dateOnly(ilDay(receiptHint.MessageDate))}, אבל תאריך אישור הקבלה עוד לא רשום בבקשה.
      <button type="button" data-act="record-receipt">רישום אישור הקבלה</button></div>` : ''}
    ${draft ? h`<div class="card draft-card">
      <div class="draft-head"><span class="tag warn">טיוטה</span><b>הבקשה עוד לא נשלחה לרשות</b></div>
      <dl class="kv">
        <dt>אל</dt><dd>${c.ContactEmail ? h`<span class="ltr">${c.ContactEmail}</span>${c.Contact?.Name ? ` · ${c.Contact.Name}` : ''}` : h`<span class="bad-text">אין כתובת. יש לקבוע ממונה לבקשה</span>`}${c.Account?.Name ? ` · ${c.Account.Name}` : ''}</dd>
        <dt>נושא</dt><dd>${c.Subject || ''}</dd>
        <dt>קבצים</dt><dd>${d.files.length ? d.files.map((f) => h`<div>📎 ${f.title}${f.extension ? `.${f.extension}` : ''}</div>`) : h`<span class="muted">אין</span>`}
          <div class="file-btns">${fileButtons()}<button type="button" class="ghost" data-act="paste-pay">הדבקת אישור תשלום</button></div>
          <div class="small muted">צילום מסך של אישור התשלום: "הדבקת אישור תשלום", או Ctrl+V בעמוד הזה.</div></dd>
      </dl>
      ${c.Description ? h`<pre class="plain draft-text">${c.Description}</pre>` : h`<div class="note">אין עדיין נוסח לבקשה. אפשר לכתוב אותו ב"עריכת הנוסח".</div>`}
      <div class="actions">
        <button data-act="send-draft" ${c.Description && c.ContactEmail ? '' : raw('disabled')}>שליחת הבקשה</button>
        <button class="ghost" data-act="edit-draft">עריכת הנוסח</button>
      </div>
      <div class="small muted">"שליחת הבקשה" פותחת את המייל עם הנוסח הזה כמו שהוא והקבצים מסומנים. אפשר לבדוק ולתקן שם, ויש שלב אישור לפני שהמייל יוצא. אחרי השליחה הבקשה עוברת ל"הוגש" ותאריך הבקשה נרשם.</div>
    </div>` : ''}
    <div class="case-grid">
      <section>
        ${steps.length ? h`<h2>כרונולוגיה ומועדים</h2><div class="card">${stagesHtml(c, steps)}</div>` : ''}
        <h2>מיילים (${d.emails.length})</h2>
        <div class="list" data-mails>${d.emails.length ? d.emails.map((e) => mailItem(e, byId)) : h`<div class="empty">אין מיילים</div>`}</div>
      </section>
      <aside>
        <h2>פרטים</h2>
        <div class="card"><dl class="kv">${dl.map(([k, v]) => h`<dt>${k}</dt><dd>${v}</dd>`)}</dl>
          ${c.Description && !draft ? h`<details><summary class="muted">${request ? 'נוסח הבקשה' : 'תיאור'}</summary><pre class="plain">${c.Description}</pre></details>` : ''}
          <details data-allfields><summary class="muted">כל השדות</summary><div data-fields class="small muted">טוען…</div></details></div>
        ${d.family.length > 1 ? h`<h2>${request ? 'בקשה ומענים' : 'תיקים קשורים'} (${d.family.length})</h2><div class="list">${d.family.map((x) => h`<a class="row" href="#/case/${x.Id}">
          <div class="l1"><span class="who">${x.Id === d.rootId ? 'הבקשה' : x.HTL_Email_Type__c || 'מענה'}</span><time>${when(caseDate(x, mail))}</time></div>
          <div class="l3"><span class="ltr">#${x.CaseNumber}</span><span>${x.Subject || ''}</span>${x.Id === c.Id ? h`<span class="tag">כאן</span>` : ''}</div></a>`)}</div>` : ''}
        <h2>קבצים (${d.files.length})</h2>
        <div class="card">${d.files.length ? h`<ul class="files">${d.files.map((f) => h`<li><span>📄</span><a href="/api/file/cv/${f.versionId}" target="_blank" rel="noopener">${f.title}${f.extension ? `.${f.extension}` : ''}</a><span class="muted small">${size(f.size)}</span></li>`)}</ul>` : h`<div class="muted">אין קבצים</div>`}</div>
      </aside>
    </div>`);

  $('[data-act=compose]', view).addEventListener('click', () => openCompose(d, null));
  $$('[data-act=send-draft]', view).forEach((b) => b.addEventListener('click', () => openCompose(d, { draft: true })));
  $('[data-act=edit-draft]', view)?.addEventListener('click', () => openDraftEdit(d));
  // files added to a draft go on the request; "שליחת הבקשה" attaches every file on it
  if (draft) {
    const card = $('.draft-card', view);
    const reload = () => caseView(c.Id, new URLSearchParams());
    bindFileButtons(card, d.rootId, reload);
    bindPastePayment(card, d.rootId, reload);
  }
  $('[data-act=link]', view)?.addEventListener('click', () => openLink(c.Id, () => caseView(c.Id, new URLSearchParams())));
  $('[data-act=edit]', view).addEventListener('click', () => openEdit(d));
  $('[data-act=record-receipt]', view)?.addEventListener('click', async (ev) => {
    ev.target.disabled = true;
    try {
      await api(`/api/case/${d.rootId}`, { method: 'POST', body: { Receipt_d__c: ilDay(receiptHint.MessageDate) } });
      toast('אישור הקבלה נרשם בבקשה');
      caseView(c.Id, new URLSearchParams());
    } catch (e) {
      toast(e.message, true);
      ev.target.disabled = false;
    }
  });
  $('[data-act=md]', view).addEventListener('click', () => downloadMarkdown(c.Id));
  $('[data-act=odata]', view)?.addEventListener('click', () => openOdata(c.Id, () => caseView(c.Id, new URLSearchParams())));
  $$('.mail > button.head', view).forEach((b) => b.addEventListener('click', () => toggleMail(b.closest('.mail'))));
  if (request) emailTypes(d.rootId, () => caseView(c.Id, new URLSearchParams()));
  $$('[data-goto-mail]', view).forEach((a) => a.addEventListener('click', (ev) => {
    ev.preventDefault();
    const m = view.querySelector(`.mail[data-id="${CSS.escape(a.dataset.gotoMail)}"]`);
    if (!m) return;
    if ($('button.head', m).getAttribute('aria-expanded') !== 'true') toggleMail(m);
    m.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }));
  $('[data-allfields]', view).addEventListener('toggle', async (ev) => {
    const box = $('[data-fields]', ev.target);
    if (!ev.target.open || box.dataset.loaded) return;
    try {
      const { fields } = await api(`/api/case/${c.Id}/fields`);
      box.dataset.loaded = '1';
      render(box, h`<dl class="kv">${fields.map((f) => h`<dt title="${f.name}">${f.label}</dt><dd>${fieldValue(f)}</dd>`)}</dl>`);
    } catch (e) {
      render(box, h`<span class="bad-text">${e.message}</span>`);
    }
  });

  // from a task: the composer with the follow-up template already picked
  if (PRESETS[q.get('compose')]) openCompose(d, { preset: q.get('compose') });
  if (q.get('link') === '1' && canLink) openLink(c.Id, () => caseView(c.Id, new URLSearchParams()));
  const focus = q.get('email');
  const target = focus ? view.querySelector(`.mail[data-id="${CSS.escape(focus)}"]`) : $('.mail', view);
  if (target) {
    await toggleMail(target);
    if (focus) target.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
}

// Under each mail from the authority: its document type, what the system classified it as, and a button for each type.
// Picking one sets that mail's type and updates the request (dates, status) by the router's rules (HtlEmailType).
async function emailTypes(rootId, reload) {
  let out;
  try {
    out = await apex('emailTypes', { caseId: rootId });
  } catch {
    return; // the page works without it
  }
  for (const r of out.emails || []) {
    const el = view.querySelector(`.mail[data-id="${CSS.escape(r.id)}"]`);
    if (!el || $('.mail-type', el)) continue;
    const box = document.createElement('div');
    box.className = 'mail-type';
    const how = r.manual ? `נקבע ידנית · המערכת סיווגה: ${r.auto}`
      : r.recorded && r.recorded !== r.auto ? `נרשם בתיק · המערכת מסווגת עכשיו: ${r.auto}` : 'לפי סיווג המערכת';
    render(box, h`<div class="small">סוג המסמך: <b>${r.type}</b> <span class="muted">· ${how}</span></div>
      <div class="chips">${out.types.map((t) => h`<button type="button" class="chip ${t === r.type ? 'on' : ''}" data-type="${t}">${t}</button>`)}</div>`);
    el.insertBefore(box, $('.body', el));
    $$('[data-type]', box).forEach((b) => b.addEventListener('click', async () => {
      if (b.dataset.type === r.type && r.manual) return;
      $$('[data-type]', box).forEach((x) => { x.disabled = true; });
      try {
        await apex('emailType', { caseId: rootId, emailId: r.id, type: b.dataset.type });
        toast(`המייל סומן "${b.dataset.type}", והבקשה עודכנה`);
        reload();
      } catch (e) {
        toast(e.message, true);
        $$('[data-type]', box).forEach((x) => { x.disabled = false; });
      }
    }));
  }
}

function fieldValue(f) {
  if (f.type === 'date') return dateOnly(f.value);
  if (f.type === 'datetime') return fullWhen(f.value);
  if (f.type === 'boolean') return f.value ? 'כן' : 'לא';
  if (f.type === 'url') return h`<a href="${f.value}" target="_blank" rel="noopener" class="ltr">${f.value}</a>`;
  return String(f.value).length > 300 ? `${String(f.value).slice(0, 300)}…` : f.value;
}

function mailItem(e, byId) {
  const on = byId[e.ParentId];
  return h`<div class="mail" data-id="${e.Id}">
    <button class="head" aria-expanded="false">
      <div class="l1" style="display:flex;gap:8px;align-items:baseline">
        <span class="dir ${e.Incoming ? 'in' : 'out'}">${e.Incoming ? 'נכנס' : 'יוצא'}</span>
        <span class="who" style="flex:1;font-weight:${e.Incoming && e.Status === '0' ? 700 : 600};overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${e.Incoming ? e.FromName || e.FromAddress : `אל ${e.ToAddress || ''}`}</span>
        <time class="small muted">${when(e.MessageDate)}</time>
      </div>
      <div class="l2" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${e.Subject || '(ללא נושא)'}</div>
      ${on && on.Id !== current?.rootId ? h`<div class="small muted">בתיק <span class="ltr">#${on.CaseNumber}</span>${e.HasAttachment ? ' · 📎' : ''}</div>` : e.HasAttachment ? h`<div class="small muted">📎</div>` : ''}
    </button>
    <div class="body" hidden></div>
  </div>`;
}

async function toggleMail(el) {
  const body = $('.body', el);
  const head = $('button.head', el);
  if (!body.hidden) { body.hidden = true; head.setAttribute('aria-expanded', 'false'); return; }
  body.hidden = false;
  head.setAttribute('aria-expanded', 'true');
  if (body.dataset.loaded) return;
  body.innerHTML = '<div class="spinner">טוען…</div>';
  try {
    const e = await api(`/api/email/${el.dataset.id}`);
    body.dataset.loaded = '1';
    render(body, h`<div class="addr">מאת: <span class="ltr">${e.FromName ? `${e.FromName} <${e.FromAddress}>` : e.FromAddress}</span><br>
      אל: <span class="ltr">${e.ToAddress || ''}</span>${e.CcAddress ? h`<br>עותק: <span class="ltr">${e.CcAddress}</span>` : ''}<br>${fullWhen(e.MessageDate)}</div>
      ${e.html ? h`<iframe sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" title="תוכן המייל" referrerpolicy="no-referrer"></iframe>` : h`<pre>${e.text || '(ריק)'}</pre>`}
      ${e.files.length ? h`<ul class="files">${e.files.map((f) => h`<li><span>📎</span><a href="/api/file/${f.kind}/${f.id}" target="_blank" rel="noopener">${f.title}${f.extension && !String(f.title).endsWith(f.extension) ? `.${f.extension}` : ''}</a><span class="muted small">${size(f.size)}</span></li>`)}</ul>` : ''}
      <div class="tools">${e.Incoming ? h`<button data-reply>השבה</button>` : ''}<button class="ghost" data-fwd>העברה</button><a class="button ghost" href="#/print/${e.ParentId}/mail/${e.Id}">PDF</a></div>`);
    if (e.html) mailFrame($('iframe', body), e.html);
    $('[data-reply]', body)?.addEventListener('click', () => openCompose(current, { email: e, mode: 'reply' }));
    $('[data-fwd]', body).addEventListener('click', () => openCompose(current, { email: e, mode: 'forward' }));
    el.querySelector('.who').style.fontWeight = 600;
  } catch (err) {
    render(body, h`<div class="note bad">${err.message}</div>`);
  }
}

// ---------- files ----------

const MAX_UPLOAD = 15 * 1024 * 1024; // the server's limit
const PAYMENT = 'אישור תשלום אגרה';

// "add files" and "add payment confirmation": a label around a file input (the input stays in the page, visually
// hidden, so the picker opens on every phone)
const fileButtons = () => h`<label class="button ghost file-btn"><input type="file" multiple data-up="any"><span>צירוף קבצים</span></label>
  <label class="button ghost file-btn"><input type="file" accept="application/pdf,image/*" data-up="pay"><span>צירוף אישור תשלום</span></label>`;

// uploads each picked file to the case (the payment confirmation under a fixed name, keeping its extension);
// each(result) after every file, or once(), after the batch, when anything was saved
function bindFileButtons(box, caseId, each, once) {
  if (each.length === 0) [each, once] = [null, each];
  $$('[data-up]', box).forEach((input) => input.addEventListener('change', async () => {
    const picked = [...input.files];
    input.value = '';
    const labels = $$('.file-btn', box);
    labels.forEach((l) => l.classList.add('busy'));
    let ok = 0;
    for (const f of picked) {
      if (f.size > MAX_UPLOAD) { toast(`${f.name}: גדול מ-15MB`, true); continue; }
      const ext = (f.name.match(/\.[^.]+$/) || [''])[0];
      const name = input.dataset.up === 'pay' ? `${PAYMENT}${ext}` : f.name;
      try {
        toast(`מעלה ${name}…`);
        const r = await api(`/api/case/${caseId}/upload`, { method: 'POST', body: f, headers: { 'X-Filename': encodeURIComponent(name), 'Content-Type': 'application/octet-stream' } });
        ok++;
        toast(`${name} נשמר בתיק`);
        each?.({ ...r, name });
      } catch (e) {
        toast(`${name}: ${e.message}`, true);
      }
    }
    labels.forEach((l) => l.classList.remove('busy'));
    if (ok) once?.();
  }));
}

// a payment confirmation screenshot from the clipboard: the button reads it (the browser may ask once), and Ctrl+V
// anywhere on this page (not in a field or the mail editor) does the same; the listener ends when the page is left
const IMAGE_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
function bindPastePayment(box, caseId, done) {
  let busy = false;
  const save = async (blob) => {
    if (busy) return;
    if (blob.size > MAX_UPLOAD) { toast('התמונה גדולה מ-15MB', true); return; }
    busy = true;
    const name = `${PAYMENT}.${IMAGE_EXT[blob.type] || 'png'}`;
    try {
      toast(`מעלה ${name}…`);
      await api(`/api/case/${caseId}/upload`, { method: 'POST', body: blob, headers: { 'X-Filename': encodeURIComponent(name), 'Content-Type': 'application/octet-stream' } });
      toast(`${name} נשמר בתיק`);
      done();
    } catch (e) {
      toast(`${name}: ${e.message}`, true);
    } finally {
      busy = false;
    }
  };
  $('[data-act=paste-pay]', box)?.addEventListener('click', async () => {
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((t) => t.startsWith('image/'));
        if (type) return save(await item.getType(type));
      }
      toast('אין תמונה בלוח. צלמו את המסך ונסו שוב', true);
    } catch {
      toast('אין גישה ללוח. אפשר ללחוץ Ctrl+V בעמוד הזה', true);
    }
  });
  const onPaste = (e) => {
    if (!document.contains(box)) { document.removeEventListener('paste', onPaste); return; }
    if (e.target.closest?.('input, textarea, [contenteditable="true"]') || !$('#sheet')?.hidden) return;
    const file = [...(e.clipboardData?.files || [])].find((f) => f.type.startsWith('image/'));
    if (!file) return;
    e.preventDefault();
    save(file);
  };
  document.addEventListener('paste', onPaste);
}

// ---------- compose ----------

const splitAddrs = (s) => String(s || '').split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);

// template labels (the number prefix is cut off by the panel), for openCompose({ preset })
const PRESETS = { receipt: /^בקשה לאישור קבלת/, reminder: /^תזכורת/, prepetition: /^התראה לפני עתירה/ };

async function openCompose(d, ctx) {
  const c = d.case;
  const panel = openSheet(ctx?.mode === 'reply' ? 'השבה' : ctx?.mode === 'forward' ? 'העברה' : ctx?.draft ? 'שליחת הבקשה' : 'מייל חדש', h`
    <div data-sender class="small muted">טוען…</div>
    <div class="field" data-tplbox hidden><label>תבנית</label><div class="tpls" data-tpls></div><div data-missing></div></div>
    <div class="field"><label for="c-to">אל</label><input id="c-to" type="text" dir="ltr" inputmode="email" autocomplete="off" data-to placeholder="כתובות, מופרדות בפסיק"></div>
    <div class="field"><label for="c-cc">עותק</label><input id="c-cc" type="text" dir="ltr" inputmode="email" autocomplete="off" data-cc></div>
    <div class="field"><label for="c-subj">נושא</label><input id="c-subj" type="text" data-subject></div>
    <div class="field"><label>תוכן</label><div class="editor" contenteditable="true" dir="rtl" data-body role="textbox" aria-multiline="true"></div></div>
    <div class="field"><label>קבצים מצורפים</label><div data-files></div>
      <div class="file-btns">${fileButtons()}</div><div class="small muted">קובץ שמועלה נשמר בתיק ומסומן לצירוף.</div></div>
    <label class="check"><input type="checkbox" data-bcc checked> עותק מוסתר לתיבת השולח</label>`,
  h`<button data-send disabled>שליחה…</button><button class="ghost" data-cancel>ביטול</button>`);
  $('[data-cancel]', panel).addEventListener('click', () => history.back());

  const files = new Map(); // contentVersionId → { title, checked, origin }
  const drawFiles = () => {
    const box = $('[data-files]', panel);
    render(box, files.size ? h`${[...files].map(([id, f]) => h`<label class="check"><input type="checkbox" data-file="${id}" ${checked(f.checked)}> <span>${f.title}</span> <span class="small muted">${f.origin}</span></label>`)}` : h`<div class="small muted">אין</div>`);
    $$('[data-file]', box).forEach((i) => i.addEventListener('change', () => { files.get(i.dataset.file).checked = i.checked; }));
  };
  for (const f of d.files) files.set(f.versionId, { title: `${f.title}${f.extension ? `.${f.extension}` : ''}`, checked: false, origin: 'מהתיק' });
  drawFiles();

  const editor = $('[data-body]', panel);
  if (ctx?.email) {
    const e = ctx.email;
    const quoteHead = `ב-${fullWhen(e.MessageDate)}, ${e.FromName || e.FromAddress} כתב/ה:`;
    const quoted = e.html ? sanitize(e.html) : escHtml(e.text || '').replace(/\n/g, '<br>');
    editor.innerHTML = `<p><br></p><p><br></p><div dir="rtl">${escHtml(quoteHead)}</div><blockquote style="margin:0 0 0 .8ex;border-inline-start:2px solid #ccc;padding-inline-start:1ex">${quoted}</blockquote>`;
    const subj = e.Subject || '';
    $('[data-subject]', panel).value = ctx.mode === 'reply' ? (/^(re|תשובה)\s*:/i.test(subj) ? subj : `RE: ${subj}`) : `FW: ${subj}`;
    if (ctx.mode === 'reply') $('[data-to]', panel).value = e.FromAddress || '';
    if (ctx.mode === 'forward') for (const f of e.files.filter((x) => x.kind === 'cv')) files.set(f.id, { title: f.title, checked: true, origin: 'מהמייל' });
    drawFiles();
  } else {
    $('[data-to]', panel).value = c.ContactEmail || '';
  }
  if (ctx?.draft) {
    // the draft's own text as it is, and every file on the request
    $('[data-subject]', panel).value = c.Subject || '';
    editor.innerHTML = String(c.Description || '').split(/\n\s*\n/)
      .map((p) => `<p>${escHtml(p).replace(/\n/g, '<br>')}</p>`).join('');
    for (const f of files.values()) f.checked = true;
    drawFiles();
  }

  // sender + templates
  let sender = null;
  try {
    const r = await apex('panel', { caseId: c.Id });
    sender = r.sender;
    const p = r.panel;
    render($('[data-sender]', panel), sender.canSend
      ? h`נשלח מ-<b class="ltr">${sender.fromAddress}</b> ונרשם בתיק <span class="ltr">#${(current.family.find((x) => x.Id === current.rootId) || c).CaseNumber}</span>.`
      : h`<div class="note bad">רק השולחים המורשים יכולים לשלוח מכאן. אפשר להכין טיוטה ולהעתיק.</div>`);
    if (!ctx?.email) {
      if (p.scheduled) {
        $('[data-tplbox]', panel).hidden = false;
        render($('[data-tpls]', panel), h`<div class="note">הבקשה מתוזמנת לשליחה ${fullWhen(p.scheduledAt)}. אין תבניות עד אז.</div>`);
      } else {
        // the panel's suggestions for this request and stage first, then every template the user can see
        const { templates: all } = await api('/api/templates').catch(() => ({ templates: [] }));
        const shown = new Set(p.templates.map((t) => t.id));
        const rest = all.filter((t) => !shown.has(t.id));
        const folders = [...new Set(rest.map((t) => t.folder))];
        const chip = (t) => h`<button class="chip" data-tpl="${t.id}" title="${t.folder}">${t.label}</button>`;
        $('[data-tplbox]', panel).hidden = false;
        const choices = h`${p.templates.length ? h`<div class="small muted">מוצעות לשלב הזה</div><div class="tpl-group">${p.templates.map(chip)}</div>` : ''}
          ${rest.length ? h`<details ${p.templates.length ? '' : raw('open')}><summary class="small muted">כל התבניות (${all.length})</summary>
            ${folders.map((f) => h`<div class="small muted">${f}</div><div class="tpl-group">${rest.filter((t) => t.folder === f).map(chip)}</div>`)}</details>` : ''}`;
        // a draft already has its text: templates stay folded, and picking one replaces that text
        render($('[data-tpls]', panel), ctx?.draft
          ? h`<details><summary class="small muted">הנוסח מהטיוטה כבר בתוכן. להחליף אותו בתבנית</summary>${choices}</details>`
          : choices);
        $$('[data-tpl]', panel).forEach((b) => b.addEventListener('click', () => useTemplate(b)));
        if (ctx?.preset) {
          const label = (t) => t.label.replace(/^\d+\s*-\s*/, '');
          const t = p.templates.find((x) => PRESETS[ctx.preset].test(label(x))) || rest.find((x) => PRESETS[ctx.preset].test(label(x)));
          if (t) useTemplate($(`[data-tpl="${t.id}"]`, panel));
          else toast('התבנית המתאימה לא נמצאה', true);
        }
      }
    }
    const btn = $('[data-send]', panel);
    btn.textContent = 'שליחה';
    btn.disabled = !sender.canSend;
  } catch (e) {
    render($('[data-sender]', panel), h`<div class="note bad">${e.message}</div>`);
  }

  async function useTemplate(btn) {
    $$('[data-tpl]', panel).forEach((b) => b.classList.toggle('on', b === btn));
    btn.disabled = true;
    try {
      const r = await apex('render', { caseId: c.Id, templateId: btn.dataset.tpl });
      $('[data-subject]', panel).value = r.subject || '';
      editor.innerHTML = sanitize(r.html || '');
      if (r.to.length) $('[data-to]', panel).value = r.to.join(', ');
      for (const [id, f] of files) if (f.origin === 'מהתבנית') files.delete(id);
      for (const f of r.files) files.set(f.contentVersionId, { title: `${f.title}${f.extension ? `.${f.extension}` : ''}`, checked: true, origin: 'מהתבנית' });
      drawFiles();
      render($('[data-missing]', panel), r.missing.length ? h`<div class="note">שדות ריקים בבקשה שהתבנית משתמשת בהם: ${r.missing.join(', ')}. כדאי למלא אותם בעריכה ולבחור שוב בתבנית.</div>` : '');
    } catch (e) {
      toast(e.message, true);
    } finally {
      btn.disabled = false;
    }
  }

  bindFileButtons($('.file-btns', panel), current.rootId, (r) => {
    files.set(r.versionId, { title: r.name, checked: true, origin: 'הועלה עכשיו' });
    drawFiles();
  });

  $('[data-send]', panel).addEventListener('click', () => {
    const to = splitAddrs($('[data-to]', panel).value);
    const cc = splitAddrs($('[data-cc]', panel).value);
    const subject = $('[data-subject]', panel).value.trim();
    const html = `<div dir="rtl" style="direction:rtl;text-align:right;font-family:Arial,sans-serif">${sanitize(editor.innerHTML)}</div>`;
    const attach = [...files].filter(([, f]) => f.checked);
    if (!to.length) return toast('חסר נמען', true);
    if (!subject) return toast('חסר נושא', true);
    if (!editor.textContent.trim()) return toast('המייל ריק', true);
    // a second, explicit step before anything leaves; the draft stays as it is underneath
    const foot = $('.foot', panel);
    foot.hidden = true;
    const confirmBox = document.createElement('div');
    confirmBox.className = 'foot';
    render(confirmBox, h`<div style="flex:1"><div class="small"><b>לשלוח עכשיו?</b> אל: <span class="ltr">${to.join(', ')}</span>${cc.length ? h` · עותק: <span class="ltr">${cc.join(', ')}</span>` : ''} · ${attach.length} קבצים · מ-<span class="ltr">${sender?.fromAddress || ''}</span></div>
      <div style="display:flex;gap:8px;margin-top:8px"><button data-yes style="flex:1">כן, לשלוח</button><button class="ghost" data-no style="flex:1">חזרה לעריכה</button></div></div>`);
    foot.after(confirmBox);
    $('[data-no]', confirmBox).addEventListener('click', () => { confirmBox.remove(); foot.hidden = false; });
    $('[data-yes]', confirmBox).addEventListener('click', async (ev) => {
      ev.target.disabled = true;
      ev.target.textContent = 'שולח…';
      try {
        await apex('send', { caseId: c.Id, to, cc, subject, html, contentVersionIds: attach.map(([id]) => id), bcc: $('[data-bcc]', panel).checked });
        if (ctx?.draft) {
          // the request is out: submitted, dated today (the legal clock runs from here)
          const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
          const done = { Status: 'New' };
          if (!c.Request_d__c) done.Request_d__c = today;
          await api(`/api/case/${c.Id}`, { method: 'POST', body: done }).catch((e) => toast(`נשלח, אבל עדכון הסטטוס נכשל: ${e.message}`, true));
        }
        toast(ctx?.draft ? 'הבקשה נשלחה ונרשמה כ"הוגש"' : 'המייל נשלח ונרשם בתיק');
        history.back();
        setTimeout(() => caseView(c.Id, new URLSearchParams()), 300);
      } catch (e) {
        toast(e.message, true);
        ev.target.disabled = false;
        ev.target.textContent = 'כן, לשלוח';
      }
    });
  });
}

// ---------- edit ----------

// a textarea as tall as its text, so a long request reads without a scrollbar of its own
function grow(t) {
  const fit = () => { t.style.height = 'auto'; t.style.height = `${t.scrollHeight + 4}px`; };
  t.addEventListener('input', fit);
  fit();
  requestAnimationFrame(fit); // again once fonts and the panel's width have settled
  addEventListener('resize', fit, { passive: true });
}

// the draft request's text, in a large box
function openDraftEdit(d) {
  const c = d.case;
  const panel = openSheet('עריכת נוסח הבקשה', h`<div class="field"><label for="f-draft">נוסח הבקשה</label>
    <textarea id="f-draft" class="draft-edit fulltext" dir="rtl" data-text>${c.Description || ''}</textarea></div>`,
  h`<button data-save>שמירה</button><button class="ghost" data-cancel>ביטול</button>`);
  panel.classList.add('wide');
  grow($('[data-text]', panel));
  $('[data-cancel]', panel).addEventListener('click', () => history.back());
  $('[data-save]', panel).addEventListener('click', async (ev) => {
    const v = $('[data-text]', panel).value;
    if (v === (c.Description || '')) return history.back();
    ev.target.disabled = true;
    try {
      await api(`/api/case/${c.Id}`, { method: 'POST', body: { Description: v } });
      toast('נשמר');
      history.back();
      setTimeout(() => caseView(c.Id, new URLSearchParams()), 300);
    } catch (e) {
      toast(e.message, true);
      ev.target.disabled = false;
    }
  });
}

async function openEdit(d) {
  const panel = openSheet('עריכת התיק', h`<div class="spinner">טוען…</div>`, h`<button data-save>שמירה</button><button class="ghost" data-cancel>ביטול</button>`);
  $('[data-cancel]', panel).addEventListener('click', () => history.back());
  let form;
  try {
    form = await api(`/api/case/${d.case.Id}/form`);
  } catch (e) {
    return render($('.content', panel), h`<div class="note bad">${e.message}</div>`);
  }
  const input = (f) => {
    const id = `f-${f.name}`;
    if (f.options) return h`<select id="${id}" data-f="${f.name}"><option value="">—</option>${f.options.map((o) => h`<option value="${o.value}" ${selected(o.value === f.value)}>${o.label}</option>`)}</select>`;
    if (f.type === 'Date') return h`<input id="${id}" type="date" data-f="${f.name}" value="${f.value || ''}">`;
    if (f.type === 'TextArea') return h`<textarea id="${id}" data-f="${f.name}" class="${f.name === 'Description' ? 'fulltext' : ''}" dir="rtl">${f.value || ''}</textarea>`;
    return h`<input id="${id}" type="text" data-f="${f.name}" value="${f.value || ''}" maxlength="${f.length || 255}">`;
  };
  // the request text first, at its full height (the panel scrolls, not the box), in a wider panel on a desktop
  const fields = [...form.fields].sort((a, b) => (b.name === 'Description') - (a.name === 'Description'));
  const label = (f) => (f.name === 'Description' ? (isFoi(d.case) ? 'נוסח הבקשה' : 'תיאור') : f.label);
  panel.classList.add('wide');
  render($('.content', panel), fields.length
    ? h`${fields.map((f) => h`<div class="field"><label for="f-${f.name}">${label(f)}</label>${input(f)}</div>`)}`
    : h`<div class="note">אין שדות שמותר לכם לערוך בתיק הזה.</div>`);
  $$('textarea.fulltext', panel).forEach(grow);
  $('[data-save]', panel).addEventListener('click', async (ev) => {
    const changed = {};
    for (const f of form.fields) {
      const v = $(`[data-f="${f.name}"]`, panel).value;
      if ((f.value ?? '') !== v) changed[f.name] = v;
    }
    if (!Object.keys(changed).length) return history.back();
    ev.target.disabled = true;
    try {
      await api(`/api/case/${d.case.Id}`, { method: 'POST', body: changed });
      toast('נשמר');
      history.back();
      setTimeout(() => caseView(d.case.Id, new URLSearchParams()), 300);
    } catch (e) {
      toast(e.message, true);
      ev.target.disabled = false;
    }
  });
}

// ---------- start ----------

registerWorker();
bindInstallButtons();
watchNetwork(route);
route();
