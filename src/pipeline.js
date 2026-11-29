// The petition is built in seven stages, each its own small task with its own input and output, run in order in the
// background and logged as it goes, so the user can follow the build and open any stage to see what it was given and
// what it produced (the prompt included). AI stages call the provider an admin chose (llm.js); without one, each stage
// falls back to automation or is skipped, and the document is still assembled (template.js).
//
//   1 chronology        facts chapter, from the dates, the mail and the decision letters
//   2 claims            what the authority decided: no answer, or the refusal grounds with its reasoning and quotes
//   3 balance           did the decision weigh the public and personal interest, or offer partial disclosure (ss. 10-11)
//   4 guide             the guide's rules and decided cases, from each ground's own page (automation)
//   5 relevance         which of them fit this request: same kind of information, same reasoning
//   6 legal             test by test: the test, the cases that show it, the application to this case
//   7 balanceArgument   ss. 10-11: the user's fixed block when the decision ignored them, else an answer to what it said

import { ask, redact } from './llm.js';
import { balanceIn } from './decisions.js';
import { priced, addUsage, total } from './cost.js';

export const STAGES = [
  ['chronology', 'כרונולוגיה ופרק עובדתי'],
  ['claims', 'זיהוי טענות הרשות ועילות הדחייה'],
  ['balance', 'בדיקת סעיפים 10 ו-11 בהחלטה'],
  ['guide', 'משיכת פסיקה ומבחנים מהמדריך'],
  ['relevance', 'סינון הרלוונטי מתוך המדריך'],
  ['legal', 'ניסוח הטענות והיישום'],
  ['balanceArgument', 'יישום סעיפים 10 ו-11'],
];

const STYLE = `כתוב בעברית משפטית רציפה, בגוף שלישי ("העותר", "המשיבים"), בפסקאות שלמות. בלי תבליטים, בלי מקפים כסימני רשימה ובלי Markdown.
אסור לכתוב ציטוט של פסק דין, מספר הליך או שם צדדים: פסיקה נזכרת רק דרך מזהה (E או R) מחומר המדריך בשדות ref ו-ruleRefs, והמערכת משבצת את הציטוט המלא בעצמה. בתוך הטקסט עצמו (point, application, rule) אסור לכתוב מזהה כמו E2 או R1: כדי להפנות לפסק דין שכבר הובא כתוב "שם" או "באותו עניין".`;

const arr = (items) => ({ type: 'array', items });
const obj = (properties) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const str = { type: 'string' };
const bool = { type: 'boolean' };

// the record, as the AI stages see it
function record(ctx) {
  const c = ctx.case;
  const lines = [`הבקשה: ${c.Subject || ''} (תיק ${c.CaseNumber})`, `הרשות: ${ctx.authority?.Name || ''}`];
  if (c.Description) lines.push(`\nנוסח הבקשה:\n${String(c.Description).slice(0, 6000)}`);
  lines.push('\nתאריכים בתיק:', ...ctx.timeline.map((t) => `${t.date}: ${t.label}`));
  return lines.join('\n');
}
function letters(ctx) {
  // each decision: the mail it came in (often the decision itself) and any letter attached to it. In a petition on no
  // answer the user holds that none of them is a decision: they are the authority's replies, and are named so.
  const what = ctx.kind === 'no-answer' ? 'מענה הרשות' : 'החלטה';
  const l = (ctx.decisions || []).flatMap((d) => [
    ...(d.body ? [`[${what} מיום ${d.date} · גוף המייל]\n${d.body}`] : []),
    ...d.files.filter((f) => f.text).map((f) => `[${what} מיום ${d.date} · ${f.title}]\n${f.text}`),
  ]);
  return l.length ? `\n${ctx.kind === 'no-answer' ? 'מענים של הרשות (לא החלטה בבקשה)' : 'החלטות הרשות'}:\n${l.join('\n\n')}` : '\n(אין החלטה בתיק)';
}
function mail(ctx) {
  return `\nההתכתבות (מהישנה לחדשה):\n${ctx.messages.map((m) => `[${m.date || ''} · ${m.forward ? 'העברה פנימית של העותר לתיעוד, לא פנייה לרשות' : m.incoming ? 'מהרשות' : 'מהעותר'} · ${m.subject || ''}]\n${m.body}`).join('\n\n')}`;
}
// The authority's own mails in full (they are short): what it said beyond its decisions, such as who made a call and
// whether he works for it, is what the application argues from. Capped so a long thread cannot crowd out the rest.
function replies(ctx) {
  let budget = 12000;
  const out = [];
  for (const m of ctx.messages || []) {
    if (!m.incoming || m.forward || !m.body || budget <= 0) continue;
    const b = String(m.body).slice(0, Math.min(2000, budget));
    budget -= b.length;
    out.push(`[${m.date || ''} · ${m.subject || ''}]\n${b}`);
  }
  return out.length ? `\n\nמכתבי הרשות בהתכתבות (עובדות שהרשות עצמה מסרה, לשימוש ביישום):\n${out.join('\n\n')}` : '';
}

