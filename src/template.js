// The petition as a document, in the user's own house style, learned from seven of his petitions (5.11.2026: מאגרי
// פרקליטות, ההטרלות, three against מפ"י, רשות המסים, נציבות שוויון). He files them himself: no counsel block, no "צו על
// תנאי"; cover page → "עתירה מנהלית / על פי חוק חופש המידע" → a fixed opening paragraph → הצדדים → החלק העובדתי →
// הטענות המשפטיות → סוף דבר (remedies and costs in fixed wording) → signature → affidavit → list of annexes.
// Paragraphs are numbered straight through; facts open with "ביום d.m.yyyy"; annexes are Hebrew letters.
// The fixed paragraphs below are his wording, adapted only where a name or a date goes in.
//
// Output: { cover, blocks, affidavit, annexes }. A block is { h } (a heading), { sub } (a sub-heading), { p } (a numbered
// paragraph) or { lead } (an unnumbered one); text is an array of strings and { b } (bold) / { ph } (to fill in) parts.

import { hebNum } from './petdoc.js';

// annex i (0-based) as the petition writes it: א' … ט', י', יא' …
export const annex = (i) => `${hebNum(i + 1)}'`;

// d.m.yyyy, without leading zeros, the way the petitions write dates
export const day = (iso) => {
  if (!iso) return null;
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  return `${d}.${m}.${y}`;
};
const addDays = (iso, n) => {
  const t = new Date(`${String(iso).slice(0, 10)}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};

// A petition against a decision is due 45 days after it (תקנות בתי משפט לעניינים מינהליים); against no decision there
// is no deadline (an ongoing failure).
export function filing(kind, decisionDate) {
  if (kind === 'no-answer') return { deadline: 'לא רלוונטי', decision: null };
  return { deadline: decisionDate ? day(addDays(decisionDate, 45)) : null, decision: day(decisionDate) };
}

// Who represents a government body: the district attorney's civil department. Addresses, email and fax from each
// district's contact page on gov.il (read 5.11.2026; e.g. https://www.gov.il/he/pages/tlv-civil-contact-us).
const STATE = /^(משרד ממשלתי|יחידת סמך|מוסד ממלכתי)$/;
const ATTORNEY = {
  telaviv: ['כולם באמצעות פרקליטות מחוז ת"א אזרחי, בית קרדן, דרך מנחם בגין 154, ת"א (ת"ד 33475, תל-אביב 6133302)',
    'באמצעות דוא"ל: ez_tel-aviv@justice.gov.il, פקס: 02-6468005'],
  jerusalem: ['כולם באמצעות פרקליטות מחוז ירושלים (אזרחי), רחוב מח"ל 7, מעלות דפנה, ירושלים (ת.ד. 49333, מיקוד 9149301)',
    'באמצעות דוא"ל: EZ-JER@justice.gov.il, פקס: 02-6468053'],
  haifa: ["כולם באמצעות פרקליטות מחוז חיפה (אזרחי), רחוב פל-ים 15 א', קרית הממשלה, חיפה (ת.ד. 550, מיקוד 31004)",
    'באמצעות דוא"ל: Ez_haifa@justice.gov.il, פקס: 02-6467069'],
  north: ['כולם באמצעות פרקליטות מחוז צפון (אזרחי), קריית הממשלה, דרך קריית הממשלה 2, נוף הגליל 1776602 (ת"ד 817, מיקוד 1710801)',
    'באמצעות דוא"ל: Mazkirut-NZ-Ezrachi@justice.gov.il, פקס: 02-6467072'],
  south: ['כולם באמצעות פרקליטות מחוז דרום (אזרחי), בניין קרסו, קרן היסוד 4, באר שבע (ת.ד. 10309)',
    'באמצעות דוא"ל: Maz_EZ_BSH@justice.gov.il, פקס: 02-6467058'],
  center: ['כולם באמצעות פרקליטות מחוז מרכז (אזרחי), בית קרדן, דרך מנחם בגין 154, תל אביב (ת.ד. 33260, מיקוד 6492107)',
    'באמצעות דוא"ל: mazkirut-merkaz-ezra@justice.gov.il, פקס: 02-6468017'],
};

const COURT_CITY = { jerusalem: 'ירושלים', telaviv: 'תל אביב', center: 'מרכז-לוד', haifa: 'חיפה', north: 'נצרת', south: 'באר שבע' };

export const DEFAULT_PROFILE = {
  name: '', idNumber: '', address: '', phone: '', email: '', noun: 'העותר', courtFee: '2,329', costs: '8,469',
  bio: 'העותר הינו פעיל חברתי הפועל לקידום מנהל תקין ושקיפות בגופים ציבוריים. העותר ממייסדי עמותת התמנון - מידע ציבורי לכל (ע"ר) אשר שמה לה למטרה להסיר חסמים בגישה למידע ציבורי.',
};

// a decided example is written "situation – holding"; in a petition: "בעניין <situation>, <holding>"
export const exampleSentence = (text) => {
  const t = String(text || '').trim();
  const m = /^(.{8,220}?)\s+[–—-]\s+(.+)$/s.exec(t);
  return m ? `בעניין ${m[1].replace(/[.,]$/, '')}, ${m[2]}` : t;
};

const ph = (s) => ({ ph: s });
// the request's topic from its mail subject: no "Subject:", "Re:", "Fwd:", "בקשת חופש מידע -" or "מספרנו 1234"
export const topic = (s) => String(s || '').replace(/^(\s*(subject|re|fw|fwd)\s*:\s*)+/i, '').replace(/^\s*בקשת?\s+(חופש\s+)?מידע\s*(בנושא\s*)?[-–:]?\s*/, '')
  .replace(/^\s*בקשה?\s+(לפי|על פי)\s+חוק\s+חופש\s+המידע\s*[-–:]?\s*/, '')
  .replace(/\s*[-–|]\s*(מספרנו|סימוכין)\s*[\d/-]+\s*$/, '').trim();
// the decisions worth an annex: those that came with a letter or name a ground (not resends or covering mails)
const letters = (d) => (d.decisions || []).filter((x) => x.files?.length || x.sections?.length);
// what the authority called it: "החלטה חלקית", "החלטה משלימה", "החלטה מעודכנת", else "החלטת המשיבים"
const decisionName = (x) => (/(חלקית|משלימה|מעודכנת)/.exec(x.subject || '') ? `החלטה ${/(חלקית|משלימה|מעודכנת)/.exec(x.subject)[1]}` : 'החלטת המשיבים');
// "to" before a definite noun: ל + העותר = לעותר
const to = (noun) => `ל${noun.replace(/^ה/, '')}`;
// "ב" before a name: "במרכז למיפוי ישראל", not "בהמרכז"
export const inName = (name) => `ב${String(name).replace(/^ה(?=[א-ת])/, '')}`;
const b = (s) => ({ b: s });

// d: the draft (petition.assemble); profile: the petitioner's details from the admin page
// The document as plain text, numbered as on the page: what a run keeps for review (MCP petition_run)
const plainParts = (t) => (Array.isArray(t) ? t : [t]).map((x) => (typeof x === 'string' ? x : x?.b || (x?.ph ? `[${x.ph}]` : ''))).join('');
export function docText(doc) {
  const c = doc.cover;
  const out = [plainParts(c.file), ...c.court.map(plainParts), `המועד האחרון להגשת עתירה: ${c.deadline || '[מועד]'}`];
  if (c.decision) out.push(`המועד שבו ניתנה ההחלטה מושא העתירה: ${c.decision}`);
  out.push('', 'העותר:', ...c.petitioner.map(plainParts), 'נגד', 'המשיבים:', ...c.respondents.map((r, i) => `${i + 1}. ${plainParts(r)}`), ...c.respondentLines,
    '', 'עתירה מנהלית', 'על פי חוק חופש המידע, תשנ"ח-1998', '');
  let n = 0;
  for (const b of doc.blocks) {
    if (b.h) out.push('', `== ${b.h} ==`);
    else if (b.sub) out.push('', `-- ${plainParts(b.sub)} --`);
    else if (b.lead) out.push(plainParts(b.lead));
    else out.push(`${++n}. ${plainParts(b.p)}`);
  }
  out.push('', doc.signature, '', 'רשימת נספחים:', ...doc.annexes.map((a, i) => `נספח ${annex(i)} - ${a.title}`));
  return out.join('\n');
}

export function petitionDoc(d, profileIn = {}) {
  const pr = { ...DEFAULT_PROFILE, ...Object.fromEntries(Object.entries(profileIn || {}).filter(([, v]) => v)) };
  const N = pr.noun || 'העותר';
  const auth = d.authority?.name || null;
  const authT = auth || ph('הרשות');
  const noAnswer = d.kind === 'no-answer';
  const dates = Object.fromEntries((d.timeline || []).map((t) => [t.field, t.date]));
  const decisionDate = d.decisionDate || dates.Approve_d__c || null;
  const f = filing(d.kind, decisionDate);
  // a placeholder contact ("לא ידוע", "unknown") is no name: the cover then asks for one
  const comm = (d.commissioners || []).find((x) => realName(x.name));
  const state = STATE.test(d.authority?.type || '');

  // annexes: the request, the correspondence, and the decision when there is one. Each says where its content comes from,
  // for the annex generator (annexes.js): the request's own mail and file, the family's mail, a decision mail and its letter.
  const annexes = [{ id: 'a1', title: `בקשת ${N} מיום ${day(dates.Request_d__c) || '___'}`, source: { type: 'request' } },
    { id: 'a2', title: `התכתבויות בעניין הבקשה${dates.Request_d__c ? ` החל מיום ${day(dates.Request_d__c)}` : ''}`, source: { type: 'correspondence' } }];
  if (!noAnswer) {
    const ds = letters(d);
    if (ds.length) ds.forEach((x) => annexes.push({ id: `a${annexes.length + 1}`, title: `${decisionName(x)} מיום ${day(x.date)}`, source: x.id ? { type: 'email', emailId: x.id } : { type: 'none' } }));
    else annexes.push({ id: `a${annexes.length + 1}`, title: `החלטת המשיבים${decisionDate ? ` מיום ${day(decisionDate)}` : ''}`, source: { type: 'none' } });
  }
  const A = (i) => `נספח ${annex(i)}`;

  const cover = {
    file: ['עת"מ ', ph('מספר')],
    court: d.court?.key ? [`בית המשפט המחוזי ${COURT_CITY[d.court.key]}`, 'בשבתו כבית משפט לעניינים מנהליים'] : [ph('בית המשפט'), 'בשבתו כבית משפט לעניינים מנהליים'],
    deadline: f.deadline,
    decision: f.decision,
    petitioner: [[b(pr.name || '[שם העותר]'), pr.idNumber ? `, ת.ז. ${pr.idNumber}` : ''], pr.address, pr.phone && `טלפון: ${pr.phone}`, pr.email && `דוא"ל ${pr.email}`].filter(Boolean),
    respondents: [
      [comm ? b(comm.name) : ph('שם הממונה'), `, הממונה על חופש המידע ${inName(auth || 'רשות')}`],
      [ph('שם ראש הרשות'), `, ראש הרשות`],
      [b(auth || '[הרשות]')],
    ],
    respondentLines: [d.authority?.address, ...(state && d.court?.key ? ATTORNEY[d.court.key] : [])].filter(Boolean),
  };

  const blocks = [];
  const lead = (...t) => blocks.push({ lead: t });
  const p = (...t) => blocks.push({ p: t });
  const h = (t) => blocks.push({ h: t });

  lead('מוגשת בזאת עתירה מנהלית לפי חוק חופש המידע, תשנ"ח-1998 (להלן: ', b('"החוק"'), ') ובה מתבקש בית המשפט הנכבד להורות למשיבים, ובכלל זה הממונה על חופש המידע ',
    ...(auth ? [inName(auth)] : ['ב', authT]), `, ${noAnswer ? 'ליתן החלטה כדין ו' : ''}למסור מידע שעניינו ${topic(d.subject)}. העתירה מוגשת לפי פריט מספר 2 לתוספת הראשונה לחוק בתי משפט לענינים מינהליים, תש"ס-2000. סכום אגרה לפי פריט 20 לתוספת לתקנות בתי המשפט (אגרות), תשס"ז-2007 הוא ${pr.courtFee} ש"ח.`
    + (noAnswer ? ' כבר עתה יובהר, כי הלכה למעשה, בבקשה טרם ניתנה החלטה, אף שהמידע שהתבקש לא נמסר עד עצם היום הזה, ולפיכך אין מועד אחרון להגשת העתירה.' : ''));

  h('הצדדים');
  p(pr.bio);
  p(`המשיב 1 הוא הממונה על חופש המידע על פי סעיף 3 לחוק, ${noAnswer ? 'שלא נתן החלטה בבקשה ולא מסר את המידע המבוקש' : 'שהחליט שלא למסור את המידע המבוקש'}. המשיב 2 הוא ראש הרשות הציבורית על פי סעיף 2 לחוק${noAnswer ? ' אשר נדרש היה לנמק מדוע עד עצם היום הזה טרם ניתן מענה לבקשה' : ', וכלל ההתנהלות המתוארת נעשתה תחתיו והוא אחראי לה'}. המשיב 3 הוא `, authT, ' ומהווה רשות ציבורית כהגדרתה בחוק.');

  h('החלק העובדתי');
  if (d.facts?.length && d.generated) d.facts.forEach((x) => p(x));
  else facts(d, dates, { p, N, A, noAnswer, decisionDate });

  h('הטענות המשפטיות');
  if (noAnswer) {
    noAnswerLaw(d, dates, { p, N });
    if (d.answered) notADecision(d, { p, blocks, N });
    if (d.generated) testsLaw(d, { p, blocks });
    else guideRules(d, { p, blocks, noAnswer });
    if (d.answered) balanceBlock(d, { p, blocks });
  } else refusalLaw(d, { p, blocks, N, dates });

  h('סוף דבר');
  if (noAnswer) {
    p(`לפיכך יתבקש בית המשפט הנכבד להורות למשיבים ליתן החלטה כדין ולמסור ${to(N)} את המידע המבוקש, וכן להורות כי בהתאם לתקנה 6א לתקנות חופש המידע (אגרות), התשנ"ט-1999 לא ייגבו אגרות טיפול והפקה.`);
  } else {
    p(`לפיכך, יתבקש בית המשפט הנכבד להורות על בטלות החלטת המשיבים, ולהורות למשיבים למסור ${to(N)} את מלוא המידע המבוקש כמפורט בעתירה זו.`);
    p('לחילופין, יתבקש בית המשפט הנכבד לעשות שימוש בסמכותו לפי סעיף 17(ד) לחוק, ולהורות על מסירת המידע חרף טענות המשיבים.');
    p('כמו כן, וככל שהמשיבים יעמדו על סירובם למסור את המידע המבוקש, מבוקש בזאת כי בית המשפט הנכבד יעשה שימוש בסמכותו לפי סעיף 17(ב) לחוק, ויעיין במלוא המידע המבוקש טרם קבלת החלטה בעתירה.');
  }
  p(`${noAnswer ? 'כמו כן' : 'לסיום'}, יתבקש בית המשפט הנכבד להטיל הוצאות אישיות על משיבים 1 ו-2 כמו גם על המשיב 3, וזאת בסכום שלא יפחת מהסכום הקבוע בפרט 4(ג)(1) לכללי לשכת עורכי הדין (התעריף המינימלי המומלץ), תש"ס-2000 העומד על סך של ${pr.costs} ש"ח בתוספת אגרת בית המשפט וזאת בין היתר נוכח חומרת הנסיבות.`);

  return { cover, blocks, signature: `${pr.name || '[שם העותר]'}, ${N}`, affidavit: affidavit(pr), annexes };
}

