// Benchmark: a petition the user filed, broken into what a draft should contain (bench/cases/<id>.json, local only),
// scored against a saved petition run (petition_runs: GET /api/petition-runs/:id?prompts=1, or the MCP tool petition_run).
//
//   node bench/score.js bench/cases/lashon.json run.json [--md report.md]
//
// The mechanical parts are scored here: kind and grounds, the dates of the record's facts, the citations by file number,
// the chapters. The legal claims are listed side by side for a judge (a person or a model): whether an argument was made is
// not something a string match can tell.
import fs from 'node:fs';

const day = (iso) => { const [y, m, d] = String(iso).split('-').map(Number); return `${d}.${m}.${y}`; };
// "3300/11", "3300-11", "48436-01-24": a file number, normalised
// not inside a date ("1/10/2017", "14/10/2024"): no digit, slash or dot before it, no digit or slash after it
const FILE = /(?<![\d/.])\d{2,6}[-/]\d{2}(?:[-/]\d{2})?(?![\d/])/g;
const norm = (f) => f.replace(/\//g, '-');

export function sections(text) {
  const out = {};
  let cur = 'שער';
  for (const line of String(text || '').split('\n')) {
    const h = /^==\s*(.+?)\s*==$/.exec(line.trim());
    if (h) { cur = h[1]; out[cur] = ''; continue; }
    out[cur] = (out[cur] || '') + line + '\n';
  }
  return out;
}

export function score(bench, run) {
  const text = run.text || '';
  const parts = sections(text);
  const factsText = parts['החלק העובדתי'] || '';
  const legalText = parts['הטענות המשפטיות'] || '';
  const r = { id: bench.id, run: run.id, model: run.model, checks: [] };
  const check = (name, ok, detail = '') => r.checks.push({ name, ok, detail });

  // kind, grounds
  check('סוג העתירה', run.kind === bench.meta.kind || (bench.meta.kind === 'refusal' && run.kind === 'partial'), `צפוי ${bench.meta.kind}, התקבל ${run.kind}`);
  const secs = bench.meta.sections;
  const found = secs.filter((s) => text.includes(s));
  check('עילות הדחייה', found.length === secs.length, `${found.length}/${secs.length}: ${secs.join(', ') || 'אין'}`);
  if (bench.meta.filingDeadline) check('המועד להגשה', text.includes(day(bench.meta.filingDeadline)), day(bench.meta.filingDeadline));

  // chapters
  const want = bench.structure.filter((h) => !/תצהיר|נספחים/.test(h));
  const have = want.filter((h) => Object.keys(parts).some((k) => k.includes(h)));
  check('פרקים', have.length === want.length, `חסרים: ${want.filter((h) => !have.includes(h)).join(', ') || 'אין'}`);

  // facts from the record: the date appears in the facts chapter
  const dated = bench.facts.filter((f) => f.in === 'record' && f.date);
  const dates = [...new Set(dated.map((f) => f.date))];
  const hit = dates.filter((d) => factsText.includes(day(d)));
  r.facts = {
    recall: dates.length ? hit.length / dates.length : null,
    missing: dated.filter((f) => !factsText.includes(day(f.date))).map((f) => `${day(f.date)}: ${f.what}`),
    undated: bench.facts.filter((f) => f.in === 'record' && !f.date).map((f) => f.what),
    outside: bench.facts.filter((f) => f.in === 'outside').length,
  };
  // dates the draft states as facts that the petition does not (a forward, a wrong date, an invented step)
  const expected = new Set(bench.facts.filter((f) => f.date).map((f) => day(f.date)));
  const stated = [...new Set((factsText.match(/\b\d{1,2}\.\d{1,2}\.\d{4}\b/g) || []))];
  r.facts.extra = stated.filter((d) => !expected.has(d));
  check('עובדות מהרשומה (תאריכים)', (r.facts.recall ?? 1) >= 0.8, `${hit.length}/${dates.length}`);

  // citations by file number
  const files = new Set((legalText.match(FILE) || []).map(norm));
  const cited = bench.citations.filter((c) => files.has(c.file));
  r.citations = {
    recall: bench.citations.length ? cited.length / bench.citations.length : null,
    missing: bench.citations.filter((c) => !files.has(c.file)).map((c) => `${c.cite} (${c.for})`),
    extra: [...files].filter((f) => !bench.citations.some((c) => c.file === f)),
  };
  if (bench.citations.length) check('פסיקה שהעותר ציטט', cited.length === bench.citations.length, `${cited.length}/${bench.citations.length}`);

  // sections 10-11 and the delay, as the user argued them
  check('סעיפים 10 ו-11', /סעיפים 10 ו-11|סעיף 10/.test(legalText), bench.meta.balanceAddressed ? 'ההחלטה התייחסה' : 'ההחלטה לא התייחסה');
  if (bench.meta.kind === 'no-answer') check('סעיף 7 (אי מענה)', /סעיף 7/.test(legalText), '');

  r.claims = bench.claims;
  r.legalText = legalText.trim();
  r.stages = (run.stages || []).map((s) => `${s.key}=${s.status}${s.error ? ` (${s.error})` : ''}`);
  return r;
}

export function markdown(r) {
  const pct = (x) => (x == null ? 'לא רלוונטי' : `${Math.round(x * 100)}%`);
  const lines = [`# ${r.id}: ריצה ${r.run || ''} (${r.model || ''})`, '', '| בדיקה | תוצאה | פירוט |', '| --- | --- | --- |',
    ...r.checks.map((c) => `| ${c.name} | ${c.ok ? 'עבר' : 'נכשל'} | ${c.detail} |`), '',
    `## עובדות: ${pct(r.facts.recall)}`, ...r.facts.missing.map((x) => `- חסר: ${x}`),
    ...r.facts.extra.map((x) => `- תאריך שלא בעתירה: ${x}`), ...r.facts.undated.map((x) => `- לבדוק ידנית: ${x}`),
    `- עובדות מחוץ לרשומה (ידע של העותר, לא נמדד): ${r.facts.outside}`, '',
    `## פסיקה: ${pct(r.citations.recall)}`, ...r.citations.missing.map((x) => `- חסר: ${x}`), ...r.citations.extra.map((x) => `- נוסף: ${x}`), '',
    '## טענות העתירה (להשוואה מול הפרק המשפטי)', ...r.claims.map((x, i) => `${i + 1}. ${x}`), '',
    '## השלבים', ...r.stages.map((x) => `- ${x}`)];
  return lines.join('\n');
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
  const [benchFile, runFile, flag, out] = process.argv.slice(2);
  const res = score(JSON.parse(fs.readFileSync(benchFile, 'utf8')), JSON.parse(fs.readFileSync(runFile, 'utf8')));
  const md = markdown(res);
  if (flag === '--md' && out) fs.writeFileSync(out, md);
  console.log(md);
}