// a revision round: this stage's previous output and the user's comments
const revision = (r, key) => (r?.comments && r.previous?.[key] ? `\n\nהתוצר הקודם של שלב זה:\n${JSON.stringify(r.previous[key]).slice(0, 40000)}\n\nהערות עורך הדין לתיקון:\n${r.comments}\nתקן את התוצר הקודם לפי ההערות; מה שלא הוער עליו נשאר כמו שהוא.` : '');
const withGuidance = (system, g) => (g ? `${system}\n\nהנחיות קבועות של עורך הדין, שגוברות על האמור לעיל:\n${g}` : system);

// ---------- the stages ----------

const CHRONO = `אתה עוזר משפטי שכותב את הפרק העובדתי בעתירה מנהלית לפי חוק חופש המידע. ${STYLE}
כל עובדה בפסקה משלה, לפי סדר הזמנים, ונפתחת ב"ביום d.m.yyyy". הפרק הוא השרשרת של הבקשה: הגשתה, אישור הקבלה, ארכות, החלטות ומענים של הרשות, וכל פנייה של העותר לרשות בעניין הבקשה (הודעת מיצוי הליכים, דרישה להחלטה, התראה לפני עתירה, השגה על ההחלטה). כל חוליה כזו נכתבת, במשפט אחד או שניים, גם אם קצרה; את פרטי התוכן של כל מייל אין צורך להביא. התכתבות מנהלית שאינה על הבקשה (קבלה על האגרה, מספר זהות, כתובת) אינה חלק מהשרשרת.
העובדות רק מהרשומה. הפנה לנספחים כך: הבקשה "(מצ"ב ומסומנת כנספח א')", ההתכתבות "(נכלל בנספח ב')", וכל מכתב החלטה בסדר הופעתו נספח ג', ד' וכן הלאה. עילת הדחייה נזכרת פעם אחת, בעובדה על ההחלטה.
מייל שמסומן "העברה פנימית של העותר לתיעוד" אינו עובדה בתיק: אל תכתוב שהעותר פנה לרשות במועד שלו. התאריכים המהותיים הם של המיילים המקוריים שבתוכו. אל תכתוב עובדה כללית בלי תאריך ("התקיימה התכתבות נוספת"): כל ארכה או פנייה מהותית בתאריך שלה, ואם אין לה תאריך ברשומה, השמט אותה.`;

// a petition on no answer: what the authority sent is not a decision, whatever it called it
const CHRONO_NO_ANSWER = `
בבקשה זו לא ניתנה החלטה. מה שהרשות שלחה מתואר כ"מענה", "התייחסות" או "מענה חלקי", לעולם לא כ"החלטה", ואין לייחס לה עילת דחייה שלא טענה במפורש כעילה לדחייה (בקשה לצמצם את הבקשה אינה דחייה). מה שנמסר במענה נכלל בנספח ב'.`;