// the facts from the record: dates on the request and the family's correspondence
function facts(d, dates, { p, N, A, noAnswer, decisionDate }) {
  if (dates.Request_d__c) p(`ביום ${day(dates.Request_d__c)} הגיש ${N} בקשה למידע לפי חוק חופש המידע לממונה על חופש המידע `, ...(d.authority?.name ? [inName(d.authority.name)] : ['ב', ph('הרשות')]), `, בנושא "${topic(d.subject)}" (מצ"ב ומסומנת כ${A(0)}).`);
  else p(ph(`מועד הגשת הבקשה ותוכנה (${A(0)})`));
  if (dates.Receipt_d__c) p(`ביום ${day(dates.Receipt_d__c)} אישר המשיב 1 את קבלת הבקשה (התכתבות זו והבאות, ${A(1)}).`);
  if (dates.EB_d__c) p(`ביום ${day(dates.EB_d__c)} ניתנה הודעה על הארכת המועד למתן החלטה לפי סעיף 7(ב) לחוק (נכלל ב${A(1)}).`);
  if (dates.EC_d__c) p(`ביום ${day(dates.EC_d__c)} ניתנה הודעה על הארכה נוספת לפי סעיף 7(ג) לחוק (נכלל ב${A(1)}).`);
  if (dates.ETA_d__c) p(`ביום ${day(dates.ETA_d__c)} הודיע המשיב 1 כי פנה לצד שלישי לפי סעיף 13 לחוק (נכלל ב${A(1)}).`);
  // Only the stages, as the user's petitions tell them: not every mail in the thread (forwards, replies to replies).
  // The rest of the correspondence is annex ב' as a whole.
  if (noAnswer) {
    const due = dates.HTL_Legal_Deadline__c;
    p(`${due ? `המועד למתן החלטה לפי החוק חלף ביום ${day(due)}. ` : ''}עד למועד הגשת עתירה זו, לא נמסר כל מענה לבקשת המידע${dates.EB_d__c ? ', גם לא בתום הארכה' : ', ולא ניתנה כל הודעה על ארכה כדין'}.`);
    p(`לפיכך, משחלפו המועדים הקבועים בחוק ולא ניתנה החלטה, לא נותרה ${to(N)} כל ברירה אלא לפנות לבית המשפט הנכבד בעתירה זו.`);
  } else {
    const ds = letters(d);
    if (ds.length) {
      ds.forEach((x, i) => p(`ביום ${day(x.date)} ניתנה ${decisionName(x)} בבקשה (מצ"ב ומסומנת כ${A(2 + i)}${i === ds.length - 1 ? ', להלן: "ההחלטה"' : ''})`
        + (x.sections.length ? `, ובה נדחתה הבקשה${i ? ' בחלקה' : ''} בהסתמך על ${x.sections.length > 1 ? 'סעיפים' : 'סעיף'} ${x.sections.join(', ')} לחוק.` : '.')));
    } else {
      p(`ביום ${day(decisionDate) || '___'} ניתנה החלטת המשיבים בבקשה (מצ"ב ומסומנת כ${A(2)}, להלן: "ההחלטה"), ובה נדחתה הבקשה${d.sections?.length ? ` בהסתמך על ${d.sections.length > 1 ? 'סעיפים' : 'סעיף'} ${d.sections.join(', ')} לחוק` : ''}.`);
    }
    p(`לפיכך, משניתנה החלטה סופית ובהמשך למיצוי ההליכים, לא נותרה ${to(N)} כל ברירה אלא לפנות לבית המשפט הנכבד בעתירה זו.`);
  }
}

