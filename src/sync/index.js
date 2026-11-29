// Commissioners sync: admin pages + the מידע לעם upload endpoint for Apex. Mounted by src/server.js under /sync.
// Admin pages use the app's own Salesforce sign-in, admins only (ADMIN_USERNAMES, see ai.isAdmin).
// The list is loaded by hand: an admin uploads the file from the gov.il page (or pastes its link), runs a dry run,
// settles review items and conflicts, then starts the live run. Nothing runs on a schedule.

import { createHash } from 'node:crypto';
import { pool, migrate, getSetting, setSetting, saveUpload, getUpload } from './db.js';
import { runSync, currentRun, liveAllowed } from './run.js';
import { recordUrl, SalesforceClient } from './sf.js';
import { GOVIL_PAGE, MAX_FILE_BYTES, parseListFile, fetchGovilFile } from './source.js';
import { normName } from './normalize.js';
import { checkConnections } from './check.js';
import { migrateOdata, handleUpload, uploadErrorStatus } from './odata.js';

export const B = '/sync';
const TZ = 'Asia/Jerusalem';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (d) => (d ? new Date(d).toLocaleString('he-IL', { timeZone: TZ }) : '');
const sfLink = (id, text) => (id ? `<a href="${esc(recordUrl(id))}" target="_blank" rel="noopener">${esc(text ?? id)}</a>` : esc(text ?? ''));
const MODE = { dry: 'ניסיון (dry-run)', live: 'אמיתית' };
const KIND = {
  account_create: 'רשות חדשה', account_update: 'עדכון רשות', contact_create: 'ממונה חדש',
  contact_update: 'עדכון ממונה', contact_retire: 'ממונה קודם סומן',
};
const STATUS = { running: 'רצה', ok: 'הצליחה', partial: 'הצליחה חלקית', error: 'נכשלה', planned: 'מתוכנן', applied: 'בוצע', failed: 'נכשל' };

function page(title, body) {
  return `<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · סנכרון ממוני חופש המידע</title>
<style>
:root{--bg:#f7f7f5;--fg:#1d1d1b;--muted:#6b6b66;--line:#ddddd8;--card:#fff;--accent:#1f5fbf;--warn:#b25b00;--bad:#b3261e;--ok:#1e7a3c}
@media (prefers-color-scheme:dark){:root{--bg:#161615;--fg:#ececea;--muted:#a0a09a;--line:#34342f;--card:#1f1f1d;--accent:#7aa7ff;--warn:#f0a050;--bad:#ff7b72;--ok:#5fcf80}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,"Segoe UI",Arial,sans-serif}
header{padding:12px 16px;border-bottom:1px solid var(--line);display:flex;gap:16px;flex-wrap:wrap;align-items:center}
header b{font-size:16px}header a{color:var(--accent);text-decoration:none}main{padding:16px;max-width:1400px;margin:auto}
.card{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:14px;margin-bottom:16px;overflow-x:auto}
table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid var(--line);padding:6px 8px;text-align:right;vertical-align:top}
th{font-weight:600;color:var(--muted);font-size:13px}td.v{white-space:pre-wrap;max-width:380px}a{color:var(--accent)}
.muted{color:var(--muted)}.bad{color:var(--bad)}.ok{color:var(--ok)}.warn{color:var(--warn)}
button,.btn{background:var(--accent);color:#fff;border:0;border-radius:6px;padding:7px 14px;font:inherit;cursor:pointer;text-decoration:none;display:inline-block}
button.sec{background:transparent;color:var(--accent);border:1px solid var(--accent)}button.danger{background:var(--bad)}
.stats{display:flex;flex-wrap:wrap;gap:10px}.stat{border:1px solid var(--line);border-radius:6px;padding:6px 10px;min-width:110px}
.stat b{display:block;font-size:20px}input[type=text],select{font:inherit;padding:4px 6px;border:1px solid var(--line);border-radius:4px;background:var(--card);color:var(--fg)}
label{white-space:nowrap}.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
</style></head><body><header><b>סנכרון ממוני חופש המידע ← Salesforce</b>
<a href="${B}/admin">ראשי</a><a href="${B}/review">התאמות לבדיקה</a><a href="${B}/conflicts">פערים</a><a href="${B}/decisions">החלטות שמורות</a><a href="${B}/check">בדיקת חיבור</a><a href="/" style="margin-inline-start:auto">לאפליקציה</a></header>
<main>${body}</main></body></html>`;
}

function stats(s) {
  if (!s) return '';
  const items = [
    ['רשויות ברשימה', s.list_rows], ['הותאמו', s.matched], ['רשויות חדשות', s.creates], ['עדכוני רשות', s.account_updates],
    ['ממונים חדשים', s.contact_creates], ['עדכוני ממונה', s.contact_updates], ['לבדיקה', s.review], ['פערים פתוחים', s.conflicts],
    ['חסרות ברשימה', s.missing], ['שינויים', s.changes], ['נכשלו', s.failed],
  ];
  return `<div class="stats">${items.map(([l, v]) => `<div class="stat"><span class="muted">${l}</span><b>${v ?? 0}</b></div>`).join('')}</div>`;
}

