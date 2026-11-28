import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify, timeline, findSections, material, strayCitations, assemble, plain, guideMaterial, recipients, ours, bodiesOf, prose, groundName } from '../src/petition.js';
import { COURTS } from '../src/courts.js';
import * as guide from '../src/guide.js';

const TOKEN = 'x'.repeat(43);

test('classify: a decision on record is a refusal, none with the deadline passed is no answer', () => {
  const c = { Id: 'A', HTL_Legal_Deadline__c: '2026-10-10' };
  assert.equal(classify(c, [], '2026-11-05').kind, 'no-answer');
  assert.equal(classify(c, [], '2026-11-05').early, undefined);
  assert.equal(classify({ ...c, Approve_d__c: '2026-10-01' }, [], '2026-11-05').kind, 'refusal');
  assert.equal(classify(c, [{ Id: 'B', HTL_Email_Type__c: 'החלטה או מענה' }], '2026-11-05').kind, 'refusal');
  // the request itself typed as a decision does not count, only a linked reply
  assert.equal(classify({ ...c, HTL_Email_Type__c: 'החלטה או מענה' }, [{ Id: 'A', HTL_Email_Type__c: 'החלטה או מענה' }], '2026-11-05').kind, 'no-answer');
  const early = classify({ Id: 'A', HTL_Legal_Deadline__c: '2026-12-01' }, [], '2026-11-05');
  assert.equal(early.early, true);
});

test('timeline keeps the dates that are set, in date order', () => {
  const t = timeline({ Request_d__c: '2026-09-10', HTL_Legal_Deadline__c: '2026-10-10', EB_d__c: '2026-10-08', Receipt_d__c: null });
  assert.deepEqual(t.map((x) => x.field), ['Request_d__c', 'EB_d__c', 'HTL_Legal_Deadline__c']);
});

test('findSections reads refusal grounds out of a decision letter', () => {
  const letter = 'הבקשה נדחית בהתאם לסעיף 9(ב)(4) לחוק, וכן לפי סעיפים 9(א)(3) ו-14(ד). המועד הוארך לפי סעיף 7(ב). ס\' 8(4) חל.';
  assert.deepEqual(findSections(letter).sort(), ['14(ד)', '8(4)', '9(א)(3)', '9(ב)(4)'].sort());
  assert.deepEqual(findSections('אין כאן סעיפים'), []);
  assert.deepEqual(findSections('בהתאם לסעיף 17 לחוק'), []);
});

const EXAMPLES = {
  clause: '9(ב)(4)',
  sections: [{ sectionRef: '9(ב)(4)', heading: 'דיונים פנימיים', anchorUrl: 'https://foiguide.org.il/x#a', chapterUrl: 'https://foiguide.org.il/x',
    examples: [{ description: 'פרוטוקולים של ועדה', outcome: 'rejected',
      rulings: [{ footnoteId: '1', text: 'עע"מ 3908/11 מדינת ישראל נ\' דעקה (20.3.2012)', links: ['https://example.org/1'] }] }] }],
};
const SEARCH = {
  query: 'q', resultCount: 1,
  results: [{ chapter: 'סעיף 9(ב)(4)', chapterUrl: 'https://foiguide.org.il/x', snippet: 'המבחן הוא האם המידע הוא חלק מתהליך גיבוש',
    citedInSnippet: [{ footnoteId: '2', text: 'עע"מ 9341/05 התנועה לחופש המידע נ\' רשות החברות (19.5.2009)', links: [] }],
    caseLawExamples: [{ text: 'דוגמה נוספת', citations: [{ footnoteId: '3', text: 'עת"מ 45120-03-22 פלוני נ\' עיריית חיפה (1.1.2023)', links: [] }] }],
    otherInChapter: [{ footnoteId: '4', text: 'בג"ץ 1111/11 אסור לצטט נ\' המדינה', links: [] }] }],
};