// no answer: the user's own paragraphs on section 7, the ongoing failure, fees, and the right to information
function noAnswerLaw(d, dates, { p, N }) {
  p('סעיף 7(ב) לחוק מחייב את הרשות להודיע למבקש על החלטתה ללא שיהוי, ולא יאוחר מ-30 ימים, ומתיר הארכה אחת של 30 ימים במקרה הצורך, ובלבד שהצורך נומק בכתב. הארכה נוספת לפי סעיף 7(ג) לחוק מסורה לראש הרשות, בהחלטה מנומקת שתישלח למבקש בתוך התקופה, ורק אם בשל היקפו או מורכבותו של המידע יש צורך בכך.');
  p(`כאמור בפרק העובדתי, ${N} הגיש ${dates.Request_d__c ? `ביום ${day(dates.Request_d__c)} ` : ''}בקשה למידע לפי החוק. לפיכך היה על המשיבים להשיב לבקשת המידע ולמסור החלטה ללא שיהוי ולכל היותר בתוך 30 ימים. `
    + (dates.EB_d__c ? `המשיבים הודיעו על ארכה לפי סעיף 7(ב) לחוק, אך גם המועד המוארך חלף${dates.HTL_Legal_Deadline__c ? ` ביום ${day(dates.HTL_Legal_Deadline__c)}` : ''} בלא שניתנה החלטה.` : 'המשיבים לא מצאו לנכון להורות על ארכה להשיב על הבקשה, כך גם לא ראש הרשות.'));
  p('אשר למועד: המשיבים לא נתנו החלטה בבקשה. בנסיבות אלה עסקינן במחדל נמשך של הרשות, ולא בהחלטה שממנה נמנה מועד להגשת עתירה. הרשות אינה יכולה ליהנות מחוסר הבהירות שהיא עצמה יצרה.');
  p(`מחוקק המשנה קבע תוצאה מפורשת להפרה מסוג זה: לפי תקנה 6א לתקנות חופש המידע (אגרות), התשנ"ט-1999, רשות ציבורית שלא טיפלה בבקשה במועדים הקבועים בחוק, לרבות אם לא האריכה את המועדים לפי סעיף 7 לחוק, לא תגבה אגרות טיפול והפקה. ${N} מבקש כי בית המשפט הנכבד יורה במפורש על החלת התקנה בענייננו.`);
  p('חשיבות הזכות לקבל מידע מרשויות הציבור ומעמדה כזכות יסוד בחברה דמוקרטית הודגשו פעמים רבות בפסיקת בית המשפט העליון (ראו למשל עע"ם 9135/03 ', b('המועצה להשכלה גבוהה נ\' הוצאת עיתון הארץ'), ' (בית המשפט העליון, 19.1.2006); עע"ם 9341/05 ', b('התנועה לחופש המידע נ\' רשות החברות הממשלתיות'), ' (בית המשפט העליון, 19.5.2009)).');
}

