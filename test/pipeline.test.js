import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run, STAGES } from '../src/pipeline.js';
import { ask } from '../src/llm.js';

const CTX = {
  case: { Id: '500A', CaseNumber: '00001128', Subject: 'נציבות אנשים עם מוגבלות', Description: 'התכתבויות עם הנילונים' },
  authority: { Name: 'משרד המשפטים' },
  timeline: [{ field: 'Request_d__c', label: 'הגשת הבקשה', date: '2021-12-19' }],
  messages: [{ date: '19/12/2021', incoming: false, subject: 'בקשה', body: 'אבקש את ההתכתבויות' }],
  decisions: [{ date: '2022-11-02', files: [{ title: 'החלטה משלימה', text: 'לא תימסרנה לפי סעיף 9(ב)(4). יחד עם זאת, להלן פרפרזה רחבה' }] }],
  chosenSections: ['9(ב)(4)'],
};
const MAT = { items: [
  { id: 'R1', kind: 'rule', section: '9(ב)(4)', text: 'המבחן: האם המידע הוא חלק מתהליך גיבוש', rulings: [] },
  { id: 'E1', kind: 'example', section: '9(ב)(4)', text: 'טיוטה – הורה לגלות', outcome: 'rejected', rulings: [{ text: 'עע"מ 1/11' }] },
  { id: 'E2', kind: 'example', section: '9(ב)(4)', text: 'פרוטוקול – הורה לגלות', outcome: 'rejected', rulings: [] },
], allowed: ['עע"מ 1/11'] };

// a fake Gemini that answers each stage by the shape of its schema, and records what it was asked
function fakeGemini(overrides = {}) {
  const calls = [];
  const answers = {
    facts: { facts: ['ביום 19.12.2021 הגיש העותר בקשה.'] },
    kind: { kind: 'partial', infoType: 'התכתבויות עם גורם חיצוני', summary: 'נדחה לפי 9(ב)(4)', grounds: [{ section: '9(ב)(4)', name: 'דיונים פנימיים', reasoning: 'אפקט מצנן', quote: 'לא תימסרנה' }] },
    publicInterest: { publicInterest: { considered: false, quote: '' }, personalInterest: { considered: false, quote: '' }, partialDisclosure: { offered: true, quote: 'פרפרזה רחבה' } },
    picks: { picks: [{ id: 'E1', reason: 'טיוטה' }, { id: 'R1', reason: 'המבחן' }, { id: 'E9', reason: 'לא קיים' }] },
    tests: { tests: [{ section: '9(ב)(4)', title: 'ההתכתבות אינה דיון פנימי', rule: 'המבחן', ruleRefs: ['R1'], examples: [{ ref: 'E1', point: 'דומה' }], application: ['הנילון גוף חיצוני.'] }], warnings: [] },
    balance: { balance: ['פרפרזה אינה מחליפה את המסמכים.'] },
    ...overrides,
  };
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    const key = Object.keys(body.generationConfig.responseSchema.properties)[0];
    calls.push({ key, body });
    const a = answers[key];
    if (a instanceof Error) return new Response(JSON.stringify({ error: { message: a.message } }), { status: 500 });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(a) }] } }] }));
  };
  return { calls, fetchImpl };
}

const deps = (extra = {}) => ({
  getMaterial: async () => MAT, noModel: { tests: () => [{ title: '9(ב)(4)', ruleRefs: [], examples: [] }] }, ...extra,
});
const DRAFTER = { provider: 'gemini', key: 'k', model: 'gemini-x' };

