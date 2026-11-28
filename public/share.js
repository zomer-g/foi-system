// #/share: a file or text shared from the phone (manifest share_target → sw.js), attached to a request the user picks.
// The service worker holds what was shared in its memory; this page asks for it, shows it, and after the user picks a
// case and confirms, uploads each file through /api/case/:id/upload (the composer's upload path: session cookie +
// X-FOI). Shared text or a link is saved as a .txt file when the user keeps that box checked. Nothing is kept on the
// device: when the page is done (or 3 minutes pass) the worker drops it.

import { $, $$, view, h, render, api, size, when, status, skeleton, empty, toast } from './lib.js';

const ERRORS = {
  origin: 'השיתוף נדחה: הוא לא הגיע ממסך השיתוף של המכשיר.',
  read: 'לא הצלחנו לקרוא את מה ששותף. נסו לשתף שוב.',
  empty: 'לא התקבל קובץ או טקסט. נסו לשתף שוב.',
  offline: 'אין חיבור לרשת. כשהחיבור יחזור, שתפו שוב.',
};

function fromWorker(id) {
  const sw = navigator.serviceWorker?.controller;
  if (!sw || !id) return Promise.resolve(null);
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    const t = setTimeout(() => resolve(null), 3000);
    ch.port1.onmessage = (e) => { clearTimeout(t); resolve(e.data); };
    sw.postMessage({ type: 'share-get', id }, [ch.port2]);
  });
}
const drop = (id) => navigator.serviceWorker?.controller?.postMessage({ type: 'share-drop', id });

const note = (msg, cls = 'bad') => render(view, h`<h1>שיתוף לבקשה</h1><div class="note ${cls}">${msg}</div>
  <p><a href="#/foi/alerts">חזרה לאפליקציה</a></p>`);

// the text and link of a share as one small file
function textFile(d) {
  const body = [d.title, d.text, d.url].filter(Boolean).join('\n\n');
  if (!body) return null;
  const stamp = new Date().toISOString().slice(0, 10);
  return new File([body + '\n'], `שיתוף ${stamp}.txt`, { type: 'text/plain' });
}

const state = { q: '', scope: 'mine' };