test('material numbers the guide items and allows only examples and citedInSnippet, never otherInChapter', () => {
  const m = material({ examples: [EXAMPLES], searches: [SEARCH] });
  assert.deepEqual(m.items.map((i) => i.id), ['E1', 'R1', 'E2']);
  assert.equal(m.items[0].section, '9(ב)(4)');
  assert.equal(m.allowed.length, 3);
  assert.ok(!m.allowed.some((a) => a.includes('1111/11')));
});

test('strayCitations flags any case citation the guide did not return', () => {
  const { allowed } = material({ examples: [EXAMPLES], searches: [SEARCH] });
  assert.deepEqual(strayCitations('כפי שנפסק בעע"מ 3908/11 ובעת"מ 45120-03-22', allowed), []);
  assert.deepEqual(strayCitations('ראו בג"ץ 1111/11 וכן עע"מ 1234/19', allowed), ['בג"ץ 1111/11', 'עע"מ 1234/19']);
  assert.deepEqual(strayCitations('לפי סעיף 9(ב)(4) לחוק מיום 1.1.2020', allowed), []);
});

const CTX = {
  case: { Id: '500A', CaseNumber: '00037038', Subject: 'חוק נתוני תקשורת', Authority_Ref__c: null },
  url: 'https://x', authority: { Id: '001A', Name: 'משטרת ישראל', Type: 'יחידת סמך', BillingStreet: 'ירושלים', via: 'case' }, commissioners: [],
  timeline: [{ field: 'Request_d__c', label: 'הגשת הבקשה', date: '2026-09-10' }], messages: [], classification: { kind: 'no-answer' },
  sections: [], chosenSections: [], candidates: [],
};

test('assemble renders citations from the guide and drops unknown ids', () => {
  const mat = material({ examples: [EXAMPLES], searches: [SEARCH] });
  const body = { facts: ['ביום 10.9.2026 הגישה העותרת בקשה.'], issue: 'המחדל',
    tests: [{ title: 'דיונים פנימיים', rule: 'המבחן', ruleRefs: ['R1', 'R9'], examples: [{ ref: 'E1', point: 'דומה' }, { ref: 'E7', point: 'x' }], application: 'כאן' }],
    remedies: ['להורות למשיבה למסור את המידע'], warnings: [] };
  const d = assemble({ ...CTX, chosenSections: ['9(ב)(4)'] }, 'refusal', { key: 'jerusalem', ...COURTS.jerusalem, sure: true }, mat, body, { generated: true });
  assert.equal(d.tests[0].rules.length, 1);
  assert.equal(d.tests[0].examples.length, 1);
  assert.equal(d.tests[0].examples[0].item.rulings[0].text, 'עע"מ 3908/11 מדינת ישראל נ\' דעקה (20.3.2012)');
  assert.ok(d.warnings.some((w) => /R9, E7/.test(w)));
});

test('assemble warns when the prose carries a citation of its own, or the court is unsure', () => {
  const mat = material({ searches: [SEARCH] });
  const body = { facts: ['נפסק בבג"ץ 5555/20 כי'], issue: '', tests: [], remedies: [], warnings: [] };
  const d = assemble(CTX, 'no-answer', { key: 'jerusalem', ...COURTS.jerusalem, sure: false, sourceLabel: 'גוף ארצי', note: null }, mat, body);
  assert.ok(d.warnings.some((w) => w.includes('5555/20')));
  assert.ok(d.warnings.some((w) => w.includes('יש לאמת')));
});

test('plain (no model): facts from the record; nothing from the guide unless the user picked it', () => {
  const mat = material({ searches: [SEARCH] });
  const ctx = { ...CTX, messages: [{ date: '15.9.2026', incoming: true, subject: 'אישור קבלה', docType: 'אישור קבלה' }] };
  const none = plain(ctx, 'no-answer', mat);
  assert.equal(none.facts.length, 2);
  assert.deepEqual([none.tests[0].examples.length, none.tests[0].ruleRefs.length], [0, 0]);
  const some = plain(ctx, 'no-answer', mat, new Set(['E1']));
  assert.deepEqual(some.tests[0].examples.map((e) => e.ref), ['E1']);
});

