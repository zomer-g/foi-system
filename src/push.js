// Web Push to the phone (the installed PWA). Users opt in per browser. A background check every few minutes runs as
// each subscribed user, with their own Salesforce session, so it only sees what Salesforce lets them see:
//   - incoming email on their cases: one notification per case, the case number only (no sender, subject or text),
//     again when a snooze ends and it is still unread
//   - after 07:15 Israel time, once a day: each task due today (or a summary when there are more than 5)
// VAPID_PRIVATE_KEY (an xhostd secret, any string) is hashed into the P-256 key; the public key is derived from it.

import webpush from 'web-push';
import { createECDH, createHash, randomBytes } from 'node:crypto';
import { pool } from './db.js';
import { Sf, SalesforceError } from './sf.js';
import * as data from './data.js';

const CHECK_MS = 3 * 60_000;
const DAILY_AT = '07:15';
const MAX_PER_RUN = 3; // more cases than this in one check become a single summary

let keys = null;
function vapid() {
  if (keys) return keys;
  let secret = process.env.VAPID_PRIVATE_KEY;
  if (!secret) {
    if (process.env.NODE_ENV === 'production') return null;
    secret = randomBytes(32).toString('hex');
    console.log('[push] no VAPID_PRIVATE_KEY: using a throwaway key (development only)');
  }
  const priv = createHash('sha256').update(secret).digest();
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(priv);
  keys = { publicKey: ecdh.getPublicKey().toString('base64url'), privateKey: priv.toString('base64url') };
  webpush.setVapidDetails(process.env.PUSH_SUBJECT || 'https://foi-zomerg.xhostd.app', keys.publicKey, keys.privateKey);
  return keys;
}

export const enabled = () => !!vapid();

export async function state(userId) {
  const { rows: [r] } = await pool.query('SELECT count(*)::int AS n FROM push_subs WHERE sf_user_id=$1', [userId]);
  return { enabled: enabled(), publicKey: vapid()?.publicKey || null, subscriptions: r.n };
}

// the browsers' push services: the server posts to the endpoint every few minutes, so it must not be any URL
const PUSH_HOSTS = ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'push.services.mozilla.com', 'notify.windows.com', 'push.apple.com'];
function pushHost(endpoint) {
  try {
    const h = new URL(endpoint).hostname;
    return PUSH_HOSTS.some((x) => h === x || h.endsWith(`.${x}`));
  } catch {
    return false;
  }
}

export async function subscribe(userId, sub) {
  if (!enabled()) throw new data.BadRequest('התראות לא מוגדרות בשרת');
  const ok = typeof sub?.endpoint === 'string' && /^https:\/\/[^\s]{10,1000}$/.test(sub.endpoint) && pushHost(sub.endpoint)
    && typeof sub.keys?.p256dh === 'string' && typeof sub.keys?.auth === 'string' && sub.keys.p256dh.length < 200 && sub.keys.auth.length < 100;
  if (!ok) throw new data.BadRequest('הרשמה לא תקינה');
  await pool.query(`INSERT INTO push_subs(endpoint, sf_user_id, p256dh, auth) VALUES($1,$2,$3,$4)
    ON CONFLICT (endpoint) DO UPDATE SET sf_user_id=$2, p256dh=$3, auth=$4`, [sub.endpoint, userId, sub.keys.p256dh, sub.keys.auth]);
  // start the email check from now, not from the beginning of time
  await pool.query(`INSERT INTO user_state(sf_user_id, push_mail_at) VALUES($1, now())
    ON CONFLICT (sf_user_id) DO UPDATE SET push_mail_at = COALESCE(user_state.push_mail_at, now())`, [userId]);
  return state(userId);
}

export async function unsubscribe(userId, endpoint) {
  await pool.query('DELETE FROM push_subs WHERE sf_user_id=$1 AND endpoint=$2', [userId, String(endpoint || '')]);
  return state(userId);
}

// → { sent, failed }; subscriptions the push service says are gone are deleted
export async function sendTo(userId, payload) {
  if (!enabled()) return { sent: 0, failed: 0 };
  const { rows } = await pool.query('SELECT endpoint, p256dh, auth FROM push_subs WHERE sf_user_id=$1', [userId]);
  let sent = 0;
  let failed = 0;
  await Promise.all(rows.map(async (r) => {
    try {
      await webpush.sendNotification({ endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth } }, JSON.stringify(payload), { TTL: 6 * 3600, timeout: 15_000 });
      sent += 1;
      pool.query('UPDATE push_subs SET last_ok_at=now() WHERE endpoint=$1', [r.endpoint]).catch(() => {});
    } catch (e) {
      failed += 1;
      if (e.statusCode === 404 || e.statusCode === 410) await pool.query('DELETE FROM push_subs WHERE endpoint=$1', [r.endpoint]);
      else console.error('[push] send', e.statusCode || '', e.message);
    }
  }));
  return { sent, failed };
}

