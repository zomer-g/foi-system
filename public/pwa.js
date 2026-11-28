// The installed-app side of the PWA: the service worker registration, the "new version" banner, the install button
// (beforeinstallprompt on Chrome / Edge / Android, instructions on iPhone and iPad), and an offline bar.
// Nothing here stores data on the device.

import { $, $$, h, render, toast, openSheet } from './lib.js';

export const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
// iPadOS reports itself as a Mac; touch points tell them apart
export const ios = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

let deferred = null; // the saved beforeinstallprompt event
const listeners = new Set();
const changed = () => listeners.forEach((f) => f());

// can the button do something here: a prompt we hold, or iOS instructions
export const canInstall = () => !standalone() && (!!deferred || ios());
export const onInstallChange = (f) => { listeners.add(f); return () => listeners.delete(f); };

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferred = e;
  changed();
});
window.addEventListener('appinstalled', () => {
  deferred = null;
  changed();
  toast('האפליקציה הותקנה');
});
matchMedia('(display-mode: standalone)').addEventListener?.('change', changed);

export async function install() {
  if (standalone()) return toast('האפליקציה כבר פתוחה כמותקנת');
  if (deferred) {
    const e = deferred;
    deferred = null;
    e.prompt();
    await e.userChoice.catch(() => {}); // a prompt can be used once; Chrome fires a new beforeinstallprompt if declined
    changed();
    return;
  }
  if (ios()) return iosSheet();
  toast('בדפדפן הזה מתקינים מהתפריט: "התקנת אפליקציה" או "הוספה למסך הבית"');
}

function iosSheet() {
  const panel = openSheet('התקנה באייפון ובאייפד', h`<ol class="steps">
      <li>לוחצים על כפתור <b>השיתוף</b> (ריבוע עם חץ למעלה; בספארי בסרגל התחתון או העליון).</li>
      <li>גוללים ובוחרים <b>הוספה למסך הבית</b>.</li>
      <li>לוחצים <b>הוספה</b>. האפליקציה תופיע עם האייקון FOI ותיפתח במסך מלא.</li>
    </ol>
    <p class="small muted">התראות לטלפון באייפון עובדות רק מהאפליקציה המותקנת (iOS 16.4 ומעלה): אחרי ההתקנה פותחים אותה ומפעילים התראות בלשונית ההתראות.</p>`,
    h`<button data-ok>הבנתי</button>`);
  $('[data-ok]', panel).addEventListener('click', () => history.back());
}

// the header button: shown only where it can do something
export function bindInstallButtons() {
  const sync = () => $$('[data-install]').forEach((b) => { b.hidden = !canInstall(); });
  $$('[data-install]').forEach((b) => b.addEventListener('click', install));
  onInstallChange(sync);
  sync();
}

// ---------- updates ----------

let reloading = false;
function showUpdate(reg) {
  if ($('.update-bar')) return;
  const bar = document.createElement('div');
  bar.className = 'update-bar';
  bar.setAttribute('role', 'status');
  render(bar, h`<span>גרסה חדשה זמינה</span><button type="button">רענון</button>`);
  $('button', bar).addEventListener('click', () => {
    reloading = true;
    bar.querySelector('button').disabled = true;
    const w = reg.waiting || reg.installing;
    if (!w) return location.reload();
    // reload on controllerchange (below), or when the worker reports itself active, or after 2 s at the latest:
    // some browsers (Safari in an installed app) don't always fire controllerchange, which left the banner stuck
    w.addEventListener('statechange', () => { if (w.state === 'activated') location.reload(); });
    w.postMessage({ type: 'skipWaiting' });
    setTimeout(() => location.reload(), 2000);
  });
  document.body.append(bar);
}

export function registerWorker() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (reloading) location.reload(); });
  navigator.serviceWorker.register('/sw.js').then((reg) => {
    // a waiting worker with a page already controlled = an update (the very first install has no controller)
    if (reg.waiting && navigator.serviceWorker.controller) showUpdate(reg);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => {
        if (w.state === 'installed' && navigator.serviceWorker.controller) showUpdate(reg);
      });
    });
    // an installed app can stay open for days: look for a new version when it comes back to the front
    let last = Date.now();
    document.addEventListener('visibilitychange', () => {
      if (document.hidden || Date.now() - last < 30 * 60_000) return;
      last = Date.now();
      reg.update().catch(() => {});
    });
  }).catch(() => {});
}

// ---------- offline bar ----------

export function watchNetwork(onBack) {
  const bar = () => $('.offline-bar');
  const sync = () => {
    if (navigator.onLine) {
      if (bar()) { bar().remove(); onBack?.(); }
      return;
    }
    if (bar()) return;
    const b = document.createElement('div');
    b.className = 'offline-bar';
    b.setAttribute('role', 'status');
    b.textContent = 'אין חיבור לרשת. הנתונים לא נשמרים על המכשיר, ולכן יוצגו כשהחיבור יחזור.';
    document.body.append(b);
  };
  window.addEventListener('online', sync);
  window.addEventListener('offline', sync);
  sync();
}
