import { test } from 'node:test';
import assert from 'node:assert/strict';
import { petitionDoc, filing, day, annex, topic, exampleSentence } from '../src/template.js';
import { COURTS } from '../src/courts.js';

const text = (t) => (t || []).map((x) => (typeof x === 'string' ? x : x.b || (x.ph ? `[${x.ph}]` : ''))).join('');
const all = (doc) => doc.blocks.map((b) => (b.h ? `# ${b.h}` : text(b.p || b.lead || b.sub))).join('\n');

const BASE = {
  kind: 'no-answer', subject: 'חוק נתוני תקשורת', court: { key: 'telaviv', ...COURTS.telaviv },
  authority: { name: 'משרד המשפטים', type: 'משרד ממשלתי', address: 'צלאח א-דין 29, ירושלים' },
  commissioners: [{ name: 'פלונית אלמונית' }],
  timeline: [{ field: 'Request_d__c', date: '2026-09-10' }, { field: 'HTL_Legal_Deadline__c', date: '2026-10-10' }],
  messages: [], tests: [], sections: [], facts: [], generated: false,
};
const PROFILE = { name: 'גיא זומר', idNumber: '000000000', address: 'רחוב 1, ת"א', phone: '050-0000000', email: 'x@example.com' };

test('dates are written d.m.yyyy without leading zeros; annexes are Hebrew letters', () => {
  assert.equal(day('2026-09-05'), '5.9.2026');
  assert.equal(day(null), null);
  assert.deepEqual([0, 1, 2].map(annex), ["א'", "ב'", "ג'"]);
});

test('filing deadline: 45 days after a decision (as in the corpus: 26.10.2025 → 10.12.2025); none for no answer', () => {
  assert.deepEqual(filing('refusal', '2025-10-26'), { deadline: '10.12.2025', decision: '26.10.2025' });
  assert.deepEqual(filing('no-answer', null), { deadline: 'לא רלוונטי', decision: null });
});

