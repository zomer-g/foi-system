// One call to the drafting model, whichever provider an admin chose (ai.js): a system text, a prompt and a JSON schema
// in, the parsed JSON out. Used by every AI stage of the petition pipeline (pipeline.js).

export const CLAUDE_MODEL = 'claude-opus-5-5';

// Gemini's response schema is an OpenAPI subset without additionalProperties
const geminiSchema = (s) => JSON.parse(JSON.stringify(s, (k, v) => (k === 'additionalProperties' ? undefined : v)));

// The provider gets the case as text, but a petition needs no one's email address or phone number: they are replaced
// before the call (people's names stay, the petition names the parties). Court file numbers (56708-12-22), dates and
// reference numbers don't match the phone pattern: an Israeli number starts with 0 or +972 and has 9-10 digits.
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE = /(?<![\d/.-])(?:\+972[-\s]?|0)(?:5\d|[2-489]|7\d)[-\s]?\d{3}[-\s]?\d{4}(?!\d|[/.-]\d)/g;
export const redact = (text) => String(text ?? '').replace(EMAIL, '[כתובת דוא"ל]').replace(PHONE, '[מספר טלפון]');

// drafter: { provider: 'anthropic' | 'gemini', key, model }; returns { json, model, usage: { input, output, thinking } }
export async function ask(drafter, { system, prompt: raw, schema, effort = 'high', maxTokens = 32000 }, { fetchImpl = fetch, client = null, timeoutMs = 240_000 } = {}) {
  const prompt = redact(raw);
  if (drafter.provider === 'gemini') return retry(() => askGemini(drafter, { system, prompt, schema, effort, maxTokens }, fetchImpl, timeoutMs));
  return askClaude(drafter, { system, prompt, schema, effort, maxTokens }, client);
}

// A call that timed out, was rate limited or hit a server error gets one more try (the preview model's latency
// varies: the same short prompt answers in 10 seconds or not in 5 minutes)
export class Transient extends Error {}
async function retry(fn) {
  try {
    return await fn();
  } catch (e) {
    if (!(e instanceof Transient || e.name === 'TimeoutError' || e.name === 'AbortError')) throw e;
    console.log(`[llm] retrying after: ${e.message}`);
    return fn();
  }
}

async function askGemini({ key, model }, { system, prompt, schema, effort, maxTokens }, fetchImpl, timeoutMs) {
  const call = (thinking) => fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: 'application/json', responseSchema: geminiSchema(schema), maxOutputTokens: maxTokens,
        // the short stages (reading a decision, picking from a list) think less: faster and cheaper
        ...(thinking ? { thinkingConfig: { thinkingLevel: thinking } } : {}) },
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const level = effort === 'low' || effort === 'medium' ? 'low' : null;
  let res = await call(level);
  let out = await res.json().catch(() => ({}));
  // a model that does not take a thinking level is asked again without it
  if (res.status === 400 && level && /thinking/i.test(out.error?.message || '')) {
    res = await call(null);
    out = await res.json().catch(() => ({}));
  }
  if (res.status === 429 || res.status >= 500) throw new Transient(`Gemini ${res.status}: ${out.error?.message || 'שגיאה'}`);
  if (!res.ok) throw new Error(`Gemini ${res.status}: ${out.error?.message || 'שגיאה'}`);
  const cand = out.candidates?.[0];
  if (!cand) throw new Error(`Gemini לא החזיר תשובה${out.promptFeedback?.blockReason ? ` (${out.promptFeedback.blockReason})` : ''}`);
  if (cand.finishReason === 'MAX_TOKENS') throw new Error('התשובה נקטעה (MAX_TOKENS)');
  const u = out.usageMetadata || {};
  return { json: JSON.parse((cand.content?.parts || []).map((p) => p.text || '').join('') || '{}'), model,
    usage: { input: u.promptTokenCount || 0, output: u.candidatesTokenCount || 0, thinking: u.thoughtsTokenCount || 0 } };
}

async function askClaude({ key }, { system, prompt, schema, effort, maxTokens }, client) {
  if (!client) {
    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    // explicit limits: the SDK default (10 minutes a try, 2 retries) could hold one stage for half an hour
    client = new Anthropic({ apiKey: key, timeout: 8 * 60_000, maxRetries: 1 });
  }
  // a declined request is re-run server side on Anthropic's recommended fallback model instead of failing
  const stream = client.beta.messages.stream({
    model: CLAUDE_MODEL,
    max_tokens: maxTokens,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    thinking: { type: 'adaptive' },
    output_config: { effort, format: { type: 'json_schema', schema } },
    system,
    messages: [{ role: 'user', content: prompt }],
  });
  const msg = await stream.finalMessage();
  if (msg.stop_reason === 'refusal') throw new Error('המודל סירב');
  if (msg.stop_reason === 'max_tokens') throw new Error('התשובה נקטעה (max_tokens)');
  // output_tokens already include the thinking; input counts cache writes and reads at the full rate (a slight overcount)
  const u = msg.usage || {};
  return { json: JSON.parse(msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('') || '{}'), model: msg.model || CLAUDE_MODEL,
    usage: { input: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0), output: u.output_tokens || 0, thinking: 0 } };
}
