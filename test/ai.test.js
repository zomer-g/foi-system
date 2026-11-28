import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.SESSION_KEY ||= 'test-session-key-0123456789abcdef0123456789';
const { migrate, pool } = await import('../src/db.js');
const ai = await import('../src/ai.js');
await migrate();

const KEY = 'sk-ant-api03-' + 'a'.repeat(40) + 'WXYZ';

test('drafting with a model is off until an admin turns it on', async () => {
  assert.equal(await ai.drafting(), false);
  await ai.setDrafting(true, 'zomerg@gmail.com');
  assert.equal(await ai.drafting(), true);
  await ai.setDrafting(false, 'zomerg@gmail.com');
  assert.equal(await ai.drafting(), false);
});

test('a saved key is stored encrypted and only its last 4 characters are shown', async () => {
  const { warning } = await ai.save('anthropic', KEY, 'zomerg@gmail.com');
  assert.equal(warning, null);
  const { rows } = await pool.query('SELECT key_enc FROM ai_keys WHERE provider=$1', ['anthropic']);
  assert.ok(!rows[0].key_enc.includes(KEY));
  const st = await ai.status();
  const p = st.providers.find((x) => x.key === 'anthropic');
  assert.deepEqual([p.set, p.last4, p.updatedBy], [true, 'WXYZ', 'zomerg@gmail.com']);
  assert.ok(!JSON.stringify(st).includes(KEY.slice(0, -4)));
  assert.deepEqual(st.providers.map((x) => x.key), ['anthropic', 'openai', 'gemini']);
});

test('while drafting is off, the server does not hand out the key', async () => {
  assert.equal(await ai.keyFor('anthropic'), null);
});

test('an odd-looking key is kept with a warning; junk and unknown providers are refused', async () => {
  const { warning } = await ai.save('gemini', 'not-a-gemini-key-but-long-enough', 'x');
  assert.match(warning, /Gemini/);
  await assert.rejects(ai.save('gemini', 'short', 'x'), ai.BadKey);
  await assert.rejects(ai.save('gemini', 'has spaces in the middle of it ok', 'x'), ai.BadKey);
  await assert.rejects(ai.save('mistral', KEY, 'x'), ai.BadKey);
});

test('remove deletes the key', async () => {
  await ai.remove('gemini');
  assert.equal((await ai.status()).providers.find((x) => x.key === 'gemini').set, false);
});

test('admins come from ADMIN_USERNAMES, by Salesforce username', () => {
  delete process.env.ADMIN_USERNAMES;
  assert.ok(ai.isAdmin({ username: 'ZomerG@gmail.com' }));
  assert.ok(!ai.isAdmin({ username: 'foi@htl.org.il' }));
  assert.ok(!ai.isAdmin(null));
  process.env.ADMIN_USERNAMES = 'foi@htl.org.il, zomerg@gmail.com';
  assert.ok(ai.isAdmin({ username: 'foi@htl.org.il' }));
  delete process.env.ADMIN_USERNAMES;
});

test('the drafter: off → null; on with the chosen provider\'s key → that provider and its model', async () => {
  await ai.save('gemini', 'AIza' + 'b'.repeat(35), 'zomerg@gmail.com');
  assert.equal(await ai.active(), null);
  await ai.setDrafting(true, 'zomerg@gmail.com');
  await ai.setDrafter({ provider: 'gemini', geminiModel: 'gemini-test-1' }, 'zomerg@gmail.com');
  const d = await ai.active();
  assert.deepEqual([d.provider, d.model, d.key.startsWith('AIza')], ['gemini', 'gemini-test-1', true]);
  await assert.rejects(ai.setDrafter({ provider: 'mistral' }, 'x'), ai.BadKey);
  await assert.rejects(ai.setDrafter({ geminiModel: 'bad model name!' }, 'x'), ai.BadKey);
  await ai.setDrafting(false, 'zomerg@gmail.com');
  assert.equal(await ai.active(), null);
});

test('a saved Gemini model that Google closed falls back to the default', async () => {
  await ai.setDrafting(true, 'zomerg@gmail.com');
  await ai.setDrafter({ provider: 'gemini', geminiModel: 'gemini-2.5-pro' }, 'zomerg@gmail.com');
  assert.equal((await ai.active()).model, ai.DEFAULT_GEMINI_MODEL);
  await ai.setDrafting(false, 'zomerg@gmail.com');
});

test('standing guidance: lines are trimmed and appended; status carries them', async () => {
  const settings = await import('../src/settings.js');
  await settings.saveGuidance('  כלל ראשון  \n\n', 'zomerg@gmail.com');
  await settings.addGuidance('כלל\nשני', 'zomerg@gmail.com');
  assert.equal(await settings.guidance(), 'כלל ראשון\nכלל שני');
  assert.equal((await ai.status()).guidance, 'כלל ראשון\nכלל שני');
});