test("prose: the guide's list markers, line breaks and footnote marks become one sentence", () => {
  assert.equal(prose('- הרשות טענה כי המסמכים פנימיים\n- ביהמ"ש דחה[12] את הטענה .'), 'הרשות טענה כי המסמכים פנימיים ביהמ"ש דחה את הטענה.');
  assert.equal(prose('עת"מ 45120-03-22 פלוני'), 'עת"מ 45120-03-22 פלוני');
});

test("material: a search's rules and examples belong to the ground it searched for", () => {
  const m = material({ searches: [SEARCH], searchSections: ['9(ב)(4)'] });
  assert.ok(m.items.every((i) => i.section === '9(ב)(4)'));
});

test('guide client sends the shared token and reads structuredContent', async () => {
  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url, auth: init.headers.Authorization, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: '#' }], structuredContent: { sections: [{ sectionRef: '9(ב)(4)' }] } } }));
  };
  const out = await guide.listSections({ fetchImpl, token: TOKEN });
  assert.equal(seen.auth, `Bearer ${TOKEN}`);
  assert.equal(seen.body.method, 'tools/call');
  assert.equal(seen.body.params.name, 'foi_list_sections');
  assert.deepEqual(out, [{ sectionRef: '9(ב)(4)' }]);
});

test('guide client: 401, RPC errors and unknown tools fail clearly', async () => {
  const r401 = async () => new Response('{}', { status: 401 });
  await assert.rejects(guide.search('q', 3, { fetchImpl: r401, token: TOKEN }), /401/);
  const rpcErr = async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'boom' } }));
  await assert.rejects(guide.search('q', 3, { fetchImpl: rpcErr, token: TOKEN }), /boom/);
  await assert.rejects(guide.call('send_email', {}, { token: TOKEN }), /unknown guide tool/);
  await assert.rejects(guide.call('foi_list_sections', {}, { token: '' }), /FOI_GUIDE_TOKEN/);
});

test('guideMaterial: no-answer searches the deadline chapters, refusal pulls each ground', async () => {
  const calls = [];
  const g = {
    configured: () => true,
    search: async (q) => { calls.push(['search', q]); return SEARCH; },
    examplesBySection: async (s) => { calls.push(['examples', s]); return EXAMPLES; },
  };
  const na = await guideMaterial({ kind: 'no-answer', sections: [] }, g);
  assert.ok(na.items.length > 0);
  assert.ok(calls.every(([k]) => k === 'search'));
  calls.length = 0;
  await guideMaterial({ kind: 'refusal', sections: ['9(ב)(4)', '9(א)(3)'], subject: 'נושא' }, g);
  assert.deepEqual(calls.filter(([k]) => k === 'examples').map(([, s]) => s), ['9(ב)(4)', '9(א)(3)']);
  const off = await guideMaterial({ kind: 'refusal', sections: ['9(ב)(4)'] }, { configured: () => false });
  assert.match(off.error, /FOI_GUIDE_TOKEN/);
});

test('recipients: our outgoing mail (also the BCC copy that comes back as incoming), never public mail or our own', () => {
  const r = recipients([
    { Incoming: false, ToAddress: 'foi@police.gov.il; Someone@Gmail.com' },
    { Incoming: true, FromAddress: 'foi@htl.org.il', ToAddress: 'meida@mot.gov.il; x@htl.org.il' },
    { Incoming: true, FromAddress: 'meida@mot.gov.il', ToAddress: 'foi@htl.org.il' },
  ]);
  assert.deepEqual(r.addresses, ['foi@police.gov.il', 'someone@gmail.com', 'meida@mot.gov.il']);
  assert.deepEqual(r.domains, ['police.gov.il', 'mot.gov.il']);
});

