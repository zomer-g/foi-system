// Petition generator (מחולל עתירה): from a request, a draft administrative petition to edit, print or save as Word.
// The server builds it (src/petition.js): the court by the authority's district, the facts from the record, and for a
// refusal the courts' tests from the FOI guide, with citations only from the guide. Nothing is filed or sent.

import { $, $$, view, h, raw, render, api, checked, selected, toast, skeleton, empty, dateOnly, caseRow, session } from './lib.js';

// one poll of a build; a passing network error (up to 5 in a row) keeps waiting with the last state, since the build
// goes on on the server either way
async function poll(job, last, tries = 0) {
  try {
    return await api(`/api/petition/${job}`);
  } catch (e) {
    if (tries >= 4 || /לא נמצאה/.test(e.message)) throw e;
    await new Promise((r) => setTimeout(r, 3000));
    return poll(job, last, tries + 1);
  }
}

// #/foi/petition: requests a petition may fit, overdue ones first
export async function petitionHub(tabs) {
  render(view, h`${tabs}<div class="card"><h1>מחולל עתירה</h1>
    <p class="small muted">טיוטת עתירה מנהלית לפי חוק חופש המידע, מתוך בקשה קיימת: בית המשפט לפי מחוז הרשות, העובדות מהתיק, ובסירוב מהותי המבחנים מהמדריך לחופש המידע. שום דבר לא מוגש ולא נשלח.</p>
    <form class="actions" data-find><input type="search" name="q" placeholder="מספר תיק או נושא" aria-label="חיפוש בקשה"><button>חיפוש</button></form></div>
    <h2 class="small muted">בקשות שהמועד שלהן חלף</h2><div data-list>${skeleton()}</div>`);
  $('[data-find]', view).addEventListener('submit', (e) => {
    e.preventDefault();
    const q = new FormData(e.target).get('q').trim();
    if (q) location.hash = `#/foi/search?q=${encodeURIComponent(q)}`;
  });
  const { due = [] } = await api('/api/deadlines?days=0');
  const today = new Date().toISOString().slice(0, 10);
  const late = due.filter((c) => c.HTL_Legal_Deadline__c < today);
  render($('[data-list]', view), late.length
    ? h`<div class="list">${late.map((c) => h`<div class="row-wrap">${caseRow(c)}<a class="button ghost small-btn" href="#/petition/${c.Id}">עתירה</a></div>`)}</div>`
    : empty('אין בקשות שהמועד שלהן חלף'));
}