async function home(flash) {
  const { rows: runs } = await pool.query('SELECT id, started_at, finished_at, mode, trigger, status, upload_id, source_label, summary, error FROM runs ORDER BY id DESC LIMIT 30');
  const { rows: uploads } = await pool.query(`SELECT u.id, u.uploaded_at, u.uploaded_by, u.filename, u.source_url, u.format, u.file_modified, u.row_count,
      (SELECT max(r.id) FROM runs r WHERE r.upload_id=u.id AND r.mode='dry' AND r.status IN ('ok','partial')) AS dry_id,
      (SELECT max(r.id) FROM runs r WHERE r.upload_id=u.id AND r.mode='live') AS live_id
    FROM uploads u ORDER BY u.id DESC LIMIT 10`);
  const lastUrl = await getSetting('govil_file_url', '');
  const cur = currentRun();
  const sfOk = new SalesforceClient().configured();
  const last = runs.find((r) => r.status !== 'running');
  const latest = uploads[0]?.id;
  const runBtns = (u) => (cur ? '' : `
  <form method="post" action="${B}/run"><input type="hidden" name="upload" value="${u.id}"><input type="hidden" name="mode" value="dry"><button class="sec">הרצת ניסיון</button></form>
  ${u.dry_id
    ? `<form method="post" action="${B}/run" onsubmit="return confirm('הרצה אמיתית כותבת לסיילספורס מקובץ #${u.id}. להמשיך?')"><input type="hidden" name="upload" value="${u.id}"><input type="hidden" name="mode" value="live"><button class="danger">הרצה אמיתית</button></form>`
    : '<span class="muted">הרצה אמיתית: אחרי הרצת ניסיון</span>'}`);
  return page('ראשי', `
${flash ? `<div class="card ${flash.bad ? 'bad' : 'ok'}">${esc(flash.text)}</div>` : ''}
<div class="card"><h3 style="margin-top:0">טעינת רשימת הממונים</h3>
 <p>מקור: <a href="${GOVIL_PAGE}" target="_blank" rel="noopener">gov.il · רשימת הרשויות הציבוריות (היחידה הממשלתית לחופש המידע)</a>.
 הורידו את קובץ האקסל מ"קבצים מצורפים" בדף והעלו אותו כאן. אין סנכרון אוטומטי: כל קובץ מתחיל בהרצת ניסיון, ורק אחריה אפשר להריץ הרצה אמיתית.</p>
 ${sfOk ? '' : '<p class="bad">חסרים SF_RW_CLIENT_ID / SF_RW_CLIENT_SECRET — אין חיבור לסיילספורס.</p>'}
 <form method="post" action="${B}/upload" enctype="multipart/form-data" class="row"><b>העלאת קובץ:</b>
  <input type="file" name="file" accept=".xlsx,.csv" required> <button>טעינה</button> <span class="muted">xlsx או csv, עד ${MAX_FILE_BYTES / 1024 / 1024}MB</span></form>
 <form method="post" action="${B}/upload-url" class="row" style="margin-top:10px"><b>או קישור לקובץ:</b>
  <input type="text" name="url" dir="ltr" size="70" placeholder="https://www.gov.il/BlobFolder/generalpage/list_of_authorities/he/….xlsx" value="${esc(lastUrl)}" required>
  <button class="sec">טעינה מ-gov.il</button></form>
 <p class="muted">את הקישור מעתיקים מהדף (לחיצה ימנית על הקובץ ← "העתקת כתובת הקישור"). שם הקובץ משתנה בכל עדכון.</p>
 ${cur ? `<p class="warn">הרצה #${cur.id} (${MODE[cur.mode]}) רצה עכשיו: ${esc(cur.step)} — <a href="${B}/admin">רענון</a></p>` : ''}
</div>
<div class="card"><h3 style="margin-top:0">קבצים שנטענו</h3>${uploads.length ? `<table><tr><th>#</th><th>נטען</th><th>על ידי</th><th>קובץ</th><th>עודכן בקובץ</th><th>רשויות</th><th>הרצות</th><th></th></tr>
${uploads.map((u) => `<tr><td>${u.id}</td><td>${fmt(u.uploaded_at)}</td><td>${esc(u.uploaded_by)}</td>
<td>${u.source_url ? `<a href="${esc(u.source_url)}" target="_blank" rel="noopener" dir="ltr">${esc(u.filename)}</a>` : `<span dir="ltr">${esc(u.filename)}</span>`} <span class="muted">${esc(u.format)}</span></td>
<td>${esc(fmt(u.file_modified))}</td><td>${u.row_count}</td>
<td>${u.dry_id ? `<a href="${B}/runs/${u.dry_id}">ניסיון #${u.dry_id}</a>` : ''} ${u.live_id ? `<a href="${B}/runs/${u.live_id}">אמיתית #${u.live_id}</a>` : ''}</td>
<td><div class="row">${u.id === latest ? runBtns(u) : '<span class="muted">יש קובץ חדש יותר</span>'}</div></td></tr>`).join('')}</table>` : '<p class="muted">עוד לא נטען קובץ.</p>'}</div>
${last ? `<div class="card"><h3 style="margin-top:0">הרצה אחרונה #${last.id} · ${MODE[last.mode]}</h3>${stats(last.summary)}<p><a href="${B}/runs/${last.id}">ליומן השינויים ←</a></p></div>` : ''}
<div class="card"><h3 style="margin-top:0">היסטוריית הרצות</h3><table><tr><th>#</th><th>התחלה</th><th>סוג</th><th>מקור</th><th>מצב</th><th>שינויים</th><th>לבדיקה</th><th>פערים</th><th></th></tr>
${runs.map((r) => `<tr><td>${r.id}</td><td>${fmt(r.started_at)}</td><td>${MODE[r.mode]}${r.trigger === 'schedule' ? ' <span class="muted">(מתוזמנת)</span>' : ''}</td><td>${sourceOf(r)}</td>
<td class="${r.status === 'error' ? 'bad' : r.status === 'ok' ? 'ok' : 'warn'}">${STATUS[r.status] || r.status}${r.error ? ` <span title="${esc(r.error)}">ⓘ</span>` : ''}</td>
<td>${r.summary?.changes ?? ''}</td><td>${r.summary?.review ?? ''}</td><td>${r.summary?.conflicts ?? ''}</td><td><a href="${B}/runs/${r.id}">יומן</a></td></tr>`).join('')}</table></div>`);
}

// Runs before the manual flow (28.11.2026) read data.gov.il and have no upload.
const sourceOf = (r) => (r.upload_id
  ? `<span dir="ltr">${esc(r.source_label || '')}</span> <span class="muted">(קובץ #${r.upload_id})</span>`
  : '<span class="muted">data.gov.il</span>');

async function runPage(id, q) {
  const { rows: [run] } = await pool.query('SELECT * FROM runs WHERE id=$1', [id]);
  if (!run) return null;
  const kind = q.get('kind') || '';
  const status = q.get('status') || '';
  const { rows: counts } = await pool.query('SELECT kind, status, count(*)::int n FROM changes WHERE run_id=$1 GROUP BY 1,2 ORDER BY 1,2', [id]);
  const { rows } = await pool.query(`SELECT * FROM changes WHERE run_id=$1 AND ($2='' OR kind=$2) AND ($3='' OR status=$3) ORDER BY authority, id LIMIT 3000`, [id, kind, status]);
  const rep = run.report || {};
  const listOf = (arr, f) => (arr?.length ? `<ul>${arr.map(f).join('')}</ul>` : '<p class="muted">אין</p>');
  return page(`הרצה #${id}`, `
<div class="card"><h3 style="margin-top:0">הרצה #${id} · ${MODE[run.mode]} · ${STATUS[run.status] || run.status}</h3>
<p class="muted">${fmt(run.started_at)} – ${fmt(run.finished_at)} · מקור: ${sourceOf(run)} · עודכן במקור: ${esc(fmt(run.source_modified))}${run.summary?.api_usage ? ` · API: ${esc(run.summary.api_usage)}` : ''}</p>
${run.error ? `<pre class="bad" style="white-space:pre-wrap">${esc(run.error)}</pre>` : ''}${stats(run.summary)}</div>
<div class="card"><div class="row"><b>יומן שינויים</b>
<a href="${B}/runs/${id}">הכל</a>${counts.map((c) => `<a href="${B}/runs/${id}?kind=${c.kind}&status=${c.status}">${KIND[c.kind]} · ${STATUS[c.status]} (${c.n})</a>`).join(' · ')}
<a class="btn" href="${B}/runs/${id}.csv">CSV</a></div>
<table><tr><th>רשות</th><th>פעולה</th><th>שדה</th><th>ערך קודם</th><th>ערך חדש</th><th>מצב</th></tr>
${rows.map((c) => `<tr><td>${sfLink(c.account_id, c.authority)}</td><td>${KIND[c.kind]}${c.decided ? ' <span class="muted">(בהחלטתך)</span>' : ''}</td><td>${esc(c.field)}</td>
<td class="v">${esc(c.old_value)}</td><td class="v">${c.contact_id ? sfLink(c.contact_id, c.new_value) : esc(c.new_value)}</td>
<td class="${c.status === 'failed' ? 'bad' : ''}">${STATUS[c.status]}${c.error ? `: ${esc(c.error)}` : ''}</td></tr>`).join('')}</table>
${rows.length === 3000 ? '<p class="muted">מוצגות 3000 השורות הראשונות — הורידו CSV לכל השורות.</p>' : ''}</div>
<div class="card"><h3 style="margin-top:0">רשויות שהיו ברשימה ונעלמו ממנה (${rep.missing?.length ?? 0}) — דיווח בלבד</h3>
${listOf(rep.missing, (m) => `<li>${esc(m.source_name)} ← ${sfLink(m.account_id, m.account_name)}</li>`)}</div>
<div class="card"><h3 style="margin-top:0">Accounts עם שם שאינם ברשימה (${rep.unlisted_accounts?.length ?? 0}) — דיווח בלבד</h3>
<p class="muted">לא כולל את ${run.summary?.accounts_placeholder ?? ''} ה-Accounts בשם "The Octopus RA" (ייבוא שבור מ-2022, בלי שם).</p>
${listOf(rep.unlisted_accounts, (a) => `<li>${sfLink(a.id, a.name)} <span class="muted">${esc(a.type || '')}</span></li>`)}</div>
${rep.shared_commissioner?.length ? `<div class="card"><h3 style="margin-top:0">ממונה שמשותף לכמה רשויות אחרות (${rep.shared_commissioner.length}) — דיווח בלבד</h3>
<p class="muted">הממונה כבר קיים כאיש קשר ביותר מרשות אחת, ולכן לא ברור מי רשות האם. אפשר לקבוע Parent ידנית בסיילספורס.</p>
${listOf(rep.shared_commissioner, (x) => `<li>${sfLink(x.account_id, x.authority)} · ${esc(x.email)} · קיים ב: ${esc(x.accounts.join(', '))}</li>`)}</div>` : ''}
${rep.committees_without_council?.length ? `<div class="card"><h3 style="margin-top:0">ועדים מקומיים בלי מועצה אזורית (${rep.committees_without_council.length})</h3>${listOf(rep.committees_without_council, (d) => `<li>${esc(d)}</li>`)}</div>` : ''}
${rep.duplicates?.length ? `<div class="card"><h3 style="margin-top:0">שמות כפולים ברשימה הרשמית</h3>${listOf(rep.duplicates, (d) => `<li>${esc(d)}</li>`)}</div>` : ''}`);
}

async function runCsv(id) {
  const { rows } = await pool.query('SELECT authority, kind, field, old_value, new_value, status, error, account_id, contact_id FROM changes WHERE run_id=$1 ORDER BY authority, id', [id]);
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  return '﻿' + [['רשות', 'פעולה', 'שדה', 'ערך קודם', 'ערך חדש', 'מצב', 'שגיאה', 'AccountId', 'ContactId'].map(q).join(',')]
    .concat(rows.map((r) => [r.authority, KIND[r.kind], r.field, r.old_value, r.new_value, STATUS[r.status], r.error, r.account_id, r.contact_id].map(q).join(','))).join('\r\n');
}

async function reviewPage() {
  const { rows } = await pool.query('SELECT * FROM review_items ORDER BY type, source_name');
  const { rows: [last] } = await pool.query("SELECT id FROM runs WHERE status<>'running' AND status<>'error' ORDER BY id DESC LIMIT 1");
  const { rows: creates } = last ? await pool.query(`SELECT c.authority, c.new_value AS account_name, t.new_value AS type FROM changes c
    LEFT JOIN changes t ON t.run_id=c.run_id AND t.authority=c.authority AND t.kind='account_create' AND t.field='Type'
    WHERE c.run_id=$1 AND c.kind='account_create' AND c.field='Name' ORDER BY t.new_value, c.authority`, [last.id]) : { rows: [] };
  return page('התאמות לבדיקה', `
<form method="post" action="${B}/review">
<div class="card"><h3 style="margin-top:0">התאמות לא ודאיות (${rows.length})</h3>
<p class="muted">רשויות מהרשימה שלא נמצא להן Account בשם זהה, אבל יש מועמדים דומים. השירות לא כותב להן כלום עד שתחליטו. ההחלטה נשמרת וחלה גם בהרצות הבאות.</p>
<p><button type="button" class="sec" onclick="document.querySelectorAll('input[data-top]').forEach(i=>i.checked=true)">סמן את המועמד הראשון בכולן</button></p>
<table><tr><th>רשות ברשימה</th><th>סוג</th><th>החלטה</th></tr>
${rows.map((r) => `<tr><td>${esc(r.source_name)}<div class="muted">${esc(r.record?.commissioner || '')} ${esc(r.record?.email || '')}</div></td><td>${esc(r.type)}</td><td>
${r.candidates.map((c, i) => `<div><label><input type="radio" name="m:${esc(r.norm)}" value="acc:${esc(c.id)}" ${i === 0 ? 'data-top' : ''}> זה ${sfLink(c.id, c.name)}</label>
 <span class="muted">${esc(c.type || '')} · ${esc(c.why)} · ${c.score}</span></div>`).join('')}
<div><label><input type="radio" name="m:${esc(r.norm)}" value="create"> רשות חדשה — ליצור Account</label>
 <label><input type="radio" name="m:${esc(r.norm)}" value="ignore"> להתעלם</label>
 <label>או Account Id: <input type="text" name="id:${esc(r.norm)}" size="20" placeholder="001..."></label></div></td></tr>`).join('')}
</table></div>
<div class="card"><h3 style="margin-top:0">רשויות שייווצרו כחדשות בהרצה הבאה (${creates.length})</h3>
<p class="muted">לא נמצא להן אף מועמד. אם הרשות כבר קיימת בסיילספורס בשם אחר, הדביקו את ה-Account Id (או הקישור) והיא תשויך אליו במקום להיווצר.</p>
<table><tr><th>רשות ברשימה</th><th>שם ה-Account שייווצר</th><th>סוג</th><th>Account קיים</th><th>להתעלם</th></tr>
${creates.map((c) => `<tr><td>${esc(c.authority)}</td><td>${esc(c.account_name)}</td><td>${esc(c.type)}</td>
<td><input type="text" name="id:${esc(normName(c.authority))}" size="20" placeholder="001..."></td>
<td><input type="checkbox" name="m:${esc(normName(c.authority))}" value="ignore"></td></tr>`).join('')}</table></div>
<p><button>שמירת ההחלטות</button> <span class="muted">ההחלטות ייושמו בהרצה הבאה (ניסיון או אמיתית).</span></p></form>`);
}

async function saveReview(form) {
  const choices = new Map();
  for (const [k, v] of form) {
    if (k.startsWith('m:')) choices.set(k.slice(2), v);
  }
  for (const [k, v] of form) {
    if (!k.startsWith('id:')) continue;
    const id = (v.match(/\b(001[a-zA-Z0-9]{12}(?:[a-zA-Z0-9]{3})?)\b/) || [])[1];
    if (id) choices.set(k.slice(3), `acc:${id}`);
  }
  const names = new Map((await pool.query('SELECT norm, source_name FROM review_items')).rows.map((r) => [r.norm, r.source_name]));
  for (const [norm, v] of choices) {
    const action = v.startsWith('acc:') ? 'link' : v;
    if (!['link', 'create', 'ignore'].includes(action)) continue;
    await pool.query(`INSERT INTO match_decisions(norm, source_name, action, account_id, decided_by) VALUES($1,$2,$3,$4,'user')
      ON CONFLICT (norm) DO UPDATE SET action=EXCLUDED.action, account_id=EXCLUDED.account_id, decided_by='user', decided_at=now()`,
    [norm, names.get(norm) || norm, action, action === 'link' ? v.slice(4) : null]);
    await pool.query('DELETE FROM review_items WHERE norm=$1', [norm]);
  }
  return choices.size;
}

async function conflictsPage(q) {
  const field = q.get('field') || '';
  const { rows: counts } = await pool.query('SELECT field, label, count(*)::int n FROM conflicts WHERE open GROUP BY 1,2 ORDER BY 3 DESC');
  const { rows } = await pool.query(`SELECT * FROM conflicts WHERE open AND ($1='' OR field=$1) ORDER BY field, authority`, [field]);
  const { rows: [src] } = await pool.query("SELECT source_modified FROM runs WHERE source_modified IS NOT NULL ORDER BY id DESC LIMIT 1");
  const srcDate = src?.source_modified ? new Date(src.source_modified) : null;
  const older = (c) => srcDate && c.sf_modified && new Date(c.sf_modified) < srcDate;
  const byField = new Map();
  for (const c of counts) byField.set(c.field, (byField.get(c.field) || 0) + c.n);
  const LABEL = { commissioner: 'ממונה (איש קשר)', 'Contact.Name': 'שם הממונה', 'Contact.Email': 'מייל הממונה', Name: 'שם הרשות', Type: 'סוג', Phone: 'טלפון', Fax: 'פקס', BillingStreet: 'כתובת', FOI_Bank_Details__c: 'פרטי בנק' };
  return page('פערים', `
<div class="card"><h3 style="margin-top:0">פערים בין סיילספורס לרשימה הרשמית (${rows.length})</h3>
<p class="muted">שדות ריקים בסיילספורס מתמלאים אוטומטית. כאן מופיעים רק שדות שיש בהם ערך שונה. ${srcDate ? `הקובץ האחרון עודכן ב-${esc(fmt(srcDate))}; ` : ''}ייתכן שהערך בסיילספורס חדש יותר — בדקו את תאריך העדכון שלו.
ההחלטה נשמרת לערך הזה מהרשימה; אם הרשימה תשתנה שוב, הפער יחזור לבדיקה.</p>
<div class="row"><a href="${B}/conflicts">הכל</a>${[...byField].map(([f, n]) => `<a href="${B}/conflicts?field=${encodeURIComponent(f)}">${esc(LABEL[f] || f)} (${n})</a>`).join(' · ')}</div></div>
<form method="post" action="${B}/conflicts"><div class="card">
<p class="row"><button type="button" class="sec" onclick="document.querySelectorAll('input[value=keep_sf]').forEach(i=>i.checked=true)">סמן הכל: להשאיר סיילספורס</button>
<button type="button" class="sec" onclick="document.querySelectorAll('input[value=take_list]').forEach(i=>i.checked=true)">סמן הכל: לקחת מהרשימה</button>
${srcDate ? `<button type="button" class="sec" onclick="document.querySelectorAll('tr[data-older] input[value=take_list]').forEach(i=>i.checked=true)">לקחת מהרשימה רק כשהערך בסיילספורס ישן ממנה (${rows.filter(older).length})</button>` : ''}</p>
<table><tr><th>רשות</th><th>שדה</th><th>בסיילספורס</th><th>עודכן בסיילספורס</th><th>ברשימה הרשמית</th><th>החלטה</th></tr>
${rows.map((c) => `<tr ${older(c) ? 'data-older' : ''}><td>${sfLink(c.account_id, c.authority)}</td><td>${esc(c.label)}</td><td class="v">${c.contact_id ? sfLink(c.contact_id, c.sf_value) : esc(c.sf_value)}</td>
<td class="muted">${esc(fmt(c.sf_modified))}</td><td class="v">${esc(c.list_value)}</td><td>
<label><input type="radio" name="c:${esc(c.key)}" value="keep_sf"> להשאיר</label><br>
${c.field === 'commissioner'
    ? `<label><input type="radio" name="c:${esc(c.key)}" value="take_list"> להוסיף ממונה מהרשימה</label><br>
<label><input type="radio" name="c:${esc(c.key)}" value="take_list_replace"> להחליף (הקודם יסומן "אינו ממונה")</label>`
    : `<label><input type="radio" name="c:${esc(c.key)}" value="take_list"> לקחת מהרשימה</label>`}</td></tr>`).join('')}
</table></div><p><button>שמירת ההחלטות</button> <span class="muted">"לקחת מהרשימה" ייכתב בהרצה האמיתית הבאה.</span></p></form>`);
}

async function saveConflicts(form) {
  let n = 0;
  for (const [k, v] of form) {
    if (!k.startsWith('c:') || !['keep_sf', 'take_list', 'take_list_replace'].includes(v)) continue;
    const r = await pool.query('UPDATE conflicts SET decision=$2, decided_list_value=list_value, decided_at=now(), open=false WHERE key=$1', [k.slice(2), v]);
    n += r.rowCount;
  }
  return n;
}

async function decisionsPage() {
  const { rows } = await pool.query("SELECT * FROM match_decisions WHERE decided_by='user' ORDER BY decided_at DESC");
  const { rows: cnt } = await pool.query('SELECT decided_by, action, count(*)::int n FROM match_decisions GROUP BY 1,2 ORDER BY 1,2');
  const { rows: conf } = await pool.query("SELECT * FROM conflicts WHERE decision IS NOT NULL ORDER BY decided_at DESC LIMIT 500");
  const DEC = { keep_sf: 'להשאיר', take_list: 'מהרשימה', take_list_replace: 'להחליף ממונה' };
  return page('החלטות שמורות', `
<div class="card"><h3 style="margin-top:0">טבלת הכינויים (התאמות שמורות)</h3>
<p class="muted">${cnt.map((c) => `${{ auto: 'אוטומטי', user: 'ידני', created: 'נוצרו ע"י השירות' }[c.decided_by]} · ${{ link: 'שיוך', create: 'יצירה', ignore: 'התעלמות' }[c.action]}: ${c.n}`).join(' · ')}</p>
<form method="post" action="${B}/decisions/delete"><table><tr><th>שם ברשימה</th><th>החלטה</th><th>Account</th><th>מתי</th><th></th></tr>
${rows.map((r) => `<tr><td>${esc(r.source_name)}</td><td>${{ link: 'שיוך', create: 'יצירה', ignore: 'התעלמות' }[r.action]}</td><td>${sfLink(r.account_id)}</td><td>${fmt(r.decided_at)}</td>
<td><button class="sec" name="norm" value="${esc(r.norm)}">ביטול</button></td></tr>`).join('')}</table></form></div>
<div class="card"><h3 style="margin-top:0">החלטות על פערים</h3><form method="post" action="${B}/decisions/reopen"><table><tr><th>רשות</th><th>שדה</th><th>ערך ברשימה</th><th>החלטה</th><th></th></tr>
${conf.map((c) => `<tr><td>${sfLink(c.account_id, c.authority)}</td><td>${esc(c.label)}</td><td class="v">${esc(c.decided_list_value)}</td><td>${DEC[c.decision]}</td>
<td><button class="sec" name="key" value="${esc(c.key)}">לפתוח מחדש</button></td></tr>`).join('')}</table></form></div>`);
}

async function checkPage() {
  const res = await checkConnections();
  const yn = (v) => (v ? '<span class="ok">✓</span>' : '<span class="muted">✗</span>');
  return page('בדיקת חיבור', res.map((r) => `<div class="card"><h3 style="margin-top:0">${esc(r.label)} (SF_${r.key}_*) ·
 ${r.ok ? `<span class="ok">מחובר</span> כ-${esc(r.username)}` : `<span class="bad">נכשל: ${esc(r.error)}</span>`}</h3>
${r.objects ? `<table><tr><th>אובייקט</th><th>רשומות</th><th>קריאה</th><th>יצירה</th><th>עריכה</th><th>מחיקה</th></tr>
${r.objects.map((o) => (o.error ? `<tr><td>${o.name}</td><td colspan="5" class="bad">${esc(o.error)}</td></tr>`
    : `<tr><td>${o.name}</td><td>${o.count}</td><td>${yn(o.read)}</td><td>${yn(o.create)}</td><td>${yn(o.edit)}</td><td>${yn(o.del)}</td></tr>`)).join('')}</table>` : ''}</div>`).join(''));
}

// ---------- one-time import from the old foi-commissioners-sync database ----------
// The old xhostd app's data (runs, change log, match and conflict decisions, settings, odata uploads) arrives as JSON
// converted from its pg_dump: { tables: { name: { columns: [...], rows: [[...], ...] } } }. Allowed only into an empty
// schema, so it can never overwrite decisions made here.
const IMPORT_ORDER = ['runs', 'changes', 'match_decisions', 'review_items', 'conflicts', 'settings', 'odata_uploads'];

async function importOld(data) {
  const tables = data?.tables;
  if (!tables || typeof tables !== 'object') throw new Error('expected { tables: {...} }');
  const { rows: [n] } = await pool.query('SELECT (SELECT count(*) FROM runs)::int AS runs, (SELECT count(*) FROM match_decisions)::int AS decisions');
  if (n.runs > 0 || n.decisions > 0) throw new Error('the sync already has data here: import is only into an empty schema');
  // all or nothing: one client, one transaction (the local PGlite stand-in has no connect and runs it as is)
  const db = pool.connect ? await pool.connect() : pool;
  try {
    await db.query('BEGIN');
    const out = await importTables(db, tables);
    await db.query('COMMIT');
    console.log(`[import] ${JSON.stringify(out)}`);
    return { ok: true, imported: out };
  } catch (e) {
    await db.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    db.release?.();
  }
}

async function importTables(db, tables) {
  const out = {};
  for (const t of IMPORT_ORDER) {
    const tbl = tables[t];
    if (!tbl) continue;
    const { rows: cols } = await db.query('SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1', [t]);
    const known = new Set(cols.map((c) => c.column_name));
    const keep = tbl.columns.map((c, i) => [c, i]).filter(([c]) => known.has(c));
    if (!keep.length) throw new Error(`${t}: no matching columns`);
    const conflict = t === 'settings' ? ' ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value' : '';
    const names = keep.map(([c]) => `"${c}"`).join(',');
    let count = 0;
    for (let i = 0; i < tbl.rows.length; i += 200) {
      const chunk = tbl.rows.slice(i, i + 200);
      const params = [];
      const values = chunk.map((row) => `(${keep.map(([, j]) => { params.push(row[j]); return `$${params.length}`; }).join(',')})`);
      await db.query(`INSERT INTO ${t}(${names}) VALUES ${values.join(',')}${conflict}`, params);
      count += chunk.length;
    }
    out[t] = count;
  }
  for (const t of ['runs', 'changes']) {
    await db.query(`SELECT setval(pg_get_serial_sequence('${t}', 'id'), GREATEST((SELECT max(id) FROM ${t}), 1))`);
  }
  return out;
}

function importPage() {
  return page('ייבוא', `<div class="card"><h3 style="margin-top:0">ייבוא הנתונים מהשירות הישן (פעם אחת)</h3>
<p class="muted">קובץ JSON שהומר מהגיבוי של foi-commissioners-sync. אפשרי רק כשאין עדיין הרצות והחלטות כאן.</p>
<p class="row"><input type="file" id="f" accept="application/json"> <button type="button" id="go">ייבוא</button></p><pre id="out"></pre></div>
<script>
document.getElementById('go').onclick = async () => {
  const f = document.getElementById('f').files[0];
  const out = document.getElementById('out');
  if (!f) { out.textContent = 'לא נבחר קובץ'; return; }
  out.textContent = 'מייבא…';
  const r = await fetch(location.pathname, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: await f.text() });
  out.textContent = JSON.stringify(await r.json(), null, 2);
};
</script>`);
}

// ---------- HTTP plumbing ----------

function sameOrigin(req) {
  const src = req.headers.origin || req.headers.referer;
  if (!src) return false;
  try { return new URL(src).host === req.headers.host; } catch { return false; }
}

async function readForm(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 256_000) throw new Error('body too large');
    chunks.push(c);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

async function readBuffer(req, max) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > max) throw new Error('הבקשה גדולה מדי');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}
const readBody = async (req, max) => (await readBuffer(req, max)).toString('utf8');

