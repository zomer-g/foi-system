// Alert actions shared by the app, the notification buttons (via the service worker) and MCP: mark email read, snooze
// it (the app's own snoozes table, ids only), and close or move a task. Each runs as the signed-in user.

import { pool, audit } from './db.js';
import * as data from './data.js';

export async function snoozed(userId) {
  const { rows } = await pool.query('SELECT record_id FROM snoozes WHERE sf_user_id=$1 AND until > now()', [userId]);
  return new Set(rows.map((r) => r.record_id));
}

export async function act(s, sf, body) {
  const userId = s.sf_user_id;
  const done = (out) => { data.forgetAlerts(userId); return out; };
  switch (body.op) {
    case 'mailRead': {
      const out = await data.markRead(sf, body.ids);
      await pool.query('DELETE FROM snoozes WHERE sf_user_id=$1 AND record_id = ANY($2)', [userId, body.ids]);
      audit(s, 'mailRead', null, true, { ids: body.ids.length });
      return done(out);
    }
    case 'mailSnooze': {
      data.emailIds(body.ids);
      const until = body.until === 'morning' ? data.israelTime(data.addDays(data.israelDay(), 1), '08:00')
        : new Date(Date.now() + Math.min(Math.max(Number(body.minutes) || 60, 5), 7 * 1440) * 60_000);
      for (const x of body.ids) {
        await pool.query(`INSERT INTO snoozes(sf_user_id, record_id, until) VALUES($1,$2,$3)
          ON CONFLICT (sf_user_id, record_id) DO UPDATE SET until=$3`, [userId, x, until.toISOString()]);
      }
      return done({ ok: true, until: until.toISOString() });
    }
    case 'taskDone':
    case 'taskSnooze': {
      const patch = body.op === 'taskDone' ? { done: true } : { date: data.addDays(data.israelDay(), Math.min(Math.max(Number(body.days) || 1, 1), 60)) };
      const out = await data.updateTask(sf, body.id, patch);
      audit(s, body.op, body.id, true, out.ActivityDate ? { date: out.ActivityDate } : null);
      return done(out);
    }
    // a reminder the app worked out (data.requestReminders): "done" hides it for good, a snooze until a time
    case 'remDone':
    case 'remSnooze': {
      if (!Array.isArray(body.ids) || !body.ids.length || body.ids.length > 50 || !body.ids.every((x) => data.REMINDER_ID.test(x))) {
        throw new data.BadRequest('רשימת תזכורות לא תקינה');
      }
      const until = body.op === 'remDone' ? new Date(Date.now() + 3650 * 86_400_000)
        : body.until === 'morning' ? data.israelTime(data.addDays(data.israelDay(), 1), '08:00')
          : data.israelTime(data.addDays(data.israelDay(), Math.min(Math.max(Number(body.days) || 1, 1), 30)), '08:00');
      for (const x of body.ids) {
        await pool.query(`INSERT INTO snoozes(sf_user_id, record_id, until) VALUES($1,$2,$3)
          ON CONFLICT (sf_user_id, record_id) DO UPDATE SET until=$3`, [userId, x, until.toISOString()]);
      }
      audit(s, body.op, null, true, { ids: body.ids.length });
      return done({ ok: true, until: until.toISOString() });
    }
    default: throw new data.BadRequest('פעולה לא מוכרת');
  }
}