// #/petition/<caseId>
export async function petitionView(caseId, q = new URLSearchParams()) {
  render(view, h`<div class="card"><div class="skel"></div></div>`);
  const accountId = q.get('accountId') || '';
  const ctx = await api(`/api/case/${caseId}/petition${accountId ? `?accountId=${encodeURIComponent(accountId)}` : ''}`);
  ctx.accountId = ctx.authority?.id || '';
  const kind = ctx.classification.kind;
  render(view, h`<div class="crumbs no-print"><a href="#/foi/petition">מחולל עתירה</a> › <a href="#/case/${ctx.caseId}">#<span class="ltr">${ctx.caseNumber}</span></a></div>
    <div class="card no-print" data-form>
      <h1>עתירה: ${ctx.subject || ''}</h1>
      ${ctx.candidates.length > 1 ? h`<div class="field"><label for="p-acc">הבקשה נשלחה ל-${ctx.candidates.length} רשויות: נגד מי העתירה?</label>
        <select id="p-acc" data-acc><option value="">יש לבחור</option>${ctx.candidates.map((x) => h`<option value="${x.id}" ${selected(x.id === ctx.accountId)}>${x.name}</option>`)}</select></div>` : ''}
      <div class="small muted">${ctx.authority?.name || 'רשות לא ידועה'}${ctx.commissioners.length ? ` · ממונה: ${ctx.commissioners.map((x) => x.name).join(', ')}` : ''}</div>
      ${!ctx.guide ? h`<div class="note">המדריך לחופש המידע לא מחובר בשרת (FOI_GUIDE_TOKEN): הפרק המשפטי ייבנה בלי פסיקה.</div>` : ''}
      ${!ctx.llm ? h`<div class="note">ניסוח בעזרת מודל שפה כבוי כרגע: העובדות והמבחנים מהמדריך יוצגו כמו שהם, והיישום לעניין יישאר להשלמה.</div>` : ''}
      <div class="field"><label>סוג העתירה</label>
        ${ctx.kinds.map((k) => h`<label class="check"><input type="radio" name="kind" value="${k.key}" ${checked(k.key === kind)}> ${k.label}</label>`)}
        <div class="small muted">זוהה: ${ctx.classification.reason}</div></div>
      <div class="field" data-sections ${kind === 'no-answer' ? raw('hidden') : ''}><label>עילות הסירוב (סעיפי החוק)</label>
        ${ctx.sections.map((s) => h`<label class="check"><input type="checkbox" data-sec value="${s}" checked> <span class="ltr">${s}</span></label>`)}
        ${ctx.sections.length ? '' : h`<div class="small muted">לא נמצאו סעיפים במכתבי הרשות.</div>`}
        <input type="text" data-more placeholder="סעיפים נוספים, למשל 9(ב)(4), 9(א)(3)" dir="ltr"></div>
      <div class="field"><label for="p-court">בית המשפט</label>
        <select id="p-court" data-court>
          ${ctx.court.key ? '' : h`<option value="">יש לבחור</option>`}
          ${ctx.courtOptions.map((o) => h`<option value="${o.key}" ${selected(o.key === ctx.court.key)}>${o.court}</option>`)}
        </select>
        <div class="small ${ctx.court.sure ? 'muted' : ''}">${ctx.court.key ? `לפי ${ctx.court.sourceLabel}${ctx.court.place ? `: ${ctx.court.place}` : ''}` : ctx.court.sourceLabel}${ctx.court.note ? `. ${ctx.court.note}` : ''}</div>
        ${ctx.authority?.address ? h`<div class="small muted">כתובת הרשות: ${ctx.authority.address}</div>` : ''}</div>
      <div class="field"><label>תאריכים בתיק</label>
        <dl class="kv">${ctx.timeline.map((t) => h`<dt>${t.label}</dt><dd>${dateOnly(t.date)}</dd>`)}</dl></div>
      <div class="field"><label>החלטות שזוהו בהתכתבות</label>
        ${ctx.decisions?.length ? h`<ul class="decisions">${ctx.decisions.map((d) => h`<li><b>${dateOnly(d.date)}</b> · ${d.subject || ''}
          ${d.sections.length ? h` · <span class="ltr">${d.sections.join(', ')}</span>` : ''}
          ${d.files.map((f) => h`<div class="small"><a href="/api/file/cv/${f.versionId}" target="_blank" rel="noopener">${f.title}.pdf</a>${f.error ? h` <span class="bad">· לא נקרא: ${f.error}</span>` : f.sections.length ? h` · סעיפים: <span class="ltr">${f.sections.join(', ')}</span>` : ' · לא נמצאו בו סעיפי דחייה'}</div>`)}</li>`)}</ul>`
          : h`<div class="small muted">לא נמצא מייל החלטה מהרשות${ctx.decisionDate ? ` (בתיק רשום תאריך החלטה ${dateOnly(ctx.decisionDate)})` : ''}.</div>`}</div>
      <div class="field"><label for="p-notes">הערות לניסוח (לא חובה)</label>
        <textarea id="p-notes" rows="3" data-notes placeholder="למשל: הרשות מסרה חלק מהמידע; המידע המבוקש פורסם בעבר"></textarea></div>
      <div class="actions"><button data-go>יצירת טיוטה</button><span class="small muted" data-status></span></div>
      <div data-live></div>
    </div>
    <div data-out></div>`);
  $$('input[name=kind]', view).forEach((r) => r.addEventListener('change', () => {
    $('[data-sections]', view).hidden = r.value === 'no-answer' && r.checked;
  }));
  $('[data-acc]', view)?.addEventListener('change', (e) => { location.hash = `#/petition/${ctx.caseId}${e.target.value ? `?accountId=${e.target.value}` : ''}`; });
  $('[data-go]', view).addEventListener('click', () => generate(ctx));
}

async function generate(ctx, use = [], revise = null, saveGuidance = false) {
  const go = $('[data-go]', view);
  const statusEl = $('[data-status]', view);
  const kind = $('input[name=kind]:checked', view)?.value;
  const more = $('[data-more]', view).value.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
  const sections = kind === 'no-answer' ? [] : [...$$('[data-sec]:checked', view).map((i) => i.value), ...more];
  if (kind !== 'no-answer' && !sections.length) return toast('יש לציין לפחות סעיף אחד', true);
  const courtKey = $('[data-court]', view).value;
  if (!courtKey) return toast('יש לבחור בית משפט', true);
  if (ctx.candidates.length > 1 && !ctx.accountId) return toast('יש לבחור את הרשות', true);
  go.disabled = true;
  try {
    const { job } = await api(`/api/case/${ctx.caseId}/petition`, { method: 'POST', body: { kind, sections, courtKey, use, revise, saveGuidance, accountId: ctx.accountId || null, notes: $('[data-notes]', view).value } });
    let j;
    do {
      await new Promise((r) => setTimeout(r, 3000));
      j = await poll(job, j);
      statusEl.textContent = `בונה… ${j.seconds} שניות`;
      render($('[data-live]', view), buildLog(j.stages));
    } while (j.status === 'running');
    if (j.status === 'error') throw new Error(j.error);
    statusEl.textContent = '';
    render($('[data-live]', view), '');
    show(j.draft, ctx);
  } catch (e) {
    statusEl.textContent = '';
    toast(e.message, true);
  } finally {
    go.disabled = false;
  }
}

