// Small crypto helpers: random ids, hashes, PKCE, and AES-256-GCM for refresh tokens at rest.

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

export const random = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const sha256 = (s) => createHash('sha256').update(s).digest('hex');
export const challenge = (verifier) => createHash('sha256').update(verifier).digest('base64url');

function key() {
  const k = process.env.SESSION_KEY;
  if (!k || k.length < 32) throw new Error('SESSION_KEY is not set');
  return createHash('sha256').update(k).digest();
}

// → "v1.<iv>.<tag>.<ciphertext>", all base64url
export function encrypt(plain) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), data.toString('base64url')].join('.');
}

export function decrypt(box) {
  const [v, iv, tag, data] = String(box).split('.');
  if (v !== 'v1') throw new Error('unknown token box');
  const d = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64url')), d.final()]).toString('utf8');
}
