// The petition as a document the user (in the app) or a model (over MCP) edits after it was built, and the annex
// numbering done when the user marks it final. A document is template.js's shape: { cover, blocks, signature,
// affidavit, annexes }; a block is { h } a heading, { sub } a sub-heading, { lead } the opening, { p } a numbered paragraph,
// and text is a list of parts: a string, { b } bold (a case name), { ph } a place to fill in.
//
// Text crosses the edge as markup: **bold** and [[to fill in]]. An annex is referred to as "נספח א'" (any prefix:
// כנספח, בנספח, לנספח; "נספחים ג' ו-ד'"); a new one is written {נספח: its title} and becomes one on numbering.

// ---------- markup ----------

export const toMarkup = (parts = []) => (Array.isArray(parts) ? parts : [parts]).map((x) => (typeof x === 'string' ? x
  : x?.b != null ? `**${x.b}**` : x?.ph != null ? `[[${x.ph}]]` : '')).join('');

export function fromMarkup(text) {
  const out = [];
  const re = /\*\*([^*]+)\*\*|\[\[([^\]]+)\]\]/g;
  let last = 0;
  let m;
  const s = String(text ?? '');
  while ((m = re.exec(s))) {
    if (m.index > last) out.push(s.slice(last, m.index));
    out.push(m[1] != null ? { b: m[1] } : { ph: m[2] });
    last = re.lastIndex;
  }
  if (last < s.length) out.push(s.slice(last));
  return out.length ? out : [''];
}

// the body as numbered lines, the numbers the petition prints ("12. …"), headings marked == and --
export function bodyText(doc) {
  let n = 0;
  return doc.blocks.map((b) => (b.h ? `== ${b.h} ==` : b.sub ? `-- ${toMarkup(b.sub)} --` : b.lead ? toMarkup(b.lead) : `${++n}. ${toMarkup(b.p)}`)).join('\n');
}

// block index of numbered paragraph n (1-based), or -1
function blockOf(doc, n) {
  let k = 0;
  for (let i = 0; i < doc.blocks.length; i++) if (doc.blocks[i].p && ++k === n) return i;
  return -1;
}

// ---------- edits ----------

// ops: { op: 'replace', n, text } a numbered paragraph's text; { op: 'insert_after', n, text, kind? } a new paragraph
// (kind: 'p' numbered, 'sub' a sub-heading, 'h' a heading; n = 0 puts it before the first numbered paragraph);
// { op: 'delete', n }; { op: 'replace_text', from, to } every occurrence, in the body and the cover.
// Numbers refer to the document as it was before the edits, so a list of edits reads like a list of comments.
export function applyEdits(docIn, edits = []) {
  const doc = structuredClone(docIn);
  const at = new Map(); // original paragraph number → its block object (stable while blocks move)
  doc.blocks.forEach((b) => { if (b.p) at.set(at.size + 1, b); });
  const errors = [];
  const applied = [];
  for (const [i, e] of edits.entries()) {
    const where = (n) => (n === 0 ? null : at.get(Number(n)));
    if (e?.op === 'replace') {
      const b = where(e.n);
      if (!b) { errors.push(`עריכה ${i + 1}: אין פסקה ${e.n}`); continue; }
      b.p = fromMarkup(e.text);
      applied.push(`פסקה ${e.n} הוחלפה`);
    } else if (e?.op === 'delete') {
      const b = where(e.n);
      const k = doc.blocks.indexOf(b);
      if (!b || k < 0) { errors.push(`עריכה ${i + 1}: אין פסקה ${e.n}`); continue; }
      doc.blocks.splice(k, 1);
      applied.push(`פסקה ${e.n} נמחקה`);
    } else if (e?.op === 'insert_after') {
      const kind = ['h', 'sub', 'p'].includes(e.kind) ? e.kind : 'p';
      const block = kind === 'h' ? { h: String(e.text || '') } : kind === 'sub' ? { sub: fromMarkup(e.text) } : { p: fromMarkup(e.text) };
      let k;
      if (Number(e.n) === 0) k = Math.max(0, doc.blocks.findIndex((b) => b.p));
      else {
        const b = where(e.n);
        if (!b) { errors.push(`עריכה ${i + 1}: אין פסקה ${e.n}`); continue; }
        k = doc.blocks.indexOf(b) + 1;
      }
      doc.blocks.splice(k, 0, block);
      applied.push(`נוספה ${kind === 'p' ? 'פסקה' : 'כותרת'} אחרי פסקה ${e.n}`);
    } else if (e?.op === 'replace_text') {
      const from = String(e.from || '');
      if (!from) { errors.push(`עריכה ${i + 1}: חסר טקסט להחלפה`); continue; }
      const count = replaceEverywhere(doc, from, String(e.to ?? ''));
      if (count) applied.push(`"${from}" הוחלף ${count} פעמים`);
      else errors.push(`עריכה ${i + 1}: "${from}" לא נמצא`);
    } else errors.push(`עריכה ${i + 1}: פעולה לא מוכרת (${e?.op})`);
  }
  return { doc, applied, errors };
}

// a plain replace in every string of the document: body parts, headings, cover lines, the annex titles
function replaceEverywhere(doc, from, to) {
  let count = 0;
  const rep = (s) => {
    if (typeof s !== 'string' || !s.includes(from)) return s;
    count += s.split(from).length - 1;
    return s.split(from).join(to);
  };
  const parts = (list) => (Array.isArray(list) ? list.map((x) => (typeof x === 'string' ? rep(x)
    : x?.b != null ? { b: rep(x.b) } : x?.ph != null ? { ph: rep(x.ph) } : x)) : typeof list === 'string' ? rep(list) : list);
  for (const b of doc.blocks) {
    if (b.h) b.h = rep(b.h);
    for (const k of ['sub', 'lead', 'p']) if (b[k]) b[k] = parts(b[k]);
  }
  const c = doc.cover;
  if (c) {
    c.file = parts(c.file);
    c.court = (c.court || []).map(parts);
    c.petitioner = (c.petitioner || []).map(parts);
    c.respondents = (c.respondents || []).map(parts);
    c.respondentLines = (c.respondentLines || []).map(rep);
  }
  doc.signature = rep(doc.signature);
  for (const a of doc.annexes || []) a.title = rep(a.title);
  return count;
}