// ---------- the document ----------

// annex letters as src/petdoc.js numbers them: א … ט, י, יא … (טו, טז)
const UNITS = ['', 'א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ז', 'ח', 'ט'];
const TENS = ['', 'י', 'כ', 'ל', 'מ', 'נ', 'ס', 'ע', 'פ', 'צ'];
const hebNum = (n) => (n === 15 ? 'טו' : n === 16 ? 'טז' : `${TENS[Math.floor(n / 10) % 10]}${UNITS[n % 10]}`);

// text parts from the server (src/template.js): strings, { b } bold, { ph } a place to fill in
const parts = (t) => (t || []).map((x) => (typeof x === 'string' ? x : x?.b ? h`<b>${x.b}</b>` : x?.ph ? h`<span class="ph">[${x.ph}]</span>` : ''));
const line = (t) => (Array.isArray(t) ? parts(t) : t && typeof t === 'object' ? parts([t]) : t);

export function petitionHtml(d) {
  const doc = d.doc;
  const c = doc.cover;
  let n = 0;
  return h`<article class="petition" dir="rtl" lang="he">
    <div class="file" data-k="file">${line(c.file)}</div>
    <div class="court">${c.court.map((x) => h`<div data-k="court">${line(x)}</div>`)}
      ${c.deadline ? h`<div>המועד האחרון להגשת עתירה: ${c.deadline}</div>` : h`<div>המועד האחרון להגשת עתירה: <span class="ph">[מועד]</span></div>`}
      ${c.decision ? h`<div>המועד שבו ניתנה ההחלטה מושא העתירה: ${c.decision}</div>` : ''}</div>
    <table class="parties">
      <tr><td>העותר:</td><td>${c.petitioner.map((x) => h`<div data-k="pet">${line(x)}</div>`)}</td></tr>
      <tr><td></td><td class="neged">נגד</td></tr>
      <tr><td>המשיבים:</td><td>${c.respondents.map((x, i) => h`<div data-k="resp">${i + 1}. ${line(x)}</div>`)}${c.respondentLines.map((x) => h`<div data-k="rline">${x}</div>`)}</td></tr>
    </table>
    <h1>עתירה מנהלית</h1>
    <div class="law">על פי חוק חופש המידע, תשנ"ח-1998</div>
    ${doc.blocks.map((b) => (b.h ? h`<h2 data-b="h">${b.h}</h2>` : b.sub ? h`<h3 data-b="sub">${parts(b.sub)}</h3>`
      : b.lead ? h`<p class="lead" data-b="lead">${parts(b.lead)}</p>` : h`<p class="num" data-b="p"><span class="n" contenteditable="false">${++n}.</span> ${parts(b.p)}</p>`))}
    <div class="sign"><div></div><div>_________<br>${doc.signature}</div></div>
    <section class="page"><h2 class="center">תצהיר</h2>
      ${doc.affidavit.lines.map((x) => h`<p>${x}</p>`)}
      <ol>${doc.affidavit.items.map((x) => h`<li>${x}</li>`)}</ol>
      <div class="sign"><div></div><div>_______________</div></div>
      <h3 class="center">אימות</h3><p>${doc.affidavit.verification}</p><div class="sign"><div></div><div>_______________</div></div></section>
    <section class="page"><h2 class="center">רשימת נספחים</h2>
      ${doc.annexes.map((x, i) => h`<div>נספח ${hebNum(i + 1)}' - ${x.title}</div>`)}</section>
  </article>`;
}

const OUTCOME = { rejected: 'בית המשפט הורה לגלות', accepted: 'בית המשפט קיבל את הסייג', mixed: 'הכרעה מעורבת' };

// the guide's items, by ground: only those the user ticks go into the document, as sentences under their ground
function picker(d) {
  if (!d.material?.length) return '';
  const used = new Set(d.used || []);
  const groups = [...new Set(d.material.map((m) => m.section || ''))];
  return h`<div class="card no-print"><h2>חומר מהמדריך לחופש המידע</h2>
    <p class="small muted">${d.generated ? 'המודל סימן את מה שמצא רלוונטי, והטיוטה נכתבה רק עם הפריטים המסומנים.' : 'שום דבר מהמדריך לא נכנס לעתירה מעצמו.'} אפשר לשנות את הסימון (Shift + קליק מסמן טווח) וללחוץ "עדכון הטיוטה". פסיקה שבה בית המשפט קיבל את הסייג פועלת בדרך כלל נגד העותר.</p>
    ${groups.map((g) => h`${g ? h`<h3>סעיף <span class="ltr">${g}</span></h3>` : ''}
      ${d.material.filter((m) => (m.section || '') === g).map((m) => h`<label class="check pick"><input type="checkbox" data-use="${m.id}" ${checked(used.has(m.id))}>
        <span><b>${m.kind === 'rule' ? 'כלל' : 'פסק דין'}</b>${m.outcome && OUTCOME[m.outcome] ? h` · <span class="${m.outcome === 'accepted' ? 'bad' : ''}">${OUTCOME[m.outcome]}</span>` : ''}: ${m.text.length > 420 ? `${m.text.slice(0, 420)}…` : m.text}
        ${m.rulings?.length ? h`<span class="small muted"> (${m.rulings.map((r) => r.text).join('; ')})</span>` : ''}</span></label>`)}`)}
    <div class="actions"><button data-regen>עדכון הטיוטה</button></div></div>`;
}

const STATUS = { pending: 'ממתין', running: 'רץ…', done: 'הושלם', failed: 'נכשל', skipped: 'דולג' };

// The build log: one row per stage of the pipeline, with how it ran and how long it took; once the draft is done each
// row opens to show what the stage was given (the prompt) and what it produced.
function buildLog(stages = [], full = false) {
  if (!stages?.length) return '';
  const t = spendOf(stages);
  return h`${t ? h`<div class="small muted">סה"כ: ${tokens(t.usage)}${t.cost ? ` · ${shekels(t.cost.ils)}` : ''}</div>` : ''}<ol class="build-log">${stages.map((s) => h`<li class="${s.status}">
    ${full && (s.prompt || s.output || s.error) ? h`<details><summary>${row(s)}</summary>
      ${s.error ? h`<div class="note bad">${s.error}</div>` : ''}
      ${s.output ? h`<div class="small muted">תוצר</div><pre class="plain ltr-json">${JSON.stringify(s.output, null, 2)}</pre>` : ''}
      ${s.prompt ? h`<div class="small muted">מה נשלח למודל</div><pre class="plain">${s.prompt}</pre>` : ''}</details>` : row(s)}</li>`)}</ol>`;
}
// tokens and cost: "12,345 טוקנים (מתוכם 3,000 חשיבה)", "₪0.42"
const num = (n) => Number(n || 0).toLocaleString('he-IL');
const tokens = (u) => `${num(u.input + u.output + (u.thinking || 0))} טוקנים (${num(u.input)} קלט, ${num(u.output + (u.thinking || 0))} פלט${u.thinking ? `, מתוכם ${num(u.thinking)} חשיבה` : ''})`;
const shekels = (n) => `₪${Number(n || 0).toFixed(2)}`;
function spendOf(stages) {
  let usage = null; let ils = 0; let priced = true;
  for (const s of stages) {
    if (!s.usage) continue;
    usage = { input: (usage?.input || 0) + s.usage.input, output: (usage?.output || 0) + s.usage.output, thinking: (usage?.thinking || 0) + (s.usage.thinking || 0) };
    if (s.cost) ils += s.cost.ils; else priced = false;
  }
  return usage && { usage, cost: priced ? { ils } : null };
}
const row = (s) => h`<b>${s.title}</b> · ${STATUS[s.status] || s.status}${s.via ? ` · ${s.via}` : ''}${s.model ? h` · <span class="ltr">${s.model}</span>` : ''}${s.ms != null ? ` · ${Math.round(s.ms / 100) / 10} שנ'` : ''}${s.usage ? ` · ${tokens(s.usage)}` : ''}${s.cost ? ` · ${shekels(s.cost.ils)}` : ''}${s.note ? ` · ${s.note}` : ''}${s.error && !s.prompt ? ` · ${s.error}` : ''}`;

// a revision round: the user's comments on this draft go back to the model with it; a comment can also become a
// standing rule for every petition (admins)
function reviser(d) {
  if (!d.generated) return '';
  return h`<div class="card no-print"><h2>תיקון הטיוטה</h2>
    <p class="small muted">כתבו מה לא טוב ומה צריך להיות במקום. המודל יקבל את הטיוטה הזו עם ההערות ויחזיר טיוטה מתוקנת.</p>
    <textarea data-comments rows="5" placeholder="למשל: היישום כללי מדי, צריך להתייחס לכך שהנילון הוא גוף חיצוני ולצטט את נימוק הרשות"></textarea>
    ${session.me?.admin ? h`<label class="check"><input type="checkbox" data-keep> לשמור את ההערה גם כהנחיה קבועה לכל העתירות הבאות</label>` : ''}
    <div class="actions"><button data-revise>תיקון לפי ההערות</button></div></div>`;
}

function show(d, ctx) {
  const out = $('[data-out]', view);
  render(out, h`
    <div class="card no-print">
      ${d.warnings.length ? h`<div class="note bad"><b>לבדיקה לפני שימוש:</b><ul>${d.warnings.map((w) => h`<li>${w}</li>`)}</ul></div>` : ''}
      <div class="actions"><button data-print>הדפסה / PDF</button><button class="ghost" data-word>הורדה כ-Word</button><span class="small muted">הטקסט ניתן לעריכה כאן לפני ההדפסה</span></div>
    </div>
    <div class="card no-print"><h2>לוג הבנייה</h2>${buildLog(d.stages, true)}</div>
    ${reviser(d)}
    ${picker(d)}
    ${d.runId ? h`<div class="card no-print"><h2>שמירה, סיום ונספחים</h2>
      <p class="small muted">הטיוטה נשמרה. אפשר לערוך את הטקסט כאן ולשמור, או לפתוח אותה כגרסה שמורה ולהמשיך משם (גם דרך ה-MCP).</p>
      <div class="actions"><button data-save>שמירת העריכה</button><a class="button ghost" href="#/petition-run/${d.runId}">פתיחה כגרסה שמורה, סיום ונספחים</a></div></div>` : ''}
    <div class="print-doc" contenteditable="true" spellcheck="false" data-doc>${petitionHtml(d)}</div>`);
  $('[data-save]', out)?.addEventListener('click', () => saveDoc(d.runId, $('[data-doc]', out)));
  $('[data-print]', out).addEventListener('click', () => window.print());
  $('[data-word]', out).addEventListener('click', () => downloadWord($('[data-doc]', out).innerHTML, `עתירה ${d.caseNumber}.doc`));
  $('[data-regen]', out)?.addEventListener('click', () => generate(ctx, $$('[data-use]:checked', out).map((i) => i.dataset.use)));
  $('[data-revise]', out)?.addEventListener('click', () => {
    const comments = $('[data-comments]', out).value.trim();
    if (!comments) return toast('לא נכתבו הערות', true);
    generate(ctx, d.used || [], { previous: d.stageOutputs, comments }, !!$('[data-keep]', out)?.checked);
  });
  // shift-click sets every box between the last one clicked and this one to this one's state
  const boxes = $$('[data-use]', out);
  let last = null;
  boxes.forEach((box, i) => box.addEventListener('click', (e) => {
    if (e.shiftKey && last !== null && last !== i) {
      const [a, b] = [Math.min(last, i), Math.max(last, i)];
      for (let k = a; k <= b; k++) boxes[k].checked = box.checked;
    }
    last = i;
  }));
  out.scrollIntoView({ behavior: 'smooth' });
}

// ---------- a saved petition: edits, final, annexes ----------

// The page back into the document: every element the text was rendered from carries data-b (a block) or data-k (a
// cover line); a paragraph the user added by pressing Enter inside one is a copy of it, so it carries the same mark.
function partsOf(el) {
  const out = [];
  const walk = (node) => {
    for (const n of node.childNodes) {
      if (n.nodeType === 3) out.push(n.textContent);
      else if (n.nodeType !== 1 || n.classList.contains('n')) continue;
      else if (n.tagName === 'B' || n.tagName === 'STRONG') out.push({ b: n.textContent });
      else if (n.classList.contains('ph')) out.push({ ph: n.textContent.replace(/^\[|\]$/g, '') });
      else if (n.tagName === 'BR') out.push(' ');
      else walk(n);
    }
  };
  walk(el);
  // neighbouring strings joined, edges trimmed
  const joined = [];
  for (const x of out) {
    if (typeof x === 'string' && typeof joined.at(-1) === 'string') joined[joined.length - 1] += x;
    else joined.push(x);
  }
  if (typeof joined[0] === 'string') joined[0] = joined[0].replace(/^\s+/, '');
  if (typeof joined.at(-1) === 'string') joined[joined.length - 1] = joined.at(-1).replace(/\s+$/, '');
  return joined.filter((x) => x !== '');
}
const textOf = (el) => el.textContent.replace(/\s+/g, ' ').trim();
function readDoc(root) {
  const cover = {
    file: partsOf($('[data-k=file]', root)),
    court: $$('[data-k=court]', root).map(textOf),
    petitioner: $$('[data-k=pet]', root).map(partsOf),
    respondents: $$('[data-k=resp]', root).map((el) => { const p = partsOf(el); if (typeof p[0] === 'string') p[0] = p[0].replace(/^\d+\.\s*/, ''); return p.filter((x) => x !== ''); }),
    respondentLines: $$('[data-k=rline]', root).map(textOf),
  };
  const blocks = [];
  for (const el of $$('[data-b]', root)) {
    const b = el.dataset.b;
    if (!textOf(el).replace(/^\d+\.\s*$/, '')) continue; // an emptied paragraph is a deleted one
    if (b === 'h') blocks.push({ h: textOf(el) });
    else if (b === 'sub') blocks.push({ sub: partsOf(el) });
    else if (b === 'lead') blocks.push({ lead: partsOf(el) });
    else blocks.push({ p: partsOf(el) });
  }
  return { cover, blocks };
}

async function saveDoc(runId, root, quiet = false) {
  const cur = await api(`/api/petition-runs/${runId}?doc=1`);
  const doc = { ...cur.doc, ...readDoc(root) };
  doc.cover = { ...cur.doc.cover, ...doc.cover };
  const r = await api(`/api/petition-runs/${runId}/doc`, { method: 'PUT', body: { doc } });
  if (!quiet) toast('העריכה נשמרה');
  return r;
}

const SOURCE_LABEL = { request: 'נוסח הבקשה (הקובץ או הטקסט)', correspondence: 'כל ההתכתבות בתיק', none: 'יצורף ידנית' };
const sourceValue = (s = {}) => (s.type === 'email' ? `email:${s.emailId}` : s.type === 'file' ? `file:${s.kind || 'cv'}:${s.fileId}` : s.type || 'none');
const sourceOf = (v, files) => {
  const [type, a, b] = String(v).split(':');
  if (type === 'email') return { type, emailId: a };
  if (type === 'file') return { type, kind: a, fileId: b, name: files.find((f) => f.versionId === b)?.title || '' };
  return { type };
};

// the annexes of a final petition: titles, where each document comes from, new ones, the PDF
function annexCard(run, detail) {
  const mails = [...(detail.emails || [])].sort((x, y) => String(x.MessageDate).localeCompare(String(y.MessageDate)));
  const files = detail.files || [];
  const options = (cur) => h`
    ${Object.entries(SOURCE_LABEL).map(([v, l]) => h`<option value="${v}" ${selected(cur === v)}>${l}</option>`)}
    <optgroup label="מייל מהתיק (עם הקבצים שצורפו אליו)">${mails.map((e) => h`<option value="email:${e.Id}" ${selected(cur === `email:${e.Id}`)}>${dateOnly(String(e.MessageDate || "").slice(0, 10))} · ${e.Incoming ? 'מהרשות' : 'מאיתנו'} · ${(e.Subject || '').slice(0, 60)}</option>`)}</optgroup>
    <optgroup label="קובץ מהתיק">${files.map((f) => h`<option value="file:cv:${f.versionId}" ${selected(cur === `file:cv:${f.versionId}`)}>${f.title}${f.extension ? `.${f.extension}` : ''}</option>`)}</optgroup>`;
  return h`<div class="card no-print" data-annexes><h2>נספחים</h2>
    <p class="small muted">הסדר והאותיות נקבעים לפי סדר האזכור בעתירה. לכל נספח בוחרים מאיפה המסמך: מייל מהתיק (עם הקבצים שלו), קובץ מהתיק, או קובץ חדש שמעלים לתיק. נספח חדש מוסיפים בטקסט כך: {נספח: כותרת} ומסמנים שוב כסופית, או כאן בכפתור.</p>
    <table class="annex-table">${run.annexes.map((a) => h`<tr data-id="${a.id}"><td><b>נספח ${a.letter}</b></td>
      <td><input type="text" data-title value="${a.title}"></td><td><select data-src>${options(sourceValue(a.source))}</select></td>
      <td><label class="check"><input type="checkbox" data-remove> הסרה</label></td></tr>`)}
      <tr data-new hidden><td><b>חדש</b></td><td><input type="text" data-title placeholder="כותרת הנספח"></td><td><select data-src>${options('none')}</select></td><td></td></tr></table>
    <div class="actions"><button class="ghost" data-add>הוספת נספח</button>
      <label class="ghost upload"><input type="file" data-up accept=".pdf,.png,.jpg,.jpeg"> <span class="small muted">העלאת קובץ לתיק כנספח חדש</span></label>
      <button data-save-annexes>שמירת הנספחים</button><button data-pdf>הורדת קובץ הנספחים (PDF)</button></div></div>`;
}

// #/petition-run/<runId>: a saved petition, to edit, revise, mark final and make its annexes
export async function petitionRunView(runId) {
  render(view, h`<div class="card"><div class="skel"></div></div>`);
  const run = await api(`/api/petition-runs/${runId}?doc=1`);
  if (!run.doc) return render(view, h`<div class="card"><p>לגרסה זו לא נשמר מסמך (נבנתה לפני שנשמרו מסמכים). יש לבנות את העתירה מחדש.</p></div>`);
  const final = run.status === 'final';
  const detail = final ? await api(`/api/case/${run.caseId}`).catch(() => ({ emails: [], files: [] })) : null;
  render(view, h`<div class="crumbs no-print"><a href="#/foi/petition">מחולל עתירה</a> › <a href="#/petition/${run.caseId}">#<span class="ltr">${run.caseNumber || ''}</span></a> › גרסה שמורה</div>
    <div class="card no-print"><h1>עתירה ${run.caseNumber || ''} · ${final ? 'סופית' : 'טיוטה'}</h1>
      ${run.warnings?.length ? h`<div class="note bad"><b>לבדיקה:</b><ul>${run.warnings.map((w) => h`<li>${w}</li>`)}</ul></div>` : ''}
      <div class="actions"><button data-save>שמירת העריכה</button><button data-final>${final ? 'מספור הנספחים מחדש' : 'סימון כסופית ומספור הנספחים'}</button>
        <button class="ghost" data-print>הדפסה / PDF</button><button class="ghost" data-word>הורדה כ-Word</button></div>
      <p class="small muted">${final ? 'הנספחים ממוספרים לפי סדר האזכור בעתירה. עריכה של הטקסט מחזירה את העתירה לטיוטה עד לסימון הבא.' : 'ערכו את הטקסט ישירות במסמך. סימון כסופית שומר את העריכה, ממספר את הנספחים לפי סדר האזכור ומעדכן כל הפניה אליהם.'}</p></div>
    <div class="card no-print"><h2>תיקון בעזרת המודל</h2><p class="small muted">ההערות נשלחות עם התוצרים של כל שלב, ונבנית גרסה חדשה.</p>
      <textarea data-comments rows="4"></textarea>${session.me?.admin ? h`<label class="check"><input type="checkbox" data-keep> לשמור גם כהנחיה קבועה</label>` : ''}
      <div class="actions"><button data-revise>תיקון לפי ההערות</button><span class="small muted" data-status></span></div><div data-live></div></div>
    ${final ? annexCard(run, detail) : ''}
    <div class="print-doc" contenteditable="true" spellcheck="false" data-doc>${petitionHtml(run)}</div>`);
  const docEl = $('[data-doc]', view);
  $('[data-print]', view).addEventListener('click', () => window.print());
  $('[data-word]', view).addEventListener('click', () => downloadWord(docEl.innerHTML, `עתירה ${run.caseNumber}.doc`));
  $('[data-save]', view).addEventListener('click', () => saveDoc(runId, docEl).then(() => petitionRunView(runId)).catch((e) => toast(e.message, true)));
  $('[data-final]', view).addEventListener('click', async () => {
    try {
      await saveDoc(runId, docEl, true);
      const r = await api(`/api/petition-runs/${runId}/final`, { method: 'POST', body: {} });
      toast(r.warnings.length ? `סומנה כסופית. ${r.warnings.join('; ')}` : 'סומנה כסופית והנספחים מוספרו', !!r.warnings.length);
      petitionRunView(runId);
    } catch (e) { toast(e.message, true); }
  });
  $('[data-revise]', view).addEventListener('click', async () => {
    const comments = $('[data-comments]', view).value.trim();
    if (!comments) return toast('לא נכתבו הערות', true);
    try {
      const { job } = await api(`/api/petition-runs/${runId}/revise`, { method: 'POST', body: { comments, saveGuidance: !!$('[data-keep]', view)?.checked } });
      let j;
      do {
        await new Promise((r) => setTimeout(r, 3000));
        j = await poll(job, j);
        $('[data-status]', view).textContent = `בונה… ${j.seconds} שניות`;
        render($('[data-live]', view), buildLog(j.stages));
      } while (j.status === 'running');
      if (j.status === 'error') throw new Error(j.error);
      if (!j.draft.runId) throw new Error('הטיוטה נבנתה אך לא נשמרה. נסו שוב.');
      location.hash = `#/petition-run/${j.draft.runId}`;
    } catch (e) { toast(e.message, true); }
  });
  const card = $('[data-annexes]', view);
  if (!card) return;
  const collect = () => [
    ...$$('tr[data-id]', card).map((tr) => ({ id: tr.dataset.id, title: $('[data-title]', tr).value.trim(), source: sourceOf($('[data-src]', tr).value, detail.files || []), remove: $('[data-remove]', tr).checked })),
    ...$$('tr[data-new]:not([hidden])', card).filter((tr) => $('[data-title]', tr).value.trim())
      .map((tr) => ({ title: $('[data-title]', tr).value.trim(), source: sourceOf($('[data-src]', tr).value, detail.files || []) })),
  ];
  const saveAnnexes = async () => {
    const r = await api(`/api/petition-runs/${runId}/annexes`, { method: 'PUT', body: { annexes: collect() } });
    if (r.warnings?.length) toast(r.warnings.join('; '), true); else toast('הנספחים נשמרו');
  };
  $('[data-add]', card).addEventListener('click', () => {
    const tpl = $('tr[data-new]', card);
    const tr = tpl.cloneNode(true);
    tr.hidden = false;
    tpl.before(tr);
    $('[data-title]', tr).focus();
  });
  $('[data-save-annexes]', card).addEventListener('click', () => saveAnnexes().then(() => petitionRunView(runId)).catch((e) => toast(e.message, true)));
  $('[data-up]', card).addEventListener('change', async (ev) => {
    const f = ev.target.files[0];
    if (!f) return;
    try {
      const up = await api(`/api/case/${detail.rootId || run.caseId}/upload`, { method: 'POST', body: f, headers: { 'X-Filename': encodeURIComponent(f.name), 'Content-Type': 'application/octet-stream' } });
      await api(`/api/petition-runs/${runId}/annexes`, { method: 'PUT', body: { annexes: [...collect(), { title: up.title, source: { type: 'file', kind: 'cv', fileId: up.versionId, name: f.name } }] } });
      toast('הקובץ הועלה לתיק ונוסף כנספח. יש להוסיף לו הפניה בעתירה.');
      petitionRunView(runId);
    } catch (e) { toast(e.message, true); }
  });
  $('[data-pdf]', card).addEventListener('click', async (ev) => {
    const btn = ev.currentTarget;
    btn.disabled = true;
    const old = btn.textContent;
    btn.textContent = 'בונה את קובץ הנספחים…';
    try {
      await saveAnnexes();
      const res = await fetch(`/api/petition-runs/${runId}/annexes.pdf`, { credentials: 'same-origin' });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `שגיאה ${res.status}`);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(await res.blob());
      a.download = `נספחים ${run.caseNumber || ''}.pdf`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    } catch (e) { toast(e.message, true); } finally { btn.disabled = false; btn.textContent = old; }
  });
}

