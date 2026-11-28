// Name and value normalisation for matching the official list to Salesforce.

const QUOTES = /["'`״׳”“’‘]/g;
const PUNCT = /[-–—_.,()\/\\:;]/g;

// Abbreviations and spelling variants → one canonical form (applied after punctuation is stripped).
const VARIANTS = [
  [/\bעירית\b/g, 'עיריית'],
  [/\bמ א\b/g, 'מועצה אזורית'],
  [/\bמוא ז\b/g, 'מועצה אזורית'],
  [/\bמואז\b/g, 'מועצה אזורית'],
  [/\bמ מ\b/g, 'מועצה מקומית'],
  [/\bמ ד\b/g, 'מועצה דתית'],
  [/\bמועצה אזורי\b/g, 'מועצה אזורית'],
  [/\bבע מ\b/g, ''],
  [/\bבעמ\b/g, ''],
  [/\bע ר\b/g, ''],
  [/\bער\b/g, ''],
  [/\bחל צ\b/g, ''],
  [/\bחלצ\b/g, ''],
  [/\bתשנ ח 1998\b/g, ''],
];

// Hebrew \b does not work in JS regex (non-ASCII), so we pad with spaces and match on spaces.
function replaceWords(s, re, to) {
  const src = re.source.replace(/\\b/g, '');
  return s.replace(new RegExp(`(^| )${src}(?= |$)`, 'g'), (m, pre) => pre + to);
}

export function normName(s) {
  let t = String(s ?? '').replace(/ /g, ' ');
  t = t.replace(QUOTES, '');
  t = t.replace(PUNCT, ' ');
  t = t.replace(/\s+/g, ' ').trim();
  for (const [re, to] of VARIANTS) t = replaceWords(t, re, to);
  return t.replace(/\s+/g, ' ').trim();
}

// Generic words that describe the kind of body rather than which body it is.
const GENERIC = new Set([
  'עיריית', 'עירייה', 'מועצה', 'אזורית', 'מקומית', 'דתית', 'ועד', 'ועדה', 'ועדת', 'החברה', 'חברה', 'חברת',
  'הכלכלית', 'כלכלית', 'לפיתוח', 'לתכנון', 'ובניה', 'ובנייה', 'מרחבית', 'איגוד', 'ערים', 'תאגיד', 'מים',
  'וביוב', 'משרד', 'רשות', 'הרשות', 'של', 'ה', 'ו', 'ל', 'ב', 'ישראל', 'בישראל', 'העירונית', 'עירונית',
]);

export function tokens(norm) {
  return norm.split(' ').filter(Boolean);
}

export function coreTokens(norm) {
  return tokens(norm).filter((w) => !GENERIC.has(w));
}

export function similarity(aNorm, bNorm) {
  const a = new Set(tokens(aNorm));
  const b = new Set(tokens(bNorm));
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const w of a) if (b.has(w)) inter++;
  const jacc = inter / (a.size + b.size - inter);
  const ca = coreTokens(aNorm).join(' ');
  const cb = coreTokens(bNorm).join(' ');
  let score = jacc;
  if (ca && ca === cb) score = Math.max(score, 0.9);
  else if (ca && cb && (` ${cb} `.includes(` ${ca} `) || ` ${ca} `.includes(` ${cb} `))) score = Math.max(score, 0.65);
  return score;
}

export function normText(s) {
  return String(s ?? '').replace(/ /g, ' ').replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
}

export function normPhone(s) {
  return String(s ?? '').replace(/\D/g, '').replace(/^972/, '').replace(/^0+/, '');
}

export function normEmail(s) {
  return String(s ?? '').trim().toLowerCase();
}

const EMAIL_RE = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
export function firstEmail(s) {
  const m = String(s ?? '').match(EMAIL_RE);
  return m ? m[0].toLowerCase() : '';
}

// "רותם פרי" → { FirstName: 'רותם', LastName: 'פרי' }
export function splitPersonName(full) {
  const parts = normText(full).split(' ').filter(Boolean);
  if (parts.length <= 1) return { FirstName: null, LastName: parts[0] || 'ממונה' };
  return { FirstName: parts[0], LastName: parts.slice(1).join(' ') };
}