// multipart/form-data → [{ name, filename, data: Buffer }]. Enough for the one file field of a plain HTML form.
export function parseMultipart(buf, contentType) {
  const m = String(contentType || '').match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  if (!m) throw new Error('בקשה לא תקינה (אין boundary)');
  const delim = Buffer.from(`--${m[1] || m[2]}`);
  const out = [];
  let pos = buf.indexOf(delim);
  while (pos >= 0) {
    const start = pos + delim.length;
    if (buf.subarray(start, start + 2).toString() === '--') break; // closing delimiter
    const next = buf.indexOf(delim, start);
    if (next < 0) break;
    const part = buf.subarray(start + 2, next - 2); // drop the CRLF after this delimiter and before the next
    const he = part.indexOf('\r\n\r\n');
    if (he >= 0) {
      const head = part.subarray(0, he).toString('utf8');
      const disp = head.match(/content-disposition:[^\r\n]*/i)?.[0] || '';
      const fn = disp.match(/filename="([^"]*)"/i);
      out.push({ name: disp.match(/\bname="([^"]*)"/i)?.[1], filename: fn ? fn[1].split(/[\\/]/).pop() : null, data: part.subarray(he + 4) });
    }
    pos = next;
  }
  return out;
}
const sendJson = (res, code, obj) => send(res, code, JSON.stringify(obj), 'application/json; charset=utf-8');