test('ours: the petitioner mailboxes, whatever the display name', () => {
  assert.ok(ours('הצלחה <foi@htl.org.il>'));
  assert.ok(ours('zomer@octopus.org.il'));
  assert.ok(!ours('meida@mot.gov.il'));
  assert.ok(!ours('foi@htl.org.il.evil.com'));
});

test('bodiesOf reads each message body from the export Markdown, by index', () => {
  const md = '# כותרת\n\n## 1. 06/04/2026 00:25 | יוצא\n\n- **מאת:** foi@htl.org.il\n\n> שלום רב,  \n>   \n> מצ"ב הבקשה.\n\n---\n\n'
    + '## 4. 11/08/2026 18:39 | נכנס | החלטה או מענה\n\n- **מאת:** חופש &lt;a@b.gov.il&gt;\n\n> הבקשה נדחית לפי סעיף 9(ב)(4)  \n> בברכה &amp; תודה\n';
  const b = bodiesOf(md);
  assert.equal(b.get(1), 'שלום רב,\n\nמצ"ב הבקשה.');
  assert.equal(b.get(4), 'הבקשה נדחית לפי סעיף 9(ב)(4)\nבברכה & תודה');
  assert.deepEqual(findSections(b.get(4)), ['9(ב)(4)']);
  assert.equal(bodiesOf('').size, 0);
});

test('findSections ignores other enactments, like the fee exemption quoted back from our request', () => {
  const quoted = '"מטרה ציבורית" – כהגדרתה בסעיף 9(2)(ב) לפקודת מס הכנסה. הבקשה נדחית לפי סעיף 9(ב)(6) לחוק.';
  assert.deepEqual(findSections(quoted), ['9(ב)(6)']);
  assert.deepEqual(findSections('לפי סעיף 9(2)(ב)'), []);
  assert.deepEqual(findSections('בהתאם לסעיף 8(1) לחוק'), ['8(1)']);
});




test('groundName: the guide chapter title without its number and section; prose drops glued footnote numbers', () => {
  assert.equal(groundName('12.5 סעיף 9(ב)(4) — דיונים ותרשומות פנימיות'), 'דיונים ותרשומות פנימיות');
  assert.equal(groundName('סוד מסחרי'), 'סוד מסחרי');
  assert.equal(groundName(''), null);
  assert.equal(prose('לחיסוי הפרוטוקולים.87 (עע"מ 7024/03)'), 'לחיסוי הפרוטוקולים. (עע"מ 7024/03)');
  assert.equal(prose('עת"מ 45120-03-22 פלוני'), 'עת"מ 45120-03-22 פלוני');
});



test('guideMaterial: a refusal ground stays on its own page of the guide; hits from other chapters are dropped', async () => {
  const other = { ...SEARCH, results: [...SEARCH.results, { ...SEARCH.results[0], chapter: 'פרק אחר', chapterUrl: 'https://foiguide.org.il/other#a',
    snippet: 'כלל מפרק אחר', citedInSnippet: [{ text: 'עע"מ 1111/11 לא מכאן', links: [] }], caseLawExamples: [] }] };
  const g = { configured: () => true, search: async () => other, examplesBySection: async () => EXAMPLES };
  const m = await guideMaterial({ kind: 'refusal', sections: ['9(ב)(4)'] }, g);
  assert.ok(m.items.every((i) => !i.chapterUrl || i.chapterUrl.startsWith('https://foiguide.org.il/x')));
  assert.ok(!m.allowed.some((a) => a.includes('1111/11')));
});