async function chronology(ctx, s) {
  s.prompt = `${record(ctx)}${letters(ctx)}${mail(ctx)}${revision(s.revision, 'chronology')}`;
  return (await s.ask({ system: withGuidance(CHRONO + (ctx.kind === 'no-answer' ? CHRONO_NO_ANSWER : ''), s.guidance), prompt: s.prompt, schema: obj({ facts: arr(str) }) })).json;
}

const CLAIMS = `אתה עוזר משפטי שקורא את החלטת הרשות בבקשת מידע ומזהה את טענותיה. קבע: האם לא ניתנה החלטה כלל (no-answer), נדחתה כולה (refusal) או בחלקה (partial).
לכל עילת דחייה: הסעיף בחוק (למשל 9(ב)(4)), שם העילה, הנימוק של הרשות במילים שלך, וציטוט מדויק מתוך מכתב ההחלטה. קבע גם מה סוג המידע שהתבקש (למשל: טיוטות, פרוטוקולים, התכתבויות עם גורם חיצוני).`;

async function claims(ctx, s) {
  s.prompt = `${record(ctx)}${letters(ctx)}`;
  const out = (await s.ask({
    system: CLAIMS, prompt: s.prompt, effort: 'medium',
    schema: obj({ kind: { type: 'string', enum: ['no-answer', 'refusal', 'partial'] }, infoType: str, summary: str,
      grounds: arr(obj({ section: str, name: str, reasoning: str, quote: str })) }),
  })).json;
  return out;
}

const BALANCE = `אתה עוזר משפטי שבודק אם החלטת הרשות בבקשת מידע עמדה בסעיפים 10 ו-11 לחוק חופש המידע: האם שקלה את האינטרס הציבורי במידע, האם שקלה את האינטרס האישי של המבקש, והאם הציגה אפשרות למסור את המידע באופן חלקי (השחרה, השמטה, פרפרזה, תמצית). לכל אחד: true או false, וציטוט מדויק מההחלטה אם יש.`;

async function balance(ctx, s) {
  const phrase = balanceIn([...(ctx.decisions || []).flatMap((d) => [d.body, ...d.files.map((f) => f.text)]), ...ctx.messages.filter((m) => m.incoming).map((m) => m.body)]);
  if (!s.ask) return { addressed: !!phrase, phrase, via: 'automation' };
  s.prompt = `${letters(ctx)}`;
  let j;
  try {
    j = (await s.ask({
      system: BALANCE, prompt: s.prompt, effort: 'low',
      schema: obj({ publicInterest: obj({ considered: bool, quote: str }), personalInterest: obj({ considered: bool, quote: str }),
        partialDisclosure: obj({ offered: bool, quote: str }) }),
    })).json;
  } catch (e) {
    // the phrase search still stands when the model can't be reached
    return { addressed: !!phrase, phrase, via: 'automation', aiError: e.message };
  }
  return { ...j, phrase, addressed: !!(j.publicInterest?.considered || j.personalInterest?.considered || j.partialDisclosure?.offered) };
}