// Word opens an HTML file saved as .doc, keeping the right-to-left direction and the styles below. Hebrew text takes
// its font from Word's complex-script setting (mso-bidi-font-family), and headings from Word's own heading styles, which
// default to Arial: every element names David for all of them.
const DAVID = "font-family:David,'Times New Roman',serif;mso-ascii-font-family:David;mso-hansi-font-family:David;mso-bidi-font-family:David";
const WORD_CSS = `body{direction:rtl;${DAVID};font-size:12pt;line-height:1.6}
p,div,td,span,b,h1,h2,h3{${DAVID}}
h1{text-align:center;font-size:16pt;mso-bidi-font-size:16pt;text-decoration:underline}h2{font-size:12pt;mso-bidi-font-size:12pt;text-decoration:underline}h3{font-size:12pt;mso-bidi-font-size:12pt}
.court{text-align:right}.law{text-align:center;font-weight:bold}.center{text-align:center}.page{page-break-before:always}.file{text-align:left}.parties td{vertical-align:top;padding:2pt 6pt}.neged{text-align:center}
p.num{text-align:justify}.sign{margin-top:24pt;display:flex;justify-content:space-between}.ph{background:#ffff99}`;
function downloadWord(inner, name) {
  const doc = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" lang="he" dir="rtl">
<head><meta charset="utf-8"><title>${name}</title><style>${WORD_CSS}</style></head><body dir="rtl">${inner}</body></html>`;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿', doc], { type: 'application/msword' }));
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
