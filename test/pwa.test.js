// The PWA's static contract: the manifest, its icons and screenshots, the service worker's shell list, and the share
// target wiring (manifest → sw.js → server fallback).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';

const PUB = new URL('../public/', import.meta.url);
const read = (p) => readFileSync(new URL(p, PUB));
const manifest = JSON.parse(read('manifest.webmanifest').toString('utf8'));
const sw = read('sw.js').toString('utf8');
const server = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');

function pngSize(buf) {
  assert.equal(buf.toString('ascii', 1, 4), 'PNG');
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}
function jpegSize(buf) {
  for (let i = 2; i < buf.length;) {
    const marker = buf[i + 1];
    if (marker >= 0xc0 && marker <= 0xc3) return [buf.readUInt16BE(i + 7), buf.readUInt16BE(i + 5)];
    i += 2 + buf.readUInt16BE(i + 2);
  }
  throw new Error('no SOF');
}
const sizeOf = (src) => (src.endsWith('.png') ? pngSize : jpegSize)(read(src.slice(1)));

test('manifest has what installability and the install sheet need', () => {
  for (const k of ['id', 'name', 'short_name', 'start_url', 'scope', 'display', 'theme_color', 'background_color']) assert.ok(manifest[k], k);
  assert.equal(manifest.lang, 'he');
  assert.equal(manifest.dir, 'rtl');
  assert.equal(manifest.display, 'standalone');
  assert.ok(manifest.start_url.startsWith(manifest.scope));
  // theme and background match app.css
  const css = read('app.css').toString('utf8');
  assert.ok(css.includes(`--bg: ${manifest.background_color}`));
  assert.ok(css.includes(`--accent: ${manifest.theme_color}`));
});

test('icons exist at their declared sizes, with any and maskable at 192 and 512', () => {
  for (const icon of manifest.icons) {
    const [w, hgt] = sizeOf(icon.src);
    assert.equal(`${w}x${hgt}`, icon.sizes, icon.src);
  }
  for (const purpose of ['any', 'maskable']) {
    for (const s of ['192x192', '512x512']) assert.ok(manifest.icons.some((i) => i.purpose === purpose && i.sizes === s), `${purpose} ${s}`);
  }
  const html = read('index.html').toString('utf8');
  const touch = /rel="apple-touch-icon" href="([^"]+)"/.exec(html)[1];
  assert.deepEqual(sizeOf(touch), [180, 180]);
});

test('screenshots exist at their declared sizes, narrow and wide', () => {
  assert.ok(manifest.screenshots.some((s) => s.form_factor === 'narrow'));
  assert.ok(manifest.screenshots.some((s) => s.form_factor === 'wide'));
  for (const s of manifest.screenshots) {
    const [w, hgt] = sizeOf(s.src);
    assert.equal(`${w}x${hgt}`, s.sizes, s.src);
    assert.ok(s.label);
  }
});

test('shortcuts open app routes inside the scope', () => {
  const routes = ['#/foi/alerts', '#/foi/new', '#/foi/requests', '#/foi/search'];
  assert.deepEqual(manifest.shortcuts.map((s) => s.url.replace(/^\//, '')), routes);
  for (const s of manifest.shortcuts) assert.ok(s.url.startsWith(manifest.scope) && s.name && s.short_name);
});

test('the service worker shell lists every app file, and every listed file exists', () => {
  const files = JSON.parse(/const FILES = (\[[^\]]+\]);/.exec(sw)[1].replace(/'/g, '"'));
  for (const f of files) assert.ok(f === '/' || existsSync(new URL(f.slice(1), PUB)), `missing ${f}`);
  // a new module or page missing from the list would load from the network only, and the SHELL version must change with the list
  for (const f of readdirSync(PUB)) {
    if (/\.(js|css|html|webmanifest)$/.test(f) && f !== 'sw.js' && f !== 'index.html') assert.ok(files.includes(`/${f}`), `${f} not in FILES`);
  }
  assert.ok(files.includes('/offline.html'));
});

test('the service worker never caches data routes', () => {
  const skip = /if \(\/\^\\\/\(([^)]+)\)/.exec(sw)[1].split('|');
  for (const p of ['api', 'login', 'oauth', 'logout', 'mcp', 'help-img', 'share']) assert.ok(skip.includes(p), p);
  assert.ok(!/indexedDB/.test(sw), 'no IndexedDB in the worker');
  // the only things put in Cache Storage are shell files
  assert.match(sw, /if \(res\.ok && FILES\.includes\(url\.pathname\)\)/);
});

test('share target: manifest POSTs multipart to /share, the worker takes it, the server only redirects', () => {
  const st = manifest.share_target;
  assert.equal(st.action, '/share');
  assert.equal(st.method, 'POST');
  assert.equal(st.enctype, 'multipart/form-data');
  assert.equal(st.params.files[0].name, 'files');
  assert.match(sw, /e\.request\.method === 'POST' && url\.pathname === '\/share'/);
  assert.match(sw, /new URL\(ref\)\.origin !== location\.origin/, 'a cross-site referrer is refused');
  // the server fallback drops the body and redirects: no upload, no session use
  const fallback = /if \(p === '\/share' && req\.method === 'POST'\) \{([\s\S]*?)\n    \}/.exec(server)[1];
  assert.match(fallback, /req\.resume\(\)/);
  assert.match(fallback, /redirect\(res, '\/#\/share\?nosw=1'\)/);
  assert.doesNotMatch(fallback, /session|upload|sf/);
});
