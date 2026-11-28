// What a petition build cost: the tokens each AI stage used (llm.js reports them) priced per model, in dollars and in
// shekels. Prices and the dollar rate are settings an admin can correct on #/admin/ai (table settings, key "prices"):
// providers change prices, and a preview model's price is not final.

import { pool } from './db.js';

// USD per million tokens. Thinking tokens are billed as output on both providers.
export const DEFAULT_PRICES = {
  usdIls: 3.7,
  models: {
    'claude-opus-5-5': { in: 4, out: 20 },
    // Google's price for Gemini 3 Pro preview (prompts up to 200k tokens); to verify for 3.1 on the admin page
    'gemini-3.1-pro-preview': { in: 2, out: 12 },
  },
};

export async function prices() {
  try {
    const { rows } = await pool.query("SELECT value FROM settings WHERE key='prices'");
    const saved = rows[0] ? JSON.parse(rows[0].value) : {};
    return { usdIls: Number(saved.usdIls) || DEFAULT_PRICES.usdIls, models: { ...DEFAULT_PRICES.models, ...(saved.models || {}) } };
  } catch {
    return DEFAULT_PRICES;
  }
}

export async function savePrices(values, username) {
  const models = {};
  for (const [id, p] of Object.entries(values?.models || {})) {
    const i = Number(p?.in);
    const o = Number(p?.out);
    if (/^[\w.-]{2,80}$/.test(id) && i >= 0 && o >= 0 && i < 1000 && o < 1000) models[id] = { in: i, out: o };
  }
  const rate = Number(values?.usdIls);
  const clean = { usdIls: rate > 0 && rate < 100 ? rate : DEFAULT_PRICES.usdIls, models };
  await pool.query(`INSERT INTO settings(key, value, updated_by, updated_at) VALUES('prices', $1, $2, now())
    ON CONFLICT (key) DO UPDATE SET value=$1, updated_by=$2, updated_at=now()`, [JSON.stringify(clean), username]);
  return prices();
}

// usage: { input, output, thinking } (output without the thinking); null when the model has no price
export function priced(usage, model, p = DEFAULT_PRICES) {
  if (!usage) return null;
  const m = p.models?.[model] || p.models?.[String(model || '').replace(/-\d{8}$/, '')];
  if (!m) return null;
  const usd = (usage.input * m.in + (usage.output + (usage.thinking || 0)) * m.out) / 1e6;
  return { usd: Math.round(usd * 1e4) / 1e4, ils: Math.round(usd * p.usdIls * 100) / 100 };
}

export const addUsage = (a, b) => (b ? {
  input: (a?.input || 0) + (b.input || 0), output: (a?.output || 0) + (b.output || 0), thinking: (a?.thinking || 0) + (b.thinking || 0),
} : a);

// the whole build: every stage's tokens and cost added up; cost is null if any priced stage had no price
export function total(stages = []) {
  let usage = null;
  let usd = 0;
  let ils = 0;
  let unpriced = false;
  for (const s of stages) {
    if (!s.usage) continue;
    usage = addUsage(usage, s.usage);
    if (s.cost) { usd += s.cost.usd; ils += s.cost.ils; } else unpriced = true;
  }
  if (!usage) return null;
  return { usage, cost: unpriced ? null : { usd: Math.round(usd * 1e4) / 1e4, ils: Math.round(ils * 100) / 100 } };
}
