// "#/approve/:id": an MCP action that leaves the org (an email, an outreach, an upload to מידע לעם) waits here for the
// user's own approval (src/approvals.js). The page shows exactly what will run; only this click runs it.

import { $, view, h, render, api, toast, sanitize, mailFrame, fullWhen } from './lib.js';

const TOOL = { send_email: 'שליחת מייל', outreach_send: 'פנייה כללית', odata_upload: 'העלאה למידע לעם' };
const STATUS = { pending: 'ממתין לאישור', running: 'מתבצע', done: 'בוצע', rejected: 'נדחה', failed: 'נכשל', expired: 'פג תוקף (30 דקות)' };

export async function approveView(id) {
  render(view, h`<div class="card"><p class="muted">טוען…</p></div>`);
  const a = await api(`/api/approvals/${encodeURIComponent(id)}`);
  const pending = a.status === 'pending';
  const p = a.preview;
  render(view, h`<div class="crumbs">אישור פעולה מ-MCP</div>
    <div class="card">
      <h2>${TOOL[a.tool] || a.tool}</h2>
      <div class="note ${pending ? 'warn' : a.status === 'done' ? 'ok' : 'bad'}">${STATUS[a.status] || a.status}</div>
      <p class="small muted">התבקש על ידי תוכנה שקוראת לעצמה <b>${a.client || 'MCP'}</b>, ${fullWhen(a.createdAt)}.
        יש לאשר רק אם ביקשת את הפעולה הזו עכשיו, והתוכן למטה הוא בדיוק מה שהתכוונת אליו.</p>
      <dl class="kv">${a.summary.fields.map(([k, v]) => h`<dt>${k}</dt><dd>${v}</dd>`)}</dl>
      ${p && !p.error && Array.isArray(p.recipients) ? h`<div class="note ${p.recipients.length ? 'ok' : 'bad'}">${p.recipients.length} רשויות עם כתובת${p.missing?.length ? ` · ${p.missing.length} בלי כתובת` : ''}${p.sampleTo ? h` · לדוגמה: <span class="ltr">${p.sampleTo}</span>` : ''}</div>` : ''}
      ${p?.error ? h`<div class="note bad">התצוגה המקדימה נכשלה: ${p.error}</div>` : ''}
      ${a.summary.html ? h`<iframe class="sample" sandbox="allow-same-origin allow-popups" title="תוכן המייל" referrerpolicy="no-referrer"></iframe>` : ''}
      ${a.summary.text ? h`<pre class="plain">${a.summary.text}</pre>` : ''}
      ${a.result?.error ? h`<div class="note bad">${a.result.error}</div>` : ''}
      ${pending ? h`<div class="actions"><button data-yes>אישור וביצוע</button><button class="ghost" data-no>דחייה</button></div>` : ''}
    </div>`);
  const frame = $('iframe', view);
  if (frame) mailFrame(frame, sanitize(a.summary.html));
  if (!pending) return;
  const decide = async (approve, btn) => {
    btn.disabled = true;
    try {
      const r = await api(`/api/approvals/${encodeURIComponent(id)}`, { method: 'POST', body: { approve } });
      toast(r.status === 'done' ? 'בוצע' : 'נדחה');
    } catch (e) {
      toast(e.message, true);
    }
    await approveView(id);
  };
  $('[data-yes]', view).addEventListener('click', (e) => decide(true, e.currentTarget));
  $('[data-no]', view).addEventListener('click', (e) => decide(false, e.currentTarget));
}
