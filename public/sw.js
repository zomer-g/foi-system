// Service worker: makes the app installable and opens instantly. It caches the app shell only, plus an offline page.
// Case data, emails and files are never cached: /api, /login, /oauth and /logout always go to the network. It also
// shows Web Push notifications (a case number or a task count, never email content), runs their buttons, opens the app
// on a tap, and receives files shared from the phone (share target, held in memory only, see below).
const SHELL = 'foi-shell-v29';
const FILES = ['/', '/app.js', '/lib.js', '/foi.js', '/tasks.js', '/export.js', '/petition.js', '/admin.js', '/connect.js', '/help.js', '/pwa.js', '/opentabs.js',
  '/share.js', '/approve.js', '/bank.js', '/gantt.js', '/control.js', '/app.css', '/manifest.webmanifest', '/offline.html', '/offline.js', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png'];
// shells before v17 had no "new version" banner, and v17's banner could hang where controllerchange never fires: a page
// running one of them may never ask us to take over, so we do it ourselves
const BANNER_SINCE = 18;

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    await caches.open(SHELL).then((c) => c.addAll(FILES));
    const versions = (await caches.keys()).map((k) => Number((/^foi-shell-v(\d+)$/.exec(k) || [])[1])).filter(Boolean);
    // first install, or the open pages are too old to show the banner: take over at once; otherwise wait for "רענון"
    if (!self.registration.active || versions.some((n) => n < BANNER_SINCE)) await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== SHELL).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('message', (e) => {
  const m = e.data || {};
  if (m.type === 'skipWaiting') self.skipWaiting();
  else if (m.type === 'share-get') e.ports[0]?.postMessage(shares.get(m.id)?.data || null);
  else if (m.type === 'share-drop') shares.get(m.id)?.done();
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  if (e.request.method === 'POST' && url.pathname === '/share') return e.respondWith(receiveShare(e));
  if (e.request.method !== 'GET') return;
  if (/^\/(api|login|oauth|logout|dev-login|healthz|help-img|mcp|share)(\/|$)/.test(url.pathname)) return;
  // network first, so a deploy shows at once; offline: the cached shell file, and for a page the offline page.
  // On a network that barely answers, a shell file falls back to its cached copy after 4 s instead of waiting minutes.
  const net = fetch(e.request);
  net.catch(() => {}); // a late failure after the cached copy was served is no error
  if (FILES.includes(url.pathname)) {
    e.respondWith(Promise.race([net, new Promise((r) => setTimeout(r, 4000))]).then(async (res) => {
      if (res) {
        if (res.ok) { const copy = res.clone(); caches.open(SHELL).then((c) => c.put(e.request, copy)); }
        return res;
      }
      return (await caches.match(url.pathname)) || net;
    }).catch(async () => (await caches.match(url.pathname))
      || new Response('offline', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })));
    return;
  }
  e.respondWith(net.then((res) => {
    if (res.ok && FILES.includes(url.pathname)) {
      const copy = res.clone();
      caches.open(SHELL).then((c) => c.put(e.request, copy));
    }
    return res;
  }).catch(async () => (await caches.match(e.request.mode === 'navigate' ? '/offline.html' : url.pathname))
    || new Response('offline', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })));
});

// ---------- share target ----------
// The phone's share sheet POSTs a multipart form to /share (manifest share_target). We read it here and keep it in this
// worker's memory only (never Cache Storage or IndexedDB) until the page at #/share takes it, or 3 minutes pass. The
// upload goes from that page through /api/case/:id/upload with the session cookie and X-FOI, after the user picks a
// request and confirms, so nothing here writes to Salesforce. CSRF: a POST with another site as referrer is refused,
// and even an accepted one only shows the picker; without a worker the POST reaches the server, which drops the body
// and redirects (server.js).
const shares = new Map();
const HOLD_MS = 3 * 60_000;
const MAX_FILES = 10;
const MAX_FILE = 15 * 1024 * 1024; // the server's upload limit

async function receiveShare(e) {
  const to = (q) => Response.redirect(`/#/share?${q}`, 303);
  const ref = e.request.referrer;
  if (ref && new URL(ref).origin !== location.origin) return to('error=origin');
  let form;
  try { form = await e.request.formData(); } catch { return to('error=read'); }
  const all = form.getAll('files').filter((f) => f instanceof File && f.size);
  const files = all.slice(0, MAX_FILES).filter((f) => f.size <= MAX_FILE);
  const data = {
    title: String(form.get('title') || '').slice(0, 500), text: String(form.get('text') || '').slice(0, 20_000),
    url: String(form.get('url') || '').slice(0, 2_000), files, skipped: all.length - files.length,
  };
  if (!files.length && !data.text && !data.url) return to('error=empty');
  // signed out: signing in leaves the app (Salesforce), and the share can't survive that; say so instead of holding it
  try {
    if ((await fetch('/api/me', { credentials: 'same-origin' })).status === 401) return to('signin=1');
  } catch { return to('error=offline'); }
  const id = crypto.randomUUID();
  let done;
  const held = new Promise((r) => { done = r; setTimeout(r, HOLD_MS); });
  shares.set(id, { data, done });
  // keeps this worker alive while the share waits for the page, then forgets it
  e.waitUntil(held.then(() => shares.delete(id)));
  return to(`id=${id}`);
}

self.addEventListener('push', (e) => {
  let p = {};
  try { p = e.data ? e.data.json() : {}; } catch { /* not JSON */ }
  e.waitUntil(self.registration.showNotification(p.title || 'FOI', {
    body: p.body || '', tag: p.tag, renotify: !!p.tag, lang: 'he', dir: 'rtl',
    icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', data: { url: p.url || '/#/foi/alerts', acts: p.acts || {} },
    actions: (p.actions || []).slice(0, 2),
  }));
});

// a button (read, done, snooze) acts in the background as the signed-in user, without opening the app
async function act(body) {
  const res = await fetch('/api/alerts/act', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-FOI': '1' }, body: JSON.stringify(body) });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    await self.registration.showNotification('הפעולה לא בוצעה', { body: err.error || 'פתחו את האפליקציה ונסו שוב', lang: 'he', dir: 'rtl', icon: '/icons/icon-192.png', data: { url: '/#/foi/alerts' } });
  }
}

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const acts = e.notification.data?.acts || {};
  if (e.action && acts[e.action]) return e.waitUntil(act(acts[e.action]));
  const target = new URL(e.notification.data?.url || '/', self.location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
    const w = wins.find((c) => new URL(c.url).origin === self.location.origin);
    if (w) return w.navigate(target).then((c) => (c || w).focus());
    return self.clients.openWindow(target);
  }));
});