// ---------- annexes ----------

// Hebrew numbering of annexes: א … ט, י, יא … יט (טו, טז), כ, כא …
const UNITS = ['', 'א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ז', 'ח', 'ט'];
const TENS = ['', 'י', 'כ', 'ל', 'מ', 'נ', 'ס', 'ע', 'פ', 'צ'];
export function hebNum(n) {
  if (n === 15) return 'טו';
  if (n === 16) return 'טז';
  return `${TENS[Math.floor(n / 10) % 10]}${UNITS[n % 10]}`;
}

// "נספח א'", "כנספח ב'", "נספחים ג' ו-ד'", "נספחים ה'-ז'", and a new annex "{נספח: title}"
const REF = /נספח(?:ים)?\s+[א-ת]{1,2}['׳](?:\s*(?:,|ו-?|-|–)\s*[א-ת]{1,2}['׳])*/g;
const LETTER = /([א-ת]{1,2})(['׳])/g;
const NEW = /\{\s*נספח\s*:\s*([^}]+)\}/g;

// Number the annexes by the order they first appear in the text, rewrite every reference, and turn each {נספח: title}
// into a new annex. Annexes never mentioned keep their place after the mentioned ones, with a warning.
export function renumber(docIn) {
  const doc = structuredClone(docIn);
  const annexes = (doc.annexes || []).map((a, i) => ({ ...a, id: a.id || `a${i + 1}`, source: a.source || { type: 'none' } }));
  const byOldLetter = new Map(annexes.map((a, i) => [hebNum(i + 1), a.id]));
  let made = annexes.reduce((m, a) => Math.max(m, Number(String(a.id).replace(/\D/g, '')) || 0), 0);
  const order = [];
  const seen = (id) => { if (!order.includes(id)) order.push(id); };
  const unknown = new Set();

  // pass 1, in reading order: find references and new annexes; each string is rewritten in pass 2 through a closure
  const visit = (s) => {
    if (typeof s !== 'string') return s;
    const withNew = s.replace(NEW, (m, title) => {
      const id = `a${++made}`;
      annexes.push({ id, title: title.trim(), source: { type: 'none' } });
      return `\u0000${id}\u0000`;
    });
    // references in their order of appearance (a token from a new annex sits where it was written)
    for (const m of withNew.matchAll(new RegExp(`${REF.source}|\\u0000(a\\d+)\\u0000`, 'g'))) {
      if (m[1]) { seen(m[1]); continue; } // a new one, counted where it was written
      for (const l of m[0].matchAll(LETTER)) {
        const id = byOldLetter.get(l[1]);
        if (id) seen(id); else unknown.add(l[1]);
      }
    }
    return withNew;
  };
  const walk = (parts) => (Array.isArray(parts) ? parts.map((x) => (typeof x === 'string' ? visit(x) : x?.b != null ? { b: visit(x.b) } : x)) : visit(parts));
  for (const b of doc.blocks) {
    if (b.h) b.h = visit(b.h);
    for (const k of ['sub', 'lead', 'p']) if (b[k]) b[k] = walk(b[k]);
  }

  for (const a of annexes) if (!order.includes(a.id)) order.push(a.id);
  const letterOf = new Map(order.map((id, i) => [id, hebNum(i + 1)]));
  const write = (s) => (typeof s !== 'string' ? s : s
    .replace(REF, (m) => m.replace(LETTER, (x, l, q) => (byOldLetter.has(l) ? `${letterOf.get(byOldLetter.get(l))}${q}` : x)))
    .replace(/\u0000(a\d+)\u0000/g, (m, id) => `נספח ${letterOf.get(id)}'`));
  const rewrite = (parts) => (Array.isArray(parts) ? parts.map((x) => (typeof x === 'string' ? write(x) : x?.b != null ? { b: write(x.b) } : x)) : write(parts));
  for (const b of doc.blocks) {
    if (b.h) b.h = write(b.h);
    for (const k of ['sub', 'lead', 'p']) if (b[k]) b[k] = rewrite(b[k]);
  }

  doc.annexes = order.map((id) => annexes.find((a) => a.id === id));
  const mentioned = new Set();
  for (const b of doc.blocks) for (const k of ['h', 'sub', 'lead', 'p']) {
    const t = typeof b[k] === 'string' ? b[k] : Array.isArray(b[k]) ? b[k].map((x) => (typeof x === 'string' ? x : x?.b || '')).join('') : '';
    for (const m of t.matchAll(REF)) for (const l of m[0].matchAll(LETTER)) mentioned.add(l[1]);
  }
  const warnings = [];
  doc.annexes.forEach((a, i) => {
    if (!mentioned.has(hebNum(i + 1))) warnings.push(`נספח ${hebNum(i + 1)}' (${a.title}) אינו מוזכר בגוף העתירה`);
    if (a.source?.type === 'none') warnings.push(`לנספח ${hebNum(i + 1)}' (${a.title}) לא נבחר מסמך`);
  });
  for (const l of unknown) warnings.push(`בגוף העתירה יש הפניה לנספח ${l}' שאינו ברשימה`);
  return { doc, warnings };
}