test('guideMaterial: rules come from the ground\'s own page however the guide writes its address; no duplicate examples', async () => {
  const page = 'https://foiguide.org.il/chapter-12/';
  const enc = 'https://foiguide.org.il/' + encodeURI('פרק-12');
  const EX = { sections: [{ sectionRef: '9(ב)(4)', heading: '12.5 סעיף 9(ב)(4) — דיונים ותרשומות פנימיות', chapterUrl: enc, anchorUrl: `${enc}#s5`,
    examples: [{ description: 'טיוטה – יש לגלות', outcome: 'rejected', rulings: [{ text: 'עע"מ 1/10' }] }] }] };
  const queries = [];
  const g = {
    configured: () => true,
    examplesBySection: async () => EX,
    search: async (q) => {
      queries.push(q);
      return { results: [
        { chapter: 'פרק 12', chapterUrl: 'https://foiguide.org.il/פרק-12#x', snippet: 'המבחן: האם המידע נועד לגיבוש החלטה', citedInSnippet: [],
          caseLawExamples: [{ text: 'טיוטה – יש לגלות', citations: [{ text: 'עע"מ 1/10' }] }] },
        { chapter: 'פרק 3', chapterUrl: page, snippet: 'כלל מפרק אחר', citedInSnippet: [] },
      ] };
    },
  };
  const m = await guideMaterial({ kind: 'refusal', sections: ['9(ב)(4)'], subject: 'תלונות' }, g);
  const rules = m.items.filter((i) => i.kind === 'rule');
  assert.equal(rules.length, 1);
  assert.match(rules[0].text, /גיבוש החלטה/);
  assert.equal(m.items.filter((i) => i.kind === 'example').length, 1);
  assert.ok(queries.some((q) => q.startsWith('דיונים ותרשומות פנימיות')));
});

test('isForward: our own Fwd to ourselves is documentation, a Fwd to the authority is not', async () => {
  const { isForward } = await import('../src/petition.js');
  assert.equal(isForward({ fromText: 'zomer@octopus.org.il', subject: 'Fwd: בקשה', toText: 'foi@htl.org.il' }), true);
  assert.equal(isForward({ fromText: 'zomer@octopus.org.il', subject: 'Fwd: בקשה', toText: 'meida@mot.gov.il' }), false);
  assert.equal(isForward({ fromText: 'meida@mot.gov.il', subject: 'Fwd: בקשה', toText: 'foi@htl.org.il' }), false);
});

test('pageOf: the guide chapter, however the address is written', async () => {
  const { pageOf } = await import('../src/petition.js');
  const a = pageOf('https://foiguide.org.il/%d7%90%d7%99%d7%a0%d7%93%d7%a7%d7%a1/chapter-12/#סעיף-9ב4');
  assert.equal(a, 'chapter-12');
  assert.equal(pageOf('https://foiguide.org.il/אינדקס/chapter-12'), a);
  assert.notEqual(pageOf('https://foiguide.org.il/x/chapter-3/'), a);
});

test('assemble: a decided case named as a rule is printed once, among the examples', () => {
  const mat = { items: [{ id: 'E1', kind: 'example', text: 'טיוטה – לגלות', rulings: [] }, { id: 'R1', kind: 'rule', text: 'המבחן', rulings: [] }], allowed: [] };
  const ctx = { case: { Id: 'A', CaseNumber: '1' }, timeline: [], messages: [], decisions: [], commissioners: [], candidates: [] };
  const out = assemble(ctx, 'refusal', { key: 'telaviv' }, mat, { tests: [{ title: 'ת', rule: 'כלל', ruleRefs: ['E1', 'R1'], examples: [{ ref: 'E1', point: '' }, { ref: 'E1', point: 'שוב' }], application: ['יישום'] }] });
  assert.deepEqual(out.tests[0].rules.map((r) => r.id), ['R1']);
  assert.equal(out.tests[0].examples.length, 1);
});