test('all seven stages run in order with a model, each logged with its prompt and output', async () => {
  const g = fakeGemini();
  const job = {};
  const r = await run(CTX, 'partial', job, deps({ drafter: DRAFTER, llm: { fetchImpl: g.fetchImpl } }));
  assert.deepEqual(job.stages.map((s) => s.key), STAGES.map(([k]) => k));
  assert.ok(job.stages.every((s) => s.status === 'done'), JSON.stringify(job.stages.map((s) => [s.key, s.status, s.error])));
  assert.deepEqual(g.calls.map((c) => c.key), ['facts', 'kind', 'publicInterest', 'picks', 'tests', 'balance']);
  assert.equal(job.stages[0].model, 'gemini-x');
  assert.match(job.stages[0].prompt, /פרפרזה רחבה/);
  assert.deepEqual([...r.use].sort(), ['E1', 'R1']);
  // the drafting stage sees only what the relevance stage kept
  assert.match(g.calls[4].body.contents[0].parts[0].text, /E1 \[פסק דין/);
  assert.doesNotMatch(g.calls[4].body.contents[0].parts[0].text, /E2 \[/);
  assert.deepEqual(r.body.facts, ['ביום 19.12.2021 הגיש העותר בקשה.']);
  assert.equal(r.body.tests[0].title, 'ההתכתבות אינה דיון פנימי');
  assert.deepEqual(r.body.balance, ['פרפרזה אינה מחליפה את המסמכים.']);
  assert.ok(r.balanceSaid);
});

test('without a model: AI stages are skipped, the guide is still fetched, ss. 10-11 checked by automation', async () => {
  const job = {};
  const r = await run(CTX, 'refusal', job, deps({ drafter: null }));
  const status = Object.fromEntries(job.stages.map((s) => [s.key, s.status]));
  assert.deepEqual(status, { chronology: 'skipped', claims: 'skipped', balance: 'done', guide: 'done', relevance: 'skipped', legal: 'skipped', balanceArgument: 'skipped' });
  assert.equal(r.generated, false);
  assert.equal(r.body.facts, null);
  assert.equal(r.body.tests[0].title, '9(ב)(4)');
  assert.ok(r.balanceSaid, 'the decision offered a paraphrase');
});

test("the user's ticks replace the relevance stage", async () => {
  const g = fakeGemini();
  const job = {};
  const r = await run(CTX, 'refusal', job, deps({ drafter: DRAFTER, llm: { fetchImpl: g.fetchImpl }, use: ['E2'] }));
  assert.equal(job.stages.find((s) => s.key === 'relevance').via, 'עורך הדין');
  assert.ok(!g.calls.some((c) => c.key === 'picks'));
  assert.deepEqual([...r.use], ['E2']);
});

test('a failing stage is logged and the run goes on; ss. 10-11 not addressed means the fixed block, no AI', async () => {
  const g = fakeGemini({
    tests: new Error('boom'),
    publicInterest: { publicInterest: { considered: false, quote: '' }, personalInterest: { considered: false, quote: '' }, partialDisclosure: { offered: false, quote: '' } },
  });
  const job = {};
  const ctx = { ...CTX, decisions: [{ date: '2022-11-02', files: [{ title: 'ה', text: 'לא תימסרנה לפי סעיף 9(ב)(4)' }] }] };
  const r = await run(ctx, 'refusal', job, deps({ drafter: DRAFTER, llm: { fetchImpl: g.fetchImpl } }));
  const legal = job.stages.find((s) => s.key === 'legal');
  assert.equal(legal.status, 'failed');
  assert.match(legal.error, /boom/);
  assert.match(r.failed[0], /ניסוח הטענות/);
  assert.equal(job.stages.find((s) => s.key === 'balanceArgument').status, 'skipped');
  assert.equal(r.balanceSaid, null);
  assert.equal(r.body.tests[0].title, '9(ב)(4)');
});

test('a revision round gives each drafting stage its previous output and the comments; guidance goes last', async () => {
  const g = fakeGemini();
  await run(CTX, 'refusal', {}, deps({ drafter: DRAFTER, llm: { fetchImpl: g.fetchImpl }, guidance: 'לא לפתוח ב"יתרה מכך"',
    revision: { previous: { legal: { tests: [{ title: 'ישן' }] } }, comments: 'היישום כללי מדי' } }));
  const legal = g.calls.find((c) => c.key === 'tests').body;
  assert.match(legal.contents[0].parts[0].text, /התוצר הקודם של שלב זה:[\s\S]*ישן[\s\S]*היישום כללי מדי/);
  assert.match(legal.systemInstruction.parts[0].text, /הנחיות קבועות של עורך הדין[\s\S]*יתרה מכך/);
  // a stage with no previous output is not told to revise
  assert.doesNotMatch(g.calls.find((c) => c.key === 'facts').body.contents[0].parts[0].text, /התוצר הקודם/);
});

test('ask: a Gemini error and a cut-off answer fail clearly; the schema loses additionalProperties', async () => {
  let sent;
  const ok = async (u, init) => { sent = JSON.parse(init.body); return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"a":1}' }] } }] })); };
  const schema = { type: 'object', additionalProperties: false, required: ['a'], properties: { a: { type: 'number' } } };
  assert.deepEqual((await ask(DRAFTER, { system: 's', prompt: 'p', schema }, { fetchImpl: ok })).json, { a: 1 });
  assert.ok(!JSON.stringify(sent.generationConfig.responseSchema).includes('additionalProperties'));
  const err = async () => new Response(JSON.stringify({ error: { message: 'model not found' } }), { status: 404 });
  await assert.rejects(ask(DRAFTER, { system: 's', prompt: 'p', schema }, { fetchImpl: err }), /Gemini 404: model not found/);
  const cut = async () => new Response(JSON.stringify({ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [] } }] }));
  await assert.rejects(ask(DRAFTER, { system: 's', prompt: 'p', schema }, { fetchImpl: cut }), /MAX_TOKENS/);
});

