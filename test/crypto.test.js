import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.SESSION_KEY = 'k'.repeat(43);
const { encrypt, decrypt, challenge, random, sha256 } = await import('../src/crypto.js');

test('refresh tokens round-trip and are not stored in clear', () => {
  const box = encrypt('5Aep861refresh-token');
  assert.ok(box.startsWith('v1.'));
  assert.ok(!box.includes('refresh-token'));
  assert.equal(decrypt(box), '5Aep861refresh-token');
  assert.notEqual(encrypt('same'), encrypt('same'));
});

test('a tampered box is rejected', () => {
  const parts = encrypt('secret').split('.');
  parts[3] = Buffer.from('other').toString('base64url');
  assert.throws(() => decrypt(parts.join('.')));
});

test('PKCE challenge is base64url SHA-256 (RFC 7636 example)', () => {
  assert.equal(challenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
});

test('ids are long and random', () => {
  assert.ok(random(32).length >= 43);
  assert.notEqual(random(), random());
  assert.equal(sha256('a').length, 64);
});