const RELEVANCE = `אתה עוזר משפטי שבוחר מתוך חומר המדריך לחופש המידע את מה שרלוונטי לבקשה הזו, כפי שעורך דין מכין עתירה: גם מה שתומך בעותר וגם מה שהרשות תטען נגדו.
לפני הבחירה קבע מהרשומה מי היו הצדדים למידע שהתבקש: עובדי הרשות בלבד, רשות ציבורית אחרת, גוף אכיפה, ספק או אדם שאינו עובד הרשות, או צד פרטי. בעילת "דיונים פנימיים" (9(ב)(4)) זו שאלת הסף: פסיקה על השאלה מי נחשב "פנימי" (דיון עם צד חיצוני, עם עו"ד מטעם גורם אחר, תגובה לגוף מבקר, בירור מול גורם חיצוני) קודמת לכל פסיקה אחרת כשבמידע היו מעורבים גורמים מחוץ לרשות.
בחר את כל הכללים (R) שמגדירים את המבחן לכל עילת דחייה (role "rule"). בחר פסקי דין (E) שעוסקים באותו סוג מידע, בגוף דומה (למשל גוף אכיפה, ביקורת או בירור תלונות), או בנימוק זהה לנימוק הרשות; פסק דין על סוג מידע אחר לא נבחר, גם אם הוא מאותו סעיף.
role "support": בית המשפט הורה לגלות, או קבע כלל שמיטיב עם העותר. role "distinguish": נדחתה עתירה בנסיבות דומות, או שבית המשפט אישר פתרון שהרשות הציעה גם כאן (למשל תמצית או פרפרזה במקום המסמך), והעתירה חייבת להבחין אותו לפני שהרשות תזכיר אותו. distinguish רק לפסק דין שהרשות באמת צפויה להסתמך עליו בנסיבות האלה, לכל היותר שניים. בדרך כלל 3 עד 6 פסקי דין. לכל פריט כתוב במשפט אחד למה הוא נבחר. אל תמציא מזהים.`;

async function relevance(ctx, s, { claimsOut, mat, balanceOut }) {
  const grounds = (claimsOut?.grounds || []).map((g) => `${g.section} ${g.name}: ${g.reasoning}`).join('\n');
  const offered = balanceOut?.partialDisclosure?.offered ? `\nהרשות הציעה מסירה חלקית: ${balanceOut.partialDisclosure.quote || ''}` : '';
  s.prompt = `${record(ctx)}${letters(ctx)}\n\nסוג המידע שהתבקש: ${claimsOut?.infoType || ''}\nעילות הדחייה ונימוקי הרשות:\n${grounds}${offered}\n\nחומר המדריך:\n${mat.items.map((i) => `${i.id} [${i.kind === 'rule' ? 'כלל' : 'פסק דין'} · סעיף ${i.section || ''}${i.outcome ? ` · ${i.outcome}` : ''}] ${String(i.text || '').slice(0, 600)}`).join('\n')}`;
  const valid = new Set(mat.items.map((i) => i.id));
  const j = (await s.ask({ system: RELEVANCE, prompt: s.prompt, effort: 'high', schema: obj({ picks: arr(obj({ id: str, role: { type: 'string', enum: ['rule', 'support', 'distinguish'] }, reason: str })) }) })).json;
  return { picks: (j.picks || []).filter((p) => valid.has(p.id)) };
}