test('guideQueries: short queries from the chapter title, no brackets or numbers (the guide ANDs substrings)', async () => {
  const { guideQueries } = await import('../src/petition.js');
  assert.deepEqual(guideQueries(['דיונים ותרשומות פנימיות']), ['דיונים ותרשומות פנימיות', 'דיונים ותרשומות', 'ותרשומות פנימיות']);
  assert.ok(guideQueries(['סוד מסחרי (סעיף 9(ב)(6))']).every((q) => !/[()\d]/.test(q)));
  assert.deepEqual(guideQueries([null, '']), []);
});

test('guide text: a rule cut at the next heading, a ruling cited once, glued examples split', async () => {
  const { ruleText, uniqueRulings, unglue } = await import('../src/petition.js');
  assert.equal(ruleText('הצד השני הוא גוף מחוץ לרשות – הסעיף אינו חל על דין ודברים עמו. 12. סעיף 9(ב)(4) – דיונים ותרשומות פנימיות סעיף 9(ב)(4) לחוק'),
    'הצד השני הוא גוף מחוץ לרשות – הסעיף אינו חל על דין ודברים עמו.');
  assert.ok(ruleText('א. '.repeat(500)).length <= 700);
  assert.equal(uniqueRulings([{ text: 'עע"מ 7024/03 גבע' }, { text: 'עע"מ 7024/03 גבע (9/6/2006)' }, { text: 'עת"מ 1-02-20' }]).length, 2);
  const parts = unglue('דרך חישוב – אינה חייבת למסור.99חוות דעת משפטית – התייעצות משפטית היא פנימית.', [{ text: 'א' }, { text: 'ב' }]);
  assert.deepEqual(parts.map((p) => [p.text.slice(0, 8), p.rulings[0].text]), [['דרך חישו', 'א'], ['חוות דעת', 'ב']]);
  assert.equal(unglue('טיוטה – לגלות.', [{ text: 'א' }]).length, 1);
});

test('guide rules: rulings only for the footnotes left after the cut; an example loses the guide\'s editorial note', async () => {
  const { material, noNote } = await import('../src/petition.js');
  const search = { results: [{ chapter: 'פרק 12', chapterUrl: 'u', snippet: 'הצד השני הוא גוף מחוץ לרשות – הסעיף אינו חל עליו.[5] 12. סעיף 9(ב)(4) – דיונים פנימיים זוכה למקום רב.[7]',
    citedInSnippet: [{ footnoteId: '5', text: 'עת"מ 1-01-20 א נ\' ב' }, { footnoteId: '7', text: 'עע"מ 7024/03 גבע' }] }] };
  const m = material({ searches: [search], searchSections: ['9(ב)(4)'] });
  const r = m.items.find((i) => i.kind === 'rule');
  assert.match(r.text, /^הצד השני הוא גוף מחוץ לרשות/);
  assert.doesNotMatch(r.text, /דיונים פנימיים זוכה/);
  assert.deepEqual(r.rulings.map((x) => x.text), ['עת"מ 1-01-20 א נ\' ב']);
  assert.equal(noNote('ביהמ"ש הורה על תמצית. הערה: הפתרון חריג. ככלל, עתירות עוסקות במידע קיים.'), 'ביהמ"ש הורה על תמצית.');
});

test('guide text: a snippet cut mid-word ends at its last sentence; a title-less list fragment is no example', async () => {
  const { ruleText, fragment } = await import('../src/petition.js');
  assert.equal(ruleText('נוהל מס\' 14 – נוהל פרסום מידע גולמי שנועד להנחות את משרדי הממשלה ויחידות הסמך לפרסם מידע גולמי. נוהל מס\' 6. – פנ'),
    'נוהל מס\' 14 – נוהל פרסום מידע גולמי שנועד להנחות את משרדי הממשלה ויחידות הסמך לפרסם מידע גולמי.');
  assert.equal(fragment('ג. הרשות לא הציגה בפני בית-המשפט פירוט של הגורמים'), true);
  assert.equal(fragment('פרוטוקולים של מכרזים – בית-המשפט העליון קבע'), false);
});