// A refusal: the grounds were named once, in the facts; here each ground gets its own sub-heading (the guide's name for
// it, as in "סוד מסחרי") and only what the user picked from the guide, written as sentences. A ground with nothing picked
// and no argument written gets one line to fill in, not empty sections.
function refusalLaw(d, { p, blocks, N = 'העותר', dates = {} }) {
  lateDecision(d, dates, { p, blocks, N });
  testsLaw(d, { p, blocks });
  balanceBlock(d, { p, blocks });
}

// each argument under its own sub-heading: the guide's test, the decided cases, the application
function testsLaw(d, { p, blocks }) {
  for (const t of d.tests || []) {
    // without a model the title is the section ("9(ב)(4)"); a model writes a name for the argument ("דיונים פנימיים")
    const isRef = /^\d{1,2}[א-ת]?\(/.test(t.title || '');
    blocks.push({ sub: [isRef ? (t.heading ? `${t.heading} (סעיף ${t.title})` : `סעיף ${t.title}`) : (t.title || '')] });
    const before = blocks.length;
    guideParagraphs(t, p);
    for (const a of [].concat(t.application || [])) if (a) p(a);
    if (blocks.length === before) p(ph(`הטיעון לגבי ${isRef ? `סעיף ${t.title}` : t.title}: מדוע העילה אינה חלה על המידע המבוקש`));
  }
}

// No answer, though the authority replied: in the user's words (his מפ"י petition, paras. 15 and 35), its replies are
// no decision, and what is still missing is listed item by item (what was delivered in full is left out)
const DELIVERED = { partial: 'נמסר באופן חלקי', none: 'לא נמסר' };
function notADecision(d, { p, blocks, N }) {
  blocks.push({ sub: ['המענים החלקיים אינם החלטה בבקשה'] });
  p('בהודעות המשיבים אין כל טענה משפטית מדוע לא יימסר המידע המבוקש, ולפיכך אין לראות בהן משום החלטה שלא למסור, או למסור באופן חלקי, את המידע המבוקש. מסירת חלק מן המידע, בלא כל התייחסות ליתרתו ובלא עילה שבדין, אינה מהווה החלטה כנדרש בסעיף 7 לחוק.');
  const open = (d.items || []).filter((x) => x.delivered !== 'full');
  if (!open.length) return;
  p(`לפיכך ולמען הסדר הטוב, להלן פרטי המידע שהתבקשו וטרם נמסרו ${to(N)}, וזאת ללא כל עילה:`);
  open.forEach((x) => p(`${sentence(x.item)}: ${DELIVERED[x.delivered] || 'לא נמסר'}${x.note ? `. ${sentence(x.note)}` : ''}.`));
}

// A decision given after the legal deadline (with its extensions) breached section 7 even if it is a decision: the user's
// own section 7 paragraphs, and regulation 6a (no handling fees). The first decision counts: a later one only adds.
export function lateBy(d, dates = {}) {
  const due = dates.HTL_Legal_Deadline__c;
  const first = [...(d.decisions || []).map((x) => x.date), d.decisionDate].filter(Boolean).sort()[0];
  if (!due || !first || first <= due) return null;
  return { due, first, days: Math.round((new Date(first) - new Date(due)) / 864e5) };
}

function lateDecision(d, dates, { p, blocks, N }) {
  const late = lateBy(d, dates);
  if (!late) return;
  blocks.push({ sub: ['איחור במתן ההחלטה (סעיף 7 לחוק)'] });
  p('סעיף 7(ב) לחוק מחייב את הרשות להודיע למבקש על החלטתה ללא שיהוי, ולא יאוחר מ-30 ימים, ומתיר הארכה אחת של 30 ימים במקרה הצורך, ובלבד שהצורך נומק בכתב. הארכה נוספת לפי סעיף 7(ג) לחוק מסורה לראש הרשות, בהחלטה מנומקת שתישלח למבקש בתוך התקופה, ורק אם בשל היקפו או מורכבותו של המידע יש צורך בכך.');
  p(`בענייננו, ${N} הגיש את בקשתו ${dates.Request_d__c ? `ביום ${day(dates.Request_d__c)}` : ''}${dates.EC_d__c ? ', המועד הוארך גם לפי סעיף 7(ג) לחוק' : dates.EB_d__c ? ', המועד הוארך לפי סעיף 7(ב) לחוק' : ''}, והמועד האחרון למתן החלטה לפי החוק חלף ביום ${day(late.due)}. ואולם, ההחלטה ניתנה רק ביום ${day(late.first)}, באיחור של ${late.days} ימים מעבר למועדים הקבועים בחוק. בכך הפרו המשיבים את חובתם לפי סעיף 7 לחוק.`);
  p(`מחוקק המשנה קבע תוצאה מפורשת להפרה מסוג זה: לפי תקנה 6א לתקנות חופש המידע (אגרות), התשנ"ט-1999, רשות ציבורית שלא טיפלה בבקשה במועדים הקבועים בחוק לא תגבה אגרות טיפול והפקה. ${N} מבקש כי בית המשפט הנכבד יורה במפורש על החלת התקנה בענייננו, וכי ייתן משקל לאיחור בפסיקת ההוצאות.`);
}

// Sections 10 and 11: a fixed block in the user's own words (his מפ"י petition, paragraphs 48-51 and 57), not guide
// material and not a model's choice. Whether the decision weighed the interests or partial disclosure decides the
// application: if it did not, the fixed application; if it did, a model's answer to it, or a line to fill in.
function balanceBlock(d, { p, blocks }) {
  // the 9(ב) wording only when every ground is 9(ב); no grounds at all (a petition on no answer) takes the general one
  const nine = !!d.sections?.length && d.sections.every((s) => /^9\(ב\)/.test(s));
  blocks.push({ sub: ['חובת האיזון והמסירה החלקית (סעיפים 10 ו-11 לחוק)'] });
  p(nine
    ? 'אף אם הייתה מתקיימת עילת הסירוב הנטענת, הרי שנוסחו של סעיף 9(ב) לחוק קובע כי "רשות ציבורית אינה חייבת למסור מידע שהוא אחד מאלה". הפעלת שיקול הדעת אינה אלא חובה, ובכלל זה השיקולים המנויים בסעיפים 10 ו-11 לחוק.'
    : 'אף אם הייתה מתקיימת עילת הסירוב הנטענת, תחולתם של הסייגים שבסעיפים 8 ו-9 לחוק אינה מוחלטת, ועל הרשות לשקול בכל מקרה את השיקולים המנויים בסעיפים 10 ו-11 לחוק.',
  ' בית המשפט העליון עמד על תחולתם של סעיפים 10 ו-11 לחוק בעע"מ 3300/11 ', b('מדינת ישראל - משרד הביטחון נ\' גישה - מרכז לשמירה על הזכות לנוע'),
  ', ובלשונו של כב\' השופט עמית (כתוארו אז): "ניתן לומר כי סעיף 10 עניינו בסבירות וסעיף 11 עניינו במידתיות. סעיפים אלה באים לומר לנו כי לא די בכך שהמידע המבוקש נכנס בגדר אחד הסייגים על מנת לפטור את הרשות מגילוי המידע. תחולתם של הסייגים בסעיפים 9-8 אינה מוחלטת, והמלאכה לעולם תהא מלאכת שקילה ואיזונים".');
  p('ר\' גם עת"מ 43334-02-17 ', b('בן כספית נ\' עיריית ירושלים'), '; עת"מ 1591-01-17 ', b('התנועה לחופש המידע נ\' משרד ראש הממשלה'),
    '; עת"מ 11259-08-15 ', b('הצלחה - התנועה הצרכנית לקידום חברה כלכלית הוגנת נ\' עיריית חיפה'), '.');
  if (!d.balanceSaid) {
    // the user's own paragraph on a decision that never looked at ss. 10-11 (his petition against מפ"י, para. 39)
    p('כך קבע לאחרונה בית המשפט המחוזי בירושלים ביחס להחלטת רשות לדחות בקשת מידע מבלי שבחנה את הבקשה בראי הוראות סעיפים 10 ו-11 לחוק: "עיון בהחלטת הדחייה של המשיבה, ובתגובה המקדמית שהוגשה במסגרת העתירה, לא מעלה ולו ברמז שסוגיה זו נבחנה" (עת"מ (ירושלים) 48436-01-24 ',
      b('או.די.או קולר דיסקברי בע"מ נ\' יחידת האפוטרופוס הכללי והממונה על ענייני ירושה'), ' (14/10/2024)). ור\' גם פס\' 25 לפסק דינה של כב\' השופטת חיות (כתוארה אז) בעע"מ 9135/03 ',
      b('המועצה להשכלה הגבוהה נ\' הוצאת עיתון "הארץ" בע"מ'), ' (19/1/2006).');
    p('יישום הוראות סעיפים 10 ו-11 לחוק בענייננו מוביל למסקנה ברורה כי המשיבים כלל לא הפעילו את שיקול הדעת המתחייב מהם, ולא שקלו את מכלול השיקולים הרלוונטיים שהיה עליהם לשקול בטרם החליטו שלא למסור את המידע המבוקש.');
    p('החלטת המשיבים אינה מתייחסת לאינטרס הציבורי בגילוי המידע או לאינטרס של העותר בו, אינה מאזנת ביניהם לבין עילת הסירוב הנטענת, ואינה בוחנת אם ניתן למסור את המידע באופן חלקי, תוך השמטת פרטים או עריכת שינויים, כמצוות סעיף 11 לחוק. בכך פעלו המשיבים בניגוד לחובתם לפי סעיפים 10 ו-11 לחוק, ותוך הפעלת שיקול דעת חסר ובלתי תקין.');
    // what the petitioner's interest is in this case, from his request and letters (the model's paragraph, when written)
    for (const x of d.interest || []) p(x);
  } else if (d.balance?.length) {
    d.balance.forEach((x) => p(x));
  } else {
    p(ph(`ההחלטה מתייחסת לאיזון או למסירה חלקית ("${d.balanceSaid}"): מדוע האיזון שנערך אינו מספק`));
  }
}

// the rule, then each decided case as a sentence with its citation, as the user writes them ("כך, ... (עע"מ ...)")
function guideParagraphs(t, p) {
  // A test the guide states with its own case law is printed in the guide's words, with its rulings, and the model's
  // restatement is left out (the two side by side read as two tests). A guide passage with no rulings is commentary, not
  // a test (and may even argue the authority's side, or point to another chapter): the model's framing stands instead.
  const tested = (t.rules || []).filter((r) => r.rulings?.length);
  if (tested.length) for (const r of tested) p(sentence(r.text), ...cites(r.rulings));
  else if (t.rule) p(t.rule);
  // the cases that show the test first, then those the respondents may raise, each with what sets this case apart
  const ex = [...(t.examples || [])].sort((a, b) => (a.role === 'distinguish') - (b.role === 'distinguish'));
  let support = 0;
  ex.forEach((e) => {
    const point = e.point && !restates(e.point, e.item.text) ? ` ${e.point}` : '';
    if (e.role === 'distinguish') p('אמנם, ', sentence(exampleSentence(e.item.text)), ...cites(e.item.rulings), point);
    else p(support++ ? 'וכן, ' : 'כך, ', sentence(exampleSentence(e.item.text)), ...cites(e.item.rulings), point);
  });
}

// a point that only says again what the guide's description said (most of its words are already there)
export function restates(point, text) {
  const words = (s) => String(s || '').replace(/[^א-תa-z0-9\s]/gi, ' ').split(/\s+/).filter((w) => w.length > 2);
  const pw = words(point);
  if (!pw.length) return true;
  const tw = new Set(words(text));
  return pw.filter((w) => tw.has(w)).length / pw.length >= 0.6;
}

// a contact's name that is a name, not a placeholder left by an import
export const realName = (n) => !!String(n || '').trim() && !/^(?:\s*(?:לא ידוע|unknown|n\/?a|\?+|-+)\s*)+$/i.test(String(n));

// no answer: what the user picked from the guide on the deadlines, after the fixed paragraphs
function guideRules(d, { p, noAnswer }) {
  if (noAnswer) for (const t of d.tests || []) guideParagraphs(t, p);
}

// a sentence ends once: the citation in brackets carries the full stop
const sentence = (s) => String(s || '').trim().replace(/[.\s]+$/, '');
const cites = (rulings = []) => (rulings.length ? [' (', ...rulings.flatMap((r, i) => [i ? '; ' : '', b(sentence(r.text))]), ').'] : ['.']);

function affidavit(pr) {
  return {
    lines: [
      `אני הח"מ, ${pr.name || '[שם]'}${pr.idNumber ? `, ת.ז. ${pr.idNumber}` : ''}, לאחר שהוזהרתי כי עלי לומר את האמת וכי אהיה צפוי לעונשים הקבועים בחוק אם לא אעשה כן, מצהיר בזאת כדלקמן:`,
    ],
    items: [
      'אני עושה תצהיר זה בתמיכה לעתירה, כמפורט בגוף העתירה.',
      'אני מצהיר שכל העובדות המפורטות בעתירה הן אמת למעט היכן שצויין במפורש כי הדבר על פי מיטב ידיעת העותר.',
      'אני מצהיר כי הטענות המשפטיות המפורטות בעתירה הן אמת על פי הבנתי והעצות המשפטיות שקיבלתי.',
      'זהו שמי, זו חתימתי ותוכן תצהירי אמת.',
    ],
    verification: `הנני מאשר בזה כי ביום _________ התייצב בפני, עו"ד _______________, ${pr.name || '[שם]'}${pr.idNumber ? ` נושא ת.ז. ${pr.idNumber}` : ''} ולאחר שהזהרתיו לומר אמת וכי יהיה צפוי לעונשים הקבועים בחוק אם לא יעשה כן, אישר את אמיתות תצהירו לעיל וחתם עליו.`,
  };
}