test('no answer: the house structure, the fixed opening and remedies, no "צו על תנאי"', () => {
  const doc = petitionDoc(BASE, PROFILE);
  const s = all(doc);
  assert.deepEqual(doc.blocks.filter((b) => b.h).map((b) => b.h), ['הצדדים', 'החלק העובדתי', 'הטענות המשפטיות', 'סוף דבר']);
  assert.match(text(doc.blocks[0].lead), /^מוגשת בזאת עתירה מנהלית לפי חוק חופש המידע, תשנ"ח-1998/);
  assert.match(text(doc.blocks[0].lead), /אין מועד אחרון להגשת העתירה/);
  assert.match(s, /ביום 10\.9\.2026 הגיש העותר בקשה למידע/);
  assert.match(s, /חלף ביום 10\.10\.2026/);
  assert.match(s, /סעיף 7\(ב\) לחוק מחייב/);
  assert.match(s, /תקנה 6א לתקנות חופש המידע \(אגרות\)/);
  assert.match(s, /פרט 4\(ג\)\(1\) לכללי לשכת עורכי הדין .* 8,469 ש"ח/);
  assert.doesNotMatch(s, /צו על תנאי/);
  assert.equal(doc.cover.deadline, 'לא רלוונטי');
  assert.deepEqual(doc.cover.court, ['בית המשפט המחוזי תל אביב', 'בשבתו כבית משפט לעניינים מנהליים']);
});

test('the cover: the petitioner from the profile, numbered respondents, the district attorney for a state body', () => {
  const doc = petitionDoc(BASE, PROFILE);
  assert.equal(text(doc.cover.petitioner[0]), 'גיא זומר, ת.ז. 000000000');
  assert.equal(doc.cover.respondents.length, 3);
  assert.match(text(doc.cover.respondents[0]), /פלונית אלמונית, הממונה על חופש המידע במשרד המשפטים/);
  assert.ok(doc.cover.respondentLines.some((l) => l.includes('פרקליטות מחוז ת"א אזרחי')));
  assert.equal(doc.signature, 'גיא זומר, העותר');
  assert.match(doc.affidavit.lines[0], /גיא זומר, ת\.ז\. 000000000/);
  // a local authority is not represented by the state attorney
  const local = petitionDoc({ ...BASE, authority: { name: 'עיריית חולון', type: 'רשות מקומית' } }, PROFILE);
  assert.ok(!local.cover.respondentLines.some((l) => l.includes('פרקליטות')));
});

test('without a profile the personal details are left to fill in', () => {
  const doc = petitionDoc(BASE, {});
  assert.match(text(doc.cover.petitioner[0]), /\[שם העותר\]/);
  assert.equal(doc.cover.petitioner.length, 1);
});

test('refusal: decision date, 45-day deadline, a sub-heading per ground with guide citations, tiered remedies', () => {
  const d = {
    ...BASE, kind: 'refusal', decisionDate: '2026-10-01', sections: ['9(ב)(4)'],
    tests: [{ title: '9(ב)(4)', heading: 'דיונים פנימיים', rule: '', application: '', rules: [],
      examples: [{ point: '', item: { text: 'פרוטוקולים של ועדה', rulings: [{ text: 'עע"מ 3908/11 מדינת ישראל נ\' דעקה' }] } }] }],
  };
  const doc = petitionDoc(d, PROFILE);
  const s = all(doc);
  assert.equal(doc.cover.deadline, '15.11.2026');
  assert.equal(doc.cover.decision, '1.10.2026');
  assert.ok(doc.blocks.some((b) => b.sub && text(b.sub) === 'דיונים פנימיים (סעיף 9(ב)(4))'));
  assert.ok(s.includes('כך, פרוטוקולים של ועדה (עע"מ 3908/11'));
  assert.ok(!s.includes('יישום לענייננו'));
  // the ground is named once in the facts and once as the sub-heading, not again in an opening sentence
  assert.equal(s.split('9(ב)(4)').length - 1, 2);
  assert.match(s, /סעיף 17\(ד\)/);
  assert.match(s, /סעיף 17\(ב\)/);
  assert.equal(doc.annexes.length, 3);
});

test('Hebrew joins: "לעותר", not "להעותר"; the costs sentence names respondent 3', () => {
  const s = all(petitionDoc(BASE, PROFILE));
  assert.doesNotMatch(s, /להעותר/);
  assert.match(s, /לעותר את המידע המבוקש/);
  assert.match(s, /כמו גם על המשיב 3, וזאת/);
  assert.equal(text(petitionDoc(BASE, PROFILE).cover.file), 'עת"מ [מספר]');
});

test('every district attorney line has an address, email and fax', () => {
  for (const key of ['telaviv', 'jerusalem', 'center', 'haifa', 'north', 'south']) {
    const doc = petitionDoc({ ...BASE, court: { key, ...COURTS[key] } }, PROFILE);
    const lines = doc.cover.respondentLines.join('\n');
    assert.match(lines, /כולם באמצעות פרקליטות מחוז .*\d/, key);
    assert.match(lines, /באמצעות דוא"ל: \S+@justice\.gov\.il, פקס: 02-\d{7}/i, key);
  }
});

test('refusal: a ground with nothing picked gets one line to fill in; each decision letter is its own fact and annex', () => {
  const d = {
    ...BASE, kind: 'partial', decisionDate: '2022-11-02', sections: ['9(ב)(4)'], tests: [{ title: '9(ב)(4)', rules: [], examples: [] }],
    decisions: [
      { date: '2022-07-14', subject: 'החלטה חלקית: בקשה', sections: [], files: [{ title: 'החלטה חלקית' }] },
      { date: '2022-11-02', subject: 'החלטה משלימה בבקשה', sections: ['9(ב)(4)'], files: [{ title: 'החלטה משלימה' }] },
      { date: '2022-11-06', subject: 'החלטה משלימה בבקשה', sections: [], files: [] },
    ],
  };
  const doc = petitionDoc(d, PROFILE);
  const s = all(doc);
  assert.ok(s.includes('ביום 14.7.2022 ניתנה החלטה חלקית בבקשה (מצ"ב ומסומנת כנספח ג\').'));
  assert.ok(s.includes('ביום 2.11.2022 ניתנה החלטה משלימה בבקשה (מצ"ב ומסומנת כנספח ד\', להלן: "ההחלטה"), ובה נדחתה הבקשה בחלקה בהסתמך על סעיף 9(ב)(4) לחוק.'));
  assert.equal(s.split('[הטיעון לגבי סעיף 9(ב)(4)').length - 1, 1);
  assert.deepEqual(doc.annexes.map((a) => a.title).slice(2), ['החלטה חלקית מיום 14.7.2022', 'החלטה משלימה מיום 2.11.2022']);
});

test('topic: the request topic without mail prefixes and our reference number', () => {
  assert.equal(topic('Subject: Re: בקשת מידע בנושא נציבות אנשים עם מוגבלות - מספרנו 6134344323268608'), 'נציבות אנשים עם מוגבלות');
  assert.equal(topic('בקשת חופש מידע - שירות מילואים של סטודנטים'), 'שירות מילואים של סטודנטים');
  assert.equal(topic('חוק נתוני תקשורת'), 'חוק נתוני תקשורת');
});

test('a model-written ground keeps its own title as the sub-heading', () => {
  const d = { ...BASE, kind: 'refusal', decisionDate: '2026-10-01', sections: ['9(ב)(4)'], generated: true,
    tests: [{ title: 'המידע אינו דיון פנימי', rules: [], examples: [], application: 'ההתכתבות נערכה עם גורם חיצוני.' }] };
  const doc = petitionDoc(d, PROFILE);
  assert.ok(doc.blocks.some((b) => b.sub && text(b.sub) === 'המידע אינו דיון פנימי'));
  assert.ok(all(doc).includes('ההתכתבות נערכה עם גורם חיצוני.'));
});

test('a guide example "situation – holding" becomes one sentence without the dash', () => {
  const t = 'ועדות שפעילותן נפסקה בטרם הסתיימה – בית-המשפט העליון הורה לחשוף דיונים של ועדה פנימית.';
  assert.equal(exampleSentence(t), 'בעניין ועדות שפעילותן נפסקה בטרם הסתיימה, בית-המשפט העליון הורה לחשוף דיונים של ועדה פנימית.');
  assert.equal(exampleSentence('בלי מקף כאן'), 'בלי מקף כאן');
});

test('sections 10-11: a fixed block; the fixed application when the decision did not weigh the interests', () => {
  const d = { ...BASE, kind: 'refusal', decisionDate: '2026-10-01', sections: ['9(ב)(4)'], tests: [], balanceSaid: null, balance: [] };
  const s = all(petitionDoc(d, PROFILE));
  assert.ok(s.includes('אינה חייבת למסור מידע שהוא אחד מאלה'));
  assert.ok(s.includes('עע"מ 3300/11 מדינת ישראל - משרד הביטחון נ\' גישה'));
  assert.ok(s.includes('החלטת המשיבים אינה מתייחסת לאינטרס הציבורי'));
});

test('sections 10-11: when the decision did weigh them, the model\'s answer or one line to fill in, not the fixed application', () => {
  const base = { ...BASE, kind: 'refusal', decisionDate: '2026-10-01', sections: ['9(ב)(4)'], tests: [], balanceSaid: 'להלן פרפרזה רחבה' };
  const filled = all(petitionDoc({ ...base, balance: ['הפרפרזה אינה מחליפה את המסמכים עצמם.'] }, PROFILE));
  assert.ok(filled.includes('הפרפרזה אינה מחליפה את המסמכים עצמם.'));
  assert.ok(!filled.includes('החלטת המשיבים אינה מתייחסת לאינטרס הציבורי'));
  const empty = all(petitionDoc({ ...base, balance: [] }, PROFILE));
  assert.ok(empty.includes('[ההחלטה מתייחסת לאיזון או למסירה חלקית ("להלן פרפרזה רחבה")'));
});

test('a decision after the legal deadline: section 7 and regulation 6a come before the grounds', () => {
  const d = { ...BASE, kind: 'partial', decisionDate: '2022-11-02', decisions: [{ date: '2022-07-14' }, { date: '2022-11-02' }], sections: ['9(ב)(4)'],
    timeline: [{ field: 'Request_d__c', date: '2021-12-19' }, { field: 'EC_d__c', date: '2022-02-15' }, { field: 'HTL_Legal_Deadline__c', date: '2022-03-17' }],
    tests: [{ title: 'דיונים פנימיים', rules: [], examples: [], application: 'יישום.' }], generated: true };
  const t = all(petitionDoc(d, PROFILE));
  assert.match(t, /איחור במתן ההחלטה \(סעיף 7 לחוק\)/);
  assert.match(t, /חלף ביום 17\.3\.2022\. ואולם, ההחלטה ניתנה רק ביום 14\.7\.2022, באיחור של 119 ימים/);
  assert.match(t, /תקנה 6א/);
  assert.ok(t.indexOf('איחור במתן') < t.indexOf('דיונים פנימיים'));
  // on time: nothing
  const onTime = all(petitionDoc({ ...d, decisions: [{ date: '2022-03-01' }], decisionDate: '2022-03-01' }, PROFILE));
  assert.doesNotMatch(onTime, /איחור במתן/);
});

test('decided cases: supporting first, then those to distinguish; a point that restates the case is left out; one full stop', () => {
  const item = (text, cite) => ({ text, rulings: [{ text: cite }] });
  const d = { ...BASE, kind: 'refusal', decisionDate: '2026-10-01', sections: ['9(ב)(4)'], generated: true,
    tests: [{ title: 'דיונים פנימיים', rules: [], application: 'יישום.', examples: [
      { role: 'distinguish', point: 'ואולם שם נמסרה תמצית מורחבת, ואילו בענייננו נמסרה פרפרזה של שורה.', item: item('תמצית מורחבת – אושרה', 'עע"מ 1/10 א נ\' ב (2011).') },
      { role: 'support', point: 'מסקנות בירור פנימי יש לגלות', item: item('מסקנות בירור פנימי – יש לגלות את המסקנות', 'עת"מ 2/20 ג נ\' ד.') },
    ] }] };
  const t = all(petitionDoc(d, PROFILE));
  assert.ok(t.indexOf('כך, בעניין מסקנות בירור') < t.indexOf('אמנם, בעניין תמצית מורחבת'));
  assert.doesNotMatch(t, /\.\)\./);
  assert.match(t, /\(עת"מ 2\/20 ג נ' ד\)\.(?! מסקנות)/);
  assert.match(t, /ואולם שם נמסרה תמצית מורחבת/);
});

test('a placeholder commissioner name ("לא ידוע") is no name on the cover', () => {
  const doc = petitionDoc({ ...BASE, commissioners: [{ name: 'לא ידוע לא ידוע' }] }, PROFILE);
  assert.ok(doc.cover.respondents[0][0].ph);
  const named = petitionDoc({ ...BASE, commissioners: [{ name: 'לא ידוע' }, { name: 'פלונית' }] }, PROFILE);
  assert.equal(named.cover.respondents[0][0].b, 'פלונית');
});

test('Hebrew "ב" before a name with ה; the topic without "בקשה לפי חוק חופש המידע"; personal costs on a refusal too', async () => {
  const { inName } = await import('../src/template.js');
  assert.equal(inName('המרכז למיפוי ישראל'), 'במרכז למיפוי ישראל');
  assert.equal(inName('משרד המשפטים'), 'במשרד המשפטים');
  assert.equal(topic('בקשה לפי חוק חופש המידע - התכתבויות וסיכומים'), 'התכתבויות וסיכומים');
  const d = { ...BASE, kind: 'refusal', decisionDate: '2025-10-26', sections: ['9(ב)(4)'], authority: { name: 'המרכז למיפוי ישראל' }, tests: [] };
  const doc = petitionDoc(d, PROFILE);
  const t = all(doc);
  assert.match(t, /הממונה על חופש המידע במרכז למיפוי ישראל/);
  assert.doesNotMatch(t, /בהמרכז/);
  assert.match(t, /הוצאות אישיות על משיבים 1 ו-2/);
  assert.match(text(doc.cover.respondents[0]), /במרכז למיפוי ישראל/);
});

test('ss. 10-11 not weighed: the user\'s own rulings (או.די.או, 9135/03) next to 3300/11', () => {
  const d = { ...BASE, kind: 'refusal', decisionDate: '2025-10-26', sections: ['9(ב)(4)'], tests: [], balanceSaid: null };
  const t = all(petitionDoc(d, PROFILE));
  assert.match(t, /48436-01-24/);
  assert.match(t, /9135\/03/);
  assert.match(t, /3300\/11/);
  const said = all(petitionDoc({ ...d, balanceSaid: 'פרפרזה', balance: ['תשובה.'] }, PROFILE));
  assert.doesNotMatch(said, /48436-01-24/);
});

test('a test from the guide is printed alone; the model\'s restatement only when the guide gave none', () => {
  const base = { ...BASE, kind: 'refusal', decisionDate: '2025-10-26', sections: ['9(ב)(4)'], generated: true, balanceSaid: 'x', balance: ['y.'] };
  const withRule = all(petitionDoc({ ...base, tests: [{ title: 'ת', rule: 'ניסוח המודל', rules: [{ text: 'לשון המדריך', rulings: [{ text: 'עת"מ 1-01-20' }] }], examples: [], application: ['יישום.'] }] }, PROFILE));
  assert.match(withRule, /לשון המדריך \(עת"מ 1-01-20\)\./);
  assert.doesNotMatch(withRule, /ניסוח המודל/);
  const noRule = all(petitionDoc({ ...base, tests: [{ title: 'ת', rule: 'ניסוח המודל', rules: [], examples: [], application: ['יישום.'] }] }, PROFILE));
  assert.match(noRule, /ניסוח המודל/);
});

test('no answer though the authority replied: "not a decision", the items still missing, the argument, ss. 10-11', () => {
  const d = { ...BASE, kind: 'no-answer', generated: true, answered: true, sections: [],
    items: [{ item: 'כל פרוטוקול של ועדת המחירים', delivered: 'partial', note: 'לא נמסר פרוטוקול מיום 27.3.2024' },
      { item: 'רשימת מאגרי המידע', delivered: 'none', note: '' }, { item: 'רשימת המכירות', delivered: 'full', note: '' }],
    tests: [{ title: 'הקצאת משאבים בלתי סבירה', rule: 'סעיף 8(1) לחוק.', rules: [], examples: [], application: ['הרשות לא פירטה שעות.'] }] };
  const t = all(petitionDoc(d, PROFILE));
  assert.match(t, /המענים החלקיים אינם החלטה בבקשה/);
  assert.match(t, /אין לראות בהן משום החלטה/);
  assert.match(t, /כל פרוטוקול של ועדת המחירים: נמסר באופן חלקי\. לא נמסר פרוטוקול מיום 27\.3\.2024\./);
  assert.match(t, /רשימת מאגרי המידע: לא נמסר\./);
  assert.doesNotMatch(t, /רשימת המכירות:/);
  assert.match(t, /הקצאת משאבים בלתי סבירה\nסעיף 8\(1\) לחוק\.\nהרשות לא פירטה שעות\./);
  assert.match(t, /סעיפים 10 ו-11/);
  assert.doesNotMatch(t, /נוסחו של סעיף 9\(ב\)/);
  // no reply at all: none of it
  const silent = all(petitionDoc({ ...d, answered: false, items: [], tests: [] }, PROFILE));
  assert.doesNotMatch(silent, /אינם החלטה|סעיפים 10 ו-11/);
});

test('a guide passage with no rulings is commentary: the model\'s framing stands; the interest paragraph joins ss. 10-11', () => {
  const d = { ...BASE, kind: 'refusal', decisionDate: '2025-10-26', sections: ['8(1)'], generated: true, balanceSaid: null,
    interest: ['המידע נועד למיצוי הליכים משפטיים נגד הרשות.'],
    tests: [{ title: 'הקצאת משאבים', rule: 'מסגרת המודל.', rules: [{ text: 'בית-המשפט אינו רשאי להיכנס לנעלי הרשות. ראו הרחבה בפרק 16.2', rulings: [] }], examples: [], application: ['יישום.'] }] };
  const t = all(petitionDoc(d, PROFILE));
  assert.match(t, /מסגרת המודל\./);
  assert.doesNotMatch(t, /אינו רשאי להיכנס לנעלי הרשות/);
  assert.match(t, /שיקול דעת חסר ובלתי תקין\.\nהמידע נועד למיצוי הליכים משפטיים נגד הרשות\./);
});
