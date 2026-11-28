import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.TOKEN_PEPPER = 'p'.repeat(43);
const { newToken, hashToken, tokenFromHeaders, rateLimited } = await import('../../src/bridge/tokens.js');

test('tokens are random, well-formed, and stored only as a keyed hash', () => {
  const a = newToken();
  const b = newToken();
  assert.match(a, /^htlb_[A-Za-z0-9_-]{43}$/);
  assert.notEqual(a, b);
  assert.equal(hashToken(a).length, 64);
  assert.ok(!hashToken(a).includes(a.slice(5, 15)));
  process.env.TOKEN_PEPPER = 'q'.repeat(43);
  assert.notEqual(hashToken(a), (() => { process.env.TOKEN_PEPPER = 'p'.repeat(43); return hashToken(a); })());
});

test('the token is read from Bearer or X-API-Key, and junk is ignored', () => {
  const t = newToken();
  assert.equal(tokenFromHeaders({ authorization: `Bearer ${t}` }), t);
  assert.equal(tokenFromHeaders({ 'x-api-key': t }), t);
  assert.equal(tokenFromHeaders({ authorization: 'Bearer abc' }), null);
  assert.equal(tokenFromHeaders({}), null);
});

test('more than 120 calls a minute are limited', () => {
  const now = 1_000_000;
  for (let i = 0; i < 120; i++) assert.equal(rateLimited(7, now), false);
  assert.equal(rateLimited(7, now), true);
  assert.equal(rateLimited(7, now + 61_000), false);
});