const israelClock = () => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());

// the user's most recent live session that can still reach Salesforce
async function sessionOf(userId) {
  const { rows: [s] } = await pool.query(`SELECT * FROM sessions WHERE sf_user_id=$1 AND last_seen_at > now() - interval '30 days'
    ORDER BY (refresh_enc IS NOT NULL) DESC, (kind = 'web') DESC, last_seen_at DESC LIMIT 1`, [userId]);
  return s || null;
}

// Every notification carries its own buttons; the service worker posts the chosen one to /api/alerts/act as the user.
// Chrome on Android shows two buttons, so: email → read / snooze an hour; task → done / tomorrow, and a tap on a
// follow-up task opens the composer with its template.
const MAIL_ACTIONS = [{ action: 'read', title: 'סמן כנקרא' }, { action: 'snooze', title: 'נודניק לשעה' }];
const mailActs = (ids) => ({ read: { op: 'mailRead', ids }, snooze: { op: 'mailSnooze', ids, minutes: 60 } });

async function pushMail(userId, mails, again = false) {
  const byCase = new Map();
  for (const m of mails) {
    if (!byCase.has(m.ParentId)) byCase.set(m.ParentId, { num: m.Parent?.CaseNumber || '', ids: [] });
    byCase.get(m.ParentId).ids.push(m.Id);
  }
  const title = again ? 'תזכורת: מייל שלא נקרא' : 'מייל נכנס';
  if (byCase.size <= MAX_PER_RUN) {
    for (const [caseId, c] of byCase) {
      await sendTo(userId, { title, body: `תיק ${c.num}`, url: `/#/case/${caseId}`, tag: `mail-${caseId}`, actions: MAIL_ACTIONS, acts: mailActs(c.ids) });
    }
  } else {
    const cases = [...byCase.values()];
    const ids = cases.flatMap((c) => c.ids).slice(0, 50);
    await sendTo(userId, { title: `${mails.length} מיילים ${again ? 'שלא נקראו' : 'נכנסים'}`, body: `תיקים ${cases.slice(0, 6).map((c) => c.num).join(', ')}${cases.length > 6 ? '…' : ''}`,
      url: '/#/inbox?unread=1', tag: 'mail', actions: MAIL_ACTIONS, acts: mailActs(ids) });
  }
}

const TASK_TITLE = { receipt: 'לשלוח בקשה לאישור קבלה', overdue: 'חלף המועד: לשלוח תזכורת' };
const TASK_URL = { receipt: 'receipt', overdue: 'reminder' };
const TASK_ACTIONS = [{ action: 'done', title: 'בוצע' }, { action: 'snooze', title: 'נודניק למחר' }];
const REM_TITLE = { receipt: 'לשלוח בקשה לאישור קבלה', deadline: 'המועד לפי החוק מתקרב: לשלוח תזכורת' };
const REM_URL = { receipt: 'receipt', deadline: 'reminder' };
const REM_ACTIONS = TASK_ACTIONS;
const snoozedIds = async (userId) => new Set((await pool.query('SELECT record_id FROM snoozes WHERE sf_user_id=$1 AND until > now()', [userId])).rows.map((r) => r.record_id));