const LEGAL = `אתה עוזר משפטי שכותב את הפרק המשפטי בעתירה מנהלית לפי חוק חופש המידע. ${STYLE}
לכל עילת דחייה, מבחן אחר מבחן, מתוך כללי ה-R שבחומר בלבד: (א) rule: המבחן עצמו בפסקה אחת, ו-ruleRefs רק מזהי R שעליהם הוא נשען (לעולם לא E); (ב) examples: פסקי הדין (E) שממחישים אותו. המערכת מביאה את תיאור פסק הדין מהמדריך כלשונו, ולכן point אינו חוזר על התיאור: הוא משפט אחד שמחבר את פסק הדין לענייננו, או ריק. role הוא "support" או "distinguish" (כפי שסומן בחומר); ל-distinguish, point מסביר במה ענייננו שונה ("ואולם שם..., ואילו בענייננו..."); (ג) application: היישום לענייננו, פסקה אחת או יותר.
היישום מתמודד עם נימוק הרשות ועם לשון הסעיף שעליו נסמכה, ולא רק מצהיר שהעילה אינה חלה. למשל, אם ההתכתבות הייתה עם רשות ציבורית אחרת, אל תכתוב שהיא "גורם חיצוני" בלי להתמודד עם כך שהסעיף חל גם על התייעצויות בין רשויות; הסבר מה מבחין את המידע (יחסי פיקוח, אכיפה או בירור תלונה, ולא התייעצות לגיבוש מדיניות). נימוק הרשות מובא פעם אחת, בפסקה הראשונה של application, ובאותה פסקה גם התשובה לו: אסור שפסקה תהיה כולה תיאור של ההחלטה ("בהחלטתם מיום... דחו המשיבים..."), שכן ההחלטה כבר תוארה בפרק העובדתי. כל טענה נכתבת פעם אחת. application לעולם אינו ריק או כללי.
סדר המבחנים: קודם שאלת התחולה, האם המידע בכלל בגדר העילה (למשל מי היו הצדדים להתכתבות ובאיזה שלב), ורק אחריה שאר המבחנים. כל פסק דין שסומן "תומך" בחומר מופיע במבחן המתאים לו.
אל תכתוב על סעיפים 10 ו-11 ועל האיחור במתן ההחלטה (סעיף 7) בתוך tests: הם מטופלים בנפרד. אם אין בחומר בסיס למבחן, אל תמציא: כתוב זאת ב-warnings.
interest: פסקה אחת או שתיים על האינטרס האישי והציבורי של העותר במידע, כפי שעולה מנוסח הבקשה ומפניותיו לרשות (למשל מיצוי הליכים משפטיים נגד הרשות, ביקורת על התנהלותה, חשיבות ציבורית של הנושא), ושהרשות לא שקלה. הפסקה מצטרפת לחלק הקבוע על סעיפים 10 ו-11, ולכן אל תחזור על המסגרת המשפטית שלהם: רק מה האינטרס בענייננו ולמה הוא כבד משקל. אל תמציא מטרה שלא נכתבה ברשומה.`;

// No answer, but the authority did reply: the fixed section 7 paragraphs are the template's; the model writes what the
// replies leave out, item by item, and answers only arguments the authority itself raised in them.
const LEGAL_NO_ANSWER = `
בבקשה זו לא ניתנה החלטה. סעיף 7 והאיחור מטופלים בנפרד: אל תכתוב עליהם.
items: כל פרט מידע שהתבקש בנוסח הבקשה (בלשון הבקשה, בקצרה), ולכל אחד delivered: "full" אם נמסר במלואו, "partial" אם נמסר חלקית, "none" אם לא נמסר, ו-note במשפט אחד: מה נמסר ומה חסר, ומה אמרה הרשות עליו אם אמרה (למשל "נמסרו פרוטוקולים לשנים 2020-2024 בלבד, ללא פרוטוקול מיום 27.3.2024 שהרשות עצמה הזכירה"). אל תמציא מה נמסר: רק מה שעולה ממכתבי הרשות ומפניות העותר. מה שהרשות כתבה שהיא מצרפת ("מצ"ב פרוטוקולים מהשנים...", "נשלח אליך קובץ...") נחשב כנמסר, במלואו או בחלקו ("partial"), ולעולם לא "none"; ואם העותר טען שחסר ממנו משהו, ה-note מפרט מה חסר. פריט שהרשות או העותר הזכירו בו מסמך מסוים (למשל החלטה מתאריך מסוים שלא נמסרה) נזכר ב-note בשמו ובתאריכו.
tests: רק טענות שהרשות עצמה העלתה במעניה (למשל הקצאת משאבים, מערכות ישנות, מעמד הרשות או מקור סמכותה), כל אחת עם התשובה לה; אם לא העלתה טענה כזו, tests ריק.`;