test('cleanCitation: the citations of a footnote, without the guide\'s notes or narrative', async () => {
  const { cleanCitation } = await import('../src/petition.js');
  assert.equal(cleanCitation('עת"מ 1591-01-17 (ירושלים) התנועה נ\' רה"מ (10/1/2019). יש לציין כי נכון למועד זה (פברואר 2021), ההליך תלוי ועומד (1417/19), אולם טרם נקבע מועד לדיון. עת"מ (ירושלים) 40092-01-16 המוקד נ\' רשות האוכלוסין (30/11/2016).'),
    'עת"מ 1591-01-17 (ירושלים) התנועה נ\' רה"מ (10/1/2019); עת"מ (ירושלים) 40092-01-16 המוקד נ\' רשות האוכלוסין (30/11/2016).');
  assert.equal(cleanCitation('לדוגמה, רשות מקומית טענה כי נפל פגם. טענת הרשות נדחתה. עת"מ (חיפה) 37964-01-17 אבו ערישה נ\' פרדיס (30/1/2018).'),
    'עת"מ (חיפה) 37964-01-17 אבו ערישה נ\' פרדיס (30/1/2018).');
  assert.equal(cleanCitation('עע"מ 3908/11 מדינת ישראל נ\' דעקה (20.3.2012)'), 'עע"מ 3908/11 מדינת ישראל נ\' דעקה (20.3.2012)');
});

test('an id the model wrote into its prose becomes the case title; a footnote number left at the end goes', async () => {
  const { prose } = await import('../src/petition.js');
  assert.equal(prose('הרשות לא צירפה הערכת זמנים שמסירתו נדרשה. 17'), 'הרשות לא צירפה הערכת זמנים שמסירתו נדרשה.');
  const mat = { items: [{ id: 'E3', kind: 'example', text: '159 שעות לחשיפת יומן – בית המשפט דחה את הטענה', rulings: [] }, { id: 'R1', kind: 'rule', text: 'כלל', rulings: [] }], allowed: [] };
  const ctx = { case: { Id: 'A', CaseNumber: '1' }, timeline: [], messages: [], decisions: [], commissioners: [], candidates: [] };
  const out = assemble(ctx, 'refusal', { key: 'telaviv' }, mat, { tests: [{ title: 'ת', rule: 'לפי R1 המבחן', ruleRefs: [], examples: [{ ref: 'E3', point: 'כפי שנקבע בE3, אין די בטענה כללית.' }],
    application: ['בדומה לפגם בE3 ובE9.'] }], interest: ['כמו ב-E3'] });
  const t = out.tests[0];
  assert.equal(t.examples[0].point, 'כפי שנקבע בעניין 159 שעות לחשיפת יומן, אין די בטענה כללית.');
  assert.equal(t.application[0], 'בדומה לפגם בעניין 159 שעות לחשיפת יומן ובעניין זה.');
  assert.equal(t.rule, 'לפי עניין זה המבחן');
  assert.doesNotMatch([t.rule, ...t.application, t.examples[0].point, ...out.interest].join(' '), /[ER]\d/);
});

test('a list of items the model built comes with a warning to check it against what was attached', () => {
  const mat = { items: [], allowed: [] };
  const ctx = { case: { Id: 'A', CaseNumber: '1' }, timeline: [], messages: [], decisions: [], commissioners: [], candidates: [], classification: { kind: 'no-answer' } };
  const out = assemble(ctx, 'no-answer', { key: 'telaviv' }, mat, { tests: [], items: [{ item: 'פרוטוקולים', delivered: 'partial', note: '' }] });
  assert.ok(out.warnings.some((w) => /רשימת פרטי המידע שטרם נמסרו/.test(w)));
  const none = assemble(ctx, 'no-answer', { key: 'telaviv' }, mat, { tests: [], items: [] });
  assert.ok(!none.warnings.some((w) => /רשימת פרטי המידע/.test(w)));
});