const send = (res, code, body, type = 'text/html; charset=utf-8', extra = {}) => {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', ...extra });
  res.end(body);
};
const redirect = (res, to) => send(res, 303, '', 'text/plain', { Location: to });

// p is the path without the /sync prefix. who() → { email, admin } of the app's signed-in user, or null.
export async function handle(req, res, p, url, whoFn) {
  try {
    if (p === '/') return redirect(res, B + '/admin');
    // Called by Apex, not a browser: no sign-in. The caller is checked against the one-time job in Salesforce (odata.js).
    if (req.method === 'POST' && p === '/odata/upload') {
      let body;
      try { body = JSON.parse(await readBody(req, 4096)); } catch { return sendJson(res, 400, { ok: false, error: 'bad request' }); }
      try {
        return sendJson(res, 200, await handleUpload(body || {}));
      } catch (e) {
        console.error('[odata]', e.message);
        return sendJson(res, uploadErrorStatus(e), { ok: false, error: e.message, datasetId: e.datasetId || null });
      }
    }
    const who = await whoFn();
    if (!who) {
      if (req.method !== 'GET') return send(res, 401, 'not signed in', 'text/plain');
      return redirect(res, `/login?next=${encodeURIComponent(req.url)}`);
    }
    if (!who.admin) {
      return send(res, 403, page('אין הרשאה', `<div class="card"><p>החשבון ${esc(who.email)} אינו מורשה לדף הזה.</p>
<p><a href="/">לאפליקציה</a></p></div>`));
    }
    if (req.method === 'POST' && !sameOrigin(req)) return send(res, 403, 'bad origin', 'text/plain');

    if (req.method === 'GET' && p === '/admin') return send(res, 200, await home());
    if (req.method === 'POST' && p === '/run') {
      const f = await readForm(req);
      const mode = f.get('mode') === 'live' ? 'live' : 'dry';
      const uploadId = Number(f.get('upload'));
      if (currentRun()) return send(res, 409, await home({ bad: true, text: `הרצה #${currentRun().id} כבר רצה` }));
      if (!uploadId || !(await getUpload(uploadId))) return send(res, 400, await home({ bad: true, text: 'הקובץ לא נמצא' }));
      if (mode === 'live' && !(await liveAllowed(uploadId))) {
        return send(res, 400, await home({ bad: true, text: 'הרצה אמיתית אפשרית רק אחרי הרצת ניסיון שהסתיימה על אותו קובץ' }));
      }
      runSync({ mode, trigger: 'manual', uploadId }).catch((e) => console.error('[run] failed', e));
      await new Promise((r) => setTimeout(r, 300));
      return redirect(res, B + '/admin');
    }
    if (req.method === 'POST' && (p === '/upload' || p === '/upload-url')) {
      try {
        let file;
        if (p === '/upload') {
          const parts = parseMultipart(await readBuffer(req, MAX_FILE_BYTES + 64 * 1024), req.headers['content-type']);
          const part = parts.find((x) => x.name === 'file' && x.filename != null);
          if (!part?.data.length) throw new Error('לא נבחר קובץ');
          file = { buf: part.data, filename: part.filename };
        } else {
          file = await fetchGovilFile((await readForm(req)).get('url'));
          await setSetting('govil_file_url', file.url);
        }
        const parsed = parseListFile(file.buf, file.filename);
        const id = await saveUpload({ filename: file.filename, sourceUrl: file.url, sha256: createHash('sha256').update(file.buf).digest('hex'),
          format: parsed.format, fileModified: parsed.lastModified, records: parsed.records, by: who.email });
        return send(res, 200, await home({ text: `נטען קובץ #${id}: ${parsed.records.length} רשויות. השלב הבא: הרצת ניסיון.` }));
      } catch (e) {
        return send(res, 400, await home({ bad: true, text: `הטעינה נכשלה: ${e.message}` }));
      }
    }
    let m = p.match(/^\/runs\/(\d+)(\.csv)?$/);
    if (req.method === 'GET' && m) {
      if (m[2]) return send(res, 200, await runCsv(Number(m[1])), 'text/csv; charset=utf-8', { 'Content-Disposition': `attachment; filename="foi-sync-run-${m[1]}.csv"` });
      const html = await runPage(Number(m[1]), url.searchParams);
      return html ? send(res, 200, html) : send(res, 404, 'not found', 'text/plain');
    }
    if (p === '/review') {
      if (req.method === 'POST') { await saveReview(await readForm(req)); return redirect(res, B + '/review'); }
      return send(res, 200, await reviewPage());
    }
    if (p === '/conflicts') {
      if (req.method === 'POST') { await saveConflicts(await readForm(req)); return redirect(res, B + '/conflicts' + url.search); }
      return send(res, 200, await conflictsPage(url.searchParams));
    }
    if (req.method === 'GET' && p === '/check') return send(res, 200, await checkPage());
    if (p === '/import') {
      if (req.method === 'POST') {
        try { return sendJson(res, 200, await importOld(JSON.parse(await readBody(req, 30_000_000)))); } catch (e) { return sendJson(res, 400, { error: e.message }); }
      }
      return send(res, 200, importPage());
    }
    if (p === '/decisions') return send(res, 200, await decisionsPage());
    if (req.method === 'POST' && p === '/decisions/delete') {
      await pool.query("DELETE FROM match_decisions WHERE norm=$1 AND decided_by='user'", [(await readForm(req)).get('norm')]);
      return redirect(res, B + '/decisions');
    }
    if (req.method === 'POST' && p === '/decisions/reopen') {
      await pool.query('UPDATE conflicts SET decision=NULL, decided_list_value=NULL, decided_at=NULL, open=true WHERE key=$1', [(await readForm(req)).get('key')]);
      return redirect(res, B + '/decisions');
    }
    return send(res, 404, 'not found', 'text/plain');
  } catch (err) {
    console.error('[http]', err);
    return send(res, 500, `<pre>${esc(err.stack || err)}</pre>`);
  }
}

export async function start() {
  await migrate();
  await migrateOdata();
  // A run interrupted by a redeploy stays "running" forever otherwise.
  await pool.query("UPDATE runs SET status='error', error='interrupted (process restarted)', finished_at=now() WHERE status='running'");
  // Log both integration users' access once per boot (no secrets in the output).
  checkConnections().then((res) => {
    for (const r of res) {
      console.log(`[check] ${r.key}: ${r.ok ? `ok as ${r.username}` : `FAILED ${r.error}`}`);
      for (const o of r.objects || []) console.log(`[check] ${r.key} ${o.name}: ${o.error ? `ERROR ${o.error}` : `count=${o.count} read=${o.read} create=${o.create} edit=${o.edit} delete=${o.del}`}`);
    }
  }).catch((e) => console.error('[check]', e));
}
