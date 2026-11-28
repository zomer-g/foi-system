import { test } from 'node:test';
import assert from 'node:assert/strict';
import { priced, total, addUsage, DEFAULT_PRICES } from '../src/cost.js';
import { ask } from '../src/llm.js';

test('cost: thinking billed as output; shekels by the rate; unknown model has no price', () => {
  const c = priced({ input: 100_000, output: 10_000, thinking: 5_000 }, 'gemini-3.1-pro-preview', DEFAULT_PRICES);
  // 0.1M*2 + 0.015M*12 = 0.2 + 0.18 = 0.38 USD
  assert.equal(c.usd, 0.38);
  assert.equal(c.ils, Math.round(0.38 * DEFAULT_PRICES.usdIls * 100) / 100);
  assert.equal(priced({ input: 1, output: 1 }, 'some-other-model', DEFAULT_PRICES), null);
  assert.deepEqual(addUsage({ input: 1, output: 2, thinking: 3 }, { input: 10, output: 20, thinking: 0 }), { input: 11, output: 22, thinking: 3 });
});

test('total: the build adds up; a stage with tokens but no price makes the total cost unknown', () => {
  const stages = [{ usage: { input: 10, output: 5, thinking: 0 }, cost: { usd: 0.1, ils: 0.37 } }, { status: 'skipped' }, { usage: { input: 1, output: 1, thinking: 1 }, cost: { usd: 0.2, ils: 0.74 } }];
  assert.deepEqual(total(stages), { usage: { input: 11, output: 6, thinking: 1 }, cost: { usd: 0.3, ils: 1.11 } });
  assert.equal(total([{ usage: { input: 1, output: 1 } }]).cost, null);
  assert.equal(total([{ status: 'skipped' }]), null);
});

test('ask (Gemini) reports the tokens from usageMetadata', async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"a":1}' }] } }],
    usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 300, thoughtsTokenCount: 800 } }));
  const r = await ask({ provider: 'gemini', key: 'k', model: 'gemini-x' }, { system: 's', prompt: 'p', schema: { type: 'object', properties: {} } }, { fetchImpl });
  assert.deepEqual(r.usage, { input: 1200, output: 300, thinking: 800 });
});

test('ask (Gemini): low thinking for low/medium effort, one retry on a server error or timeout, no retry on a 400', async () => {
  const bodies = [];
  let n = 0;
  const flaky = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    if (n++ === 0) return new Response(JSON.stringify({ error: { message: 'overloaded' } }), { status: 503 });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{}' }] } }] }));
  };
  const D = { provider: 'gemini', key: 'k', model: 'gemini-x' };
  const req = { system: 's', prompt: 'p', schema: { type: 'object', properties: {} }, effort: 'medium' };
  await ask(D, req, { fetchImpl: flaky });
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0].generationConfig.thinkingConfig.thinkingLevel, 'low');
  bodies.length = 0;
  await ask(D, { ...req, effort: 'high' }, { fetchImpl: async (u, i) => { bodies.push(JSON.parse(i.body)); return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{}' }] } }] })); } });
  assert.equal(bodies[0].generationConfig.thinkingConfig, undefined);
  let calls = 0;
  await assert.rejects(ask(D, req, { fetchImpl: async () => { calls++; return new Response(JSON.stringify({ error: { message: 'bad schema' } }), { status: 400 }); } }), /400/);
  assert.equal(calls, 1);
  // a model that does not know thinking levels: asked again without one
  const seen = [];
  await ask(D, req, { fetchImpl: async (u, i) => { const b = JSON.parse(i.body); seen.push(!!b.generationConfig.thinkingConfig);
    return b.generationConfig.thinkingConfig ? new Response(JSON.stringify({ error: { message: 'thinking_level is not supported' } }), { status: 400 })
      : new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{}' }] } }] })); } });
  assert.deepEqual(seen, [true, false]);
});