async function legal(ctx, s, { claimsOut, mat, facts, roles = new Map() }) {
  const noAnswer = ctx.kind === 'no-answer';
  const role = (id) => (roles.get(id) === 'distinguish' ? ' · להבחנה' : roles.get(id) === 'support' ? ' · תומך' : '');
  const grounds = (claimsOut?.grounds || []).map((g) => `${g.section} (${g.name}): ${g.reasoning}\nציטוט: "${g.quote}"`).join('\n\n');
  s.prompt = `${record(ctx)}\n\nהפרק העובדתי:\n${(facts || []).join('\n')}${replies(ctx)}\n\nסוג המידע שהתבקש: ${claimsOut?.infoType || ''}\nעילות הדחייה ונימוקי הרשות:\n${grounds}\n\nחומר המדריך (המקור היחיד לפסיקה):\n${mat.items.map((i) => `${i.id} [${i.kind === 'rule' ? 'כלל' : 'פסק דין'} · סעיף ${i.section || ''}${i.outcome ? ` · ${i.outcome}` : ''}${role(i.id)}]\n${i.text}`).join('\n\n')}${revision(s.revision, 'legal')}`;
  return (await s.ask({
    system: withGuidance(LEGAL + (noAnswer ? LEGAL_NO_ANSWER : ''), s.guidance), prompt: s.prompt,
    schema: obj({ tests: arr(obj({ section: str, title: str, rule: str, ruleRefs: arr(str), examples: arr(obj({ ref: str, role: { type: 'string', enum: ['support', 'distinguish'] }, point: str })), application: arr(str) })),
      interest: arr(str),
      ...(noAnswer ? { items: arr(obj({ item: str, delivered: { type: 'string', enum: ['full', 'partial', 'none'] }, note: str })) } : {}),
      warnings: arr(str) }),
  })).json;
}

const BALANCE_ARG = `אתה עוזר משפטי. המסגרת המשפטית של סעיפים 10 ו-11 לחוק חופש המידע כבר כתובה בעתירה. כתוב רק את היישום: פסקה או שתיים שמשיבות לאופן שבו הרשות התייחסה בהחלטה לאינטרס הציבורי, לאינטרס האישי או למסירה חלקית, ומראות מה לא נשקל ולמה אין בכך די. ${STYLE}`;

async function balanceArgument(ctx, s, { balanceOut }) {
  s.prompt = `מה שההחלטה אמרה:\n${JSON.stringify(balanceOut)}${letters(ctx)}${revision(s.revision, 'balanceArgument')}`;
  return (await s.ask({ system: withGuidance(BALANCE_ARG, s.guidance), prompt: s.prompt, schema: obj({ balance: arr(str) }) })).json;
}

// ---------- the run ----------