export async function checkUser(userId) {
  const s = await sessionOf(userId);
  if (!s) return;
  const sf = new Sf(s);
  const { rows: [st] } = await pool.query(`INSERT INTO user_state(sf_user_id, push_mail_at) VALUES($1, now())
    ON CONFLICT (sf_user_id) DO UPDATE SET push_mail_at = COALESCE(user_state.push_mail_at, now()) RETURNING push_mail_at`, [userId]);

  // incoming email
  const since = st.push_mail_at ? new Date(st.push_mail_at) : new Date();
  const mails = await data.newMail(sf, since, 50);
  if (mails.length) {
    await pushMail(userId, mails);
    await pool.query('UPDATE user_state SET push_mail_at=$2 WHERE sf_user_id=$1', [userId, new Date(mails.at(-1).CreatedDate).toISOString()]);
  }

  // snoozes that ended: alert again what is still unread
  // (a snoozed request reminder just comes back in the alerts list, and in the next morning's push)
  // (deleted only after Salesforce answered, so a failed call brings them back on the next round)
  const { rows: woke } = await pool.query('SELECT record_id FROM snoozes WHERE sf_user_id=$1 AND until <= now()', [userId]);
  const wokeMail = woke.filter((r) => r.record_id.startsWith('02s')).map((r) => r.record_id).slice(0, 50);
  const unread = wokeMail.length ? await data.unreadOf(sf, wokeMail) : [];
  const gone = [...wokeMail, ...woke.map((r) => r.record_id).filter((id) => !id.startsWith('02s'))];
  if (gone.length) await pool.query('DELETE FROM snoozes WHERE sf_user_id=$1 AND until <= now() AND record_id = ANY($2)', [userId, gone]);
  if (unread.length) await pushMail(userId, unread, true);

  // the morning: each task due today (new from the 07:00 job, or snoozed to today), claimed in the database so it goes out once
  if (israelClock() >= DAILY_AT) {
    const day = data.israelDay();
    const { rows: [due] } = await pool.query(`SELECT 1 FROM user_state WHERE sf_user_id=$1
      AND (push_daily_on IS NULL OR push_daily_on < $2::date)`, [userId, day]);
    // read Salesforce first and claim the day after: a failed read leaves the morning summary for the next round
    const morning = due ? await data.morningTasks(sf) : null;
    const snz0 = due ? await snoozedIds(userId) : null;
    const reminders = due ? (await data.requestReminders(sf, day)).filter((r) => !snz0.has(r.id)) : null;
    const { rowCount } = due ? await pool.query(`UPDATE user_state SET push_daily_on=$2 WHERE sf_user_id=$1
      AND (push_daily_on IS NULL OR push_daily_on < $2::date)`, [userId, day]) : { rowCount: 0 };
    if (rowCount) {
      const { today, late } = morning;
      if (today.length && today.length <= 5) {
        for (const t of today) {
          const url = t.caseId ? `/#/case/${t.caseId}${TASK_URL[t.kind] ? `?compose=${TASK_URL[t.kind]}` : ''}` : '/#/tasks';
          await sendTo(userId, { title: TASK_TITLE[t.kind] || 'משימה להיום', body: t.caseNumber ? `תיק ${t.caseNumber}` : '', url, tag: `task-${t.id}`,
            actions: TASK_ACTIONS, acts: { done: { op: 'taskDone', id: t.id }, snooze: { op: 'taskSnooze', id: t.id, days: 1 } } });
        }
        if (late) await sendTo(userId, { title: 'משימות באיחור', body: `${late} משימות`, url: '/#/foi/alerts', tag: 'late' });
      } else if (today.length || late) {
        await sendTo(userId, { title: 'משימות להיום', body: `${today.length} להיום · ${late} באיחור`, url: '/#/foi/alerts', tag: 'daily' });
      }
      // request reminders (receipt after 14 days, deadline today or tomorrow), each once a morning while it stands
      const rems = reminders;
      if (rems.length && rems.length <= 5) {
        for (const r of rems) {
          await sendTo(userId, { title: REM_TITLE[r.kind], body: `תיק ${r.case.CaseNumber}${r.case.Account?.Name ? ` · ${r.case.Account.Name}` : ''}`,
            url: `/#/case/${r.case.Id}?compose=${REM_URL[r.kind]}`, tag: r.id, actions: REM_ACTIONS,
            acts: { done: { op: 'remDone', ids: [r.id] }, snooze: { op: 'remSnooze', ids: [r.id], days: 1 } } });
        }
      } else if (rems.length) {
        const n = (k) => rems.filter((r) => r.kind === k).length;
        await sendTo(userId, { title: `${rems.length} תזכורות לבקשות`, body: `${n('receipt')} לאישור קבלה · ${n('deadline')} מועד מתקרב`, url: '/#/foi/alerts', tag: 'reminders' });
      }
    }
  }
}

const USER_CAP_MS = 2 * 60_000;
let running = false;
async function checkAll() {
  if (running || !enabled()) return;
  running = true;
  try {
    const { rows } = await pool.query('SELECT DISTINCT sf_user_id FROM push_subs');
    for (const { sf_user_id: userId } of rows) {
      // one stuck user must not hold the loop (and its `running` flag) for everyone else
      let timer;
      const cap = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('check timed out')), USER_CAP_MS); });
      await Promise.race([checkUser(userId), cap]).finally(() => clearTimeout(timer)).catch((e) => {
        const expired = e instanceof SalesforceError && (e.status === 401 || e.code === 'invalid_grant' || e.code === 'session_expired');
        console.error('[push] check', userId, expired ? 'session expired' : e.message);
      });
    }
  } finally {
    running = false;
  }
}

const timers = [];
export function stop() {
  timers.splice(0).forEach((t) => clearTimeout(t));
}
export function start() {
  if (!enabled()) return console.log('[push] VAPID_PRIVATE_KEY is not set: push is off');
  const run = () => checkAll().catch((e) => console.error('[push] check all', e.message));
  timers.push(setInterval(run, CHECK_MS).unref(), setTimeout(run, 20_000).unref());
}