test('ss. 10-11 check: when the model fails, the phrase search still decides (no false "not addressed")', async () => {
  const g = fakeGemini({ publicInterest: new Error('Gemini 402: credits depleted') });
  const job = {};
  const r = await run(CTX, 'refusal', job, deps({ drafter: DRAFTER, llm: { fetchImpl: g.fetchImpl } }));
  const balance = job.stages.find((s) => s.key === 'balance');
  assert.equal(balance.status, 'done');
  assert.match(balance.output.aiError, /402/);
  assert.ok(r.balanceSaid, 'the paraphrase in the decision still counts');
  assert.notEqual(job.stages.find((s) => s.key === 'balanceArgument').note, 'ההחלטה לא התייחסה: נוסח קבוע');
});

test('a decision written in the mail itself (no letter) reaches the claims and ss. 10-11 stages', async () => {
  const g = fakeGemini();
  const ctx = { ...CTX, decisions: [{ date: '2025-09-09', body: 'המידע עוסק בהתייעצויות פנימיות ולכן לא יימסר לפי סעיף 9(ב)(4)', files: [] }] };
  await run(ctx, 'refusal', {}, deps({ drafter: DRAFTER, llm: { fetchImpl: g.fetchImpl } }));
  const prompt = (k) => g.calls.find((c) => c.key === k).body.contents[0].parts[0].text;
  assert.match(prompt('kind'), /גוף המייל\]\nהמידע עוסק בהתייעצויות פנימיות/);
  assert.match(prompt('publicInterest'), /התייעצויות פנימיות/);
  assert.doesNotMatch(prompt('kind'), /אין החלטה בתיק/);
});

test('each AI stage records its tokens and cost; the run adds them up', async () => {
  const g = fakeGemini();
  const fetchImpl = async (url, init) => {
    const res = await g.fetchImpl(url, init);
    const body = await res.json();
    return new Response(JSON.stringify({ ...body, usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 100, thoughtsTokenCount: 50 } }));
  };
  const job = {};
  const prices = { usdIls: 4, models: { 'gemini-x': { in: 2, out: 12 } } };
  const r = await run(CTX, 'partial', job, deps({ drafter: DRAFTER, llm: { fetchImpl }, prices }));
  const chrono = job.stages.find((s) => s.key === 'chronology');
  assert.deepEqual(chrono.usage, { input: 1000, output: 100, thinking: 50 });
  assert.equal(chrono.cost.usd, (1000 * 2 + 150 * 12) / 1e6);
  assert.equal(job.stages.find((s) => s.key === 'guide').usage, undefined);
  assert.equal(r.spend.usage.input, 6000);
  assert.ok(r.spend.cost.ils > 0);
});

test('the legal stage reads the authority\'s own mails (what it said beyond the decisions), never our forwards', async () => {
  const g = fakeGemini();
  const ctx = { ...CTX, messages: [...CTX.messages, { date: '9/9/2025', incoming: true, subject: 'RE', body: 'יוסף איננו עובד מדינה' },
    { date: '1/1/2025', incoming: true, forward: true, subject: 'Fwd', body: 'העברה פנימית' }] };
  await run(ctx, 'refusal', {}, deps({ drafter: DRAFTER, llm: { fetchImpl: g.fetchImpl } }));
  const prompt = g.calls.find((c) => c.key === 'tests').body.contents[0].parts[0].text;
  assert.match(prompt, /מכתבי הרשות בהתכתבות[\s\S]*יוסף איננו עובד מדינה/);
  assert.doesNotMatch(prompt, /העברה פנימית/);
});

test('no answer with replies: the replies are not called a decision, the legal stage lists the items', async () => {
  const g = fakeGemini({ tests: { tests: [], items: [{ item: 'רשימת המאגרים', delivered: 'none', note: '' }], warnings: [] } });
  const ctx = { ...CTX, decisions: [{ date: '2025-06-22', body: 'מצ"ב מענה לבקשות', files: [] }] };
  const r = await run(ctx, 'no-answer', {}, deps({ drafter: DRAFTER, llm: { fetchImpl: g.fetchImpl } }));
  const call = (k) => g.calls.find((c) => c.key === k).body;
  assert.match(call('facts').contents[0].parts[0].text, /\[מענה הרשות מיום 2025-06-22/);
  assert.match(call('facts').systemInstruction.parts[0].text, /לעולם לא כ"החלטה"/);
  assert.ok(call('tests').generationConfig.responseSchema.properties.items);
  assert.equal(r.body.answered, true);
  assert.deepEqual(r.body.items, [{ item: 'רשימת המאגרים', delivered: 'none', note: '' }]);
});

test('the AI provider gets no email addresses or phone numbers; file numbers and dates stay', async () => {
  const { redact } = await import('../src/llm.js');
  const t = redact('כתבו ל-foi@justice.gov.il או 02-6466666, נייד 052-1234567 / +972 54 123 4567. עת"מ 56708-12-22 מיום 19.12.2021, אסמכתא 2024-0012345, תיק 38150.');
  assert.ok(!/@|6466666|1234567|123 4567/.test(t));
  assert.match(t, /56708-12-22/);
  assert.match(t, /19\.12\.2021/);
  assert.match(t, /2024-0012345/);
  assert.match(t, /38150/);
});