export async function shareView(q) {
  if (q.get('signin')) {
    note('כדי לצרף קובץ לבקשה צריך להיות מחובר. התחברו, ואז שתפו את הקובץ שוב.', 'warn');
    return view.insertAdjacentHTML('beforeend', '<p><a class="button" href="/login?next=/">כניסה עם Salesforce</a></p>');
  }
  if (q.get('nosw')) return note('האפליקציה עוד לא הייתה מוכנה לקבל שיתוף. פתחו אותה פעם אחת, ואז שתפו שוב.', 'warn');
  if (q.get('error')) return note(ERRORS[q.get('error')] || 'השיתוף נכשל.');
  const id = q.get('id');
  render(view, h`<h1>שיתוף לבקשה</h1>${skeleton(2)}`);
  const d = await fromWorker(id);
  if (!d) return note('השיתוף כבר לא זמין (הוא נשמר רק כמה דקות ורק בזיכרון). שתפו אותו שוב.', 'warn');

  const txt = textFile(d);
  render(view, h`<h1>שיתוף לבקשה</h1>
    <section class="card">
      <h2>מה שותף</h2>
      ${d.files.length ? h`<ul class="share-files">${d.files.map((f) => h`<li><span dir="auto">${f.name}</span> <span class="small muted">${size(f.size)}</span></li>`)}</ul>` : ''}
      ${d.skipped ? h`<p class="small warn">${d.skipped} קבצים לא נקלטו (יותר מ-10, או גדולים מ-15MB).</p>` : ''}
      ${txt ? h`<pre class="share-text" dir="auto">${[d.title, d.text, d.url].filter(Boolean).join('\n')}</pre>
        <label class="check"><input type="checkbox" data-keep-text ${d.files.length ? '' : 'checked'}> לשמור את הטקסט כקובץ בבקשה</label>` : ''}
    </section>
    <h2>לאיזו בקשה לצרף?</h2>
    <form class="search" data-search><input type="search" name="q" value="${state.q}" placeholder="נושא, רשות, מספר תיק" enterkeyhint="search"><button>חיפוש</button></form>
    <div class="chips">${[['mine', 'הבקשות שלי'], ['all', 'כל התיקים']].map(([v, l]) => h`<button class="chip ${state.scope === v ? 'on' : ''}" data-scope="${v}">${l}</button>`)}</div>
    <div class="list" data-list>${skeleton(4)}</div>
    <div class="share-foot"><button data-upload disabled>בחרו בקשה</button><button class="ghost" data-cancel>ביטול</button></div>`);

  let chosen = null;
  const btn = $('[data-upload]', view);
  const pick = (row) => {
    $$('[data-pick]', view).forEach((r) => r.classList.toggle('on', r === row));
    chosen = { id: row.dataset.pick, num: row.dataset.num };
    btn.disabled = false;
    btn.textContent = `צירוף לתיק #${chosen.num}`;
  };
  const load = async () => {
    const box = $('[data-list]', view);
    render(box, skeleton(4));
    chosen = null;
    btn.disabled = true;
    btn.textContent = 'בחרו בקשה';
    let rows;
    if (state.q.trim().length >= 2) rows = (await api(`/api/search?${new URLSearchParams({ q: state.q.trim(), scope: state.scope === 'mine' ? 'foi' : 'all' })}`)).cases;
    else rows = (await api(`/api/cases?${new URLSearchParams({ kind: state.scope === 'mine' ? 'foi' : 'all', status: 'open', scope: 'mine', offset: 0 })}`)).items;
    render(box, rows.length ? h`${rows.map((c) => h`<button type="button" class="row pick" data-pick="${c.Id}" data-num="${c.CaseNumber}">
      <div class="l1"><span class="who">${c.Subject || '(ללא נושא)'}</span><time>${when(c.CreatedDate)}</time></div>
      <div class="l3"><span class="ltr">#${c.CaseNumber}</span>${c.Account?.Name ? h`<span>${c.Account.Name}</span>` : ''}<span class="tag grey">${status(c.Status)}</span></div></button>`)}`
      : empty(state.q ? 'לא נמצאו תיקים' : 'אין בקשות פתוחות שלכם; חפשו לפי נושא או מספר'));
    $$('[data-pick]', box).forEach((r) => r.addEventListener('click', () => pick(r)));
  };
  $('[data-search]', view).addEventListener('submit', (ev) => { ev.preventDefault(); state.q = ev.target.q.value; load().catch((e) => toast(e.message, true)); });
  $$('[data-scope]', view).forEach((b) => b.addEventListener('click', () => {
    state.scope = b.dataset.scope;
    $$('[data-scope]', view).forEach((x) => x.classList.toggle('on', x === b));
    load().catch((e) => toast(e.message, true));
  }));
  $('[data-cancel]', view).addEventListener('click', () => { drop(id); location.hash = '#/foi/alerts'; });

  const sent = new Set(); // a retry sends only what failed
  btn.addEventListener('click', async () => {
    if (!chosen) return;
    const files = [...d.files];
    if (txt && $('[data-keep-text]', view)?.checked) files.push(txt);
    if (!files.length) return toast('אין מה לצרף: סמנו את שמירת הטקסט או שתפו קובץ', true);
    btn.disabled = true;
    for (const [i, f] of files.entries()) {
      if (sent.has(f)) continue;
      btn.textContent = `מעלה ${i + 1}/${files.length}…`;
      try {
        await api(`/api/case/${chosen.id}/upload`, { method: 'POST', body: f, headers: { 'X-Filename': encodeURIComponent(f.name), 'Content-Type': 'application/octet-stream' } });
        sent.add(f);
      } catch (e) {
        toast(`${f.name}: ${e.message}`, true);
      }
    }
    const ok = files.filter((f) => sent.has(f)).length;
    if (ok === files.length) {
      drop(id);
      toast(ok === 1 ? 'הקובץ צורף לבקשה' : `${ok} קבצים צורפו לבקשה`);
      location.hash = `#/case/${chosen.id}`;
    } else {
      btn.disabled = false;
      btn.textContent = `לנסות שוב (${files.length - ok} נכשלו)`;
      // once something went in, the case is fixed: the rest must follow it there
      if (ok) $$('[data-pick], [data-scope], [data-search] button', view).forEach((x) => { x.disabled = true; });
    }
  });
  await load();
}