// job.stages is updated in place as each stage starts and ends, so the page can show it while the job runs.
// deps: { drafter, guidance, revision, use, getMaterial(sections), noModel: { facts(), tests(mat, use) }, llm: { fetchImpl, client } }
export async function run(ctx, kind, job, deps) {
  job.stages = STAGES.map(([key, title]) => ({ key, title, status: 'pending' }));
  ctx.kind = kind;
  const st = (key) => job.stages.find((x) => x.key === key);
  const ai = deps.drafter ? (opts) => ask(deps.drafter, opts, deps.llm || {}) : null;

  async function stage(key, fn, { needsAi = false, skip = null } = {}) {
    const s = st(key);
    if (skip) return Object.assign(s, { status: 'skipped', note: skip }) && null;
    if (needsAi && !ai) return Object.assign(s, { status: 'skipped', note: 'ניסוח בעזרת מודל כבוי' }) && null;
    const t = Date.now();
    s.status = 'running';
    console.log(`[pipeline] ${ctx.case.CaseNumber} ${key} started`);
    // every call's tokens add up on the stage, priced with deps.prices (cost.js) for the build log
    const env = { ask: ai ? async (o) => { const r = await ai(o); s.model = r.model; s.usage = addUsage(s.usage, r.usage); s.cost = priced(s.usage, s.model, deps.prices); return r; } : null, guidance: deps.guidance, revision: deps.revision };
    // the build log keeps each prompt as the provider got it: llm.ask replaces emails and phone numbers before sending
    try {
      const out = await fn(env);
      Object.assign(s, { status: 'done', ms: Date.now() - t, via: s.model ? 'AI' : 'אוטומציה', prompt: env.prompt ? redact(env.prompt) : null, output: out });
      return out;
    } catch (e) {
      Object.assign(s, { status: 'failed', ms: Date.now() - t, error: e.message, prompt: env.prompt ? redact(env.prompt) : null });
      console.error(`[pipeline] ${key} failed:`, e.message);
      return null;
    }
  }

  const facts = await stage('chronology', (s) => chronology(ctx, s), { needsAi: true });
  const claimsOut = (await stage('claims', (s) => claims(ctx, s), { needsAi: true }))
    || { kind, grounds: (ctx.chosenSections || []).map((section) => ({ section, name: '', reasoning: '', quote: '' })), infoType: '' };
  // the user's choice of kind and grounds wins; the AI's finding is shown in the log
  const sections = kind === 'no-answer' ? [] : (ctx.chosenSections?.length ? ctx.chosenSections : claimsOut.grounds.map((g) => g.section));
  claimsOut.grounds = sections.map((section) => claimsOut.grounds.find((g) => g.section === section) || { section, name: '', reasoning: '', quote: '' });

  const refusal = kind !== 'no-answer';
  const balanceOut = await stage('balance', (s) => balance(ctx, s), { skip: refusal ? null : 'אין החלטה: לא רלוונטי' });
  const mat = (await stage('guide', async () => {
    const m = await deps.getMaterial(sections);
    if (m.error) throw new Error(m.error);
    return { ...m, counts: Object.fromEntries(sections.map((x) => [x, m.items.filter((i) => i.section === x).length])) };
  })) || { items: [], allowed: [] };

  let use = new Set(deps.use || []);
  let rel = null;
  if (use.size) Object.assign(st('relevance'), { status: 'done', via: 'עורך הדין', output: { picks: [...use].map((id) => ({ id, reason: 'נבחר ידנית' })) } });
  else {
    rel = await stage('relevance', (s) => relevance(ctx, s, { claimsOut, mat, balanceOut }), { needsAi: true, skip: mat.items.length ? null : 'אין חומר מהמדריך' });
    use = new Set((rel?.picks || []).map((p) => p.id));
  }
  const focused = { ...mat, items: mat.items.filter((i) => use.has(i.id)) };

  const legalOut = await stage('legal', (s) => legal(ctx, s, { claimsOut, mat: focused, facts: facts?.facts, roles: new Map((rel?.picks || []).map((p) => [p.id, p.role])) }), { needsAi: true });
  const balanceArg = await stage('balanceArgument', (s) => balanceArgument(ctx, s, { balanceOut }),
    { needsAi: true, skip: !refusal ? 'אין החלטה: לא רלוונטי' : !balanceOut?.addressed ? 'ההחלטה לא התייחסה: נוסח קבוע' : null });

  return {
    mat, use, claims: claimsOut, balanceSaid: balanceOut?.addressed ? (balanceOut.phrase || 'ההחלטה התייחסה לאיזון') : null,
    body: {
      facts: facts?.facts || null, issue: '', remedies: [], warnings: [...(legalOut?.warnings || [])],
      tests: legalOut?.tests?.map((t) => ({ ...t, title: t.title || t.section })) || deps.noModel.tests(mat, use),
      balance: balanceArg?.balance || [],
      // no answer, yet the authority replied (a reply typed as a decision, or the claims stage found a partial answer):
      // the petition says the replies are no decision and lists what is still missing
      answered: !refusal && ((ctx.decisions || []).length > 0 || ['partial', 'refusal'].includes(claimsOut.kind)),
      items: legalOut?.items || [],
      interest: legalOut?.interest || [],
    },
    generated: !!(facts || legalOut),
    failed: job.stages.filter((x) => x.status === 'failed').map((x) => `${x.title}: ${x.error}`),
    spend: total(job.stages),
  };
}
