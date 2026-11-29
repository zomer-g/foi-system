// "API ו-MCP" (#/connect): how to connect Claude (or any MCP client) and scripts. Both sign in with Salesforce, as the
// user, through the app's own OAuth server; this screen lists those connections and revokes them.

import { $, $$, view, h, render, api, fullWhen, toast, skeleton } from './lib.js';

const ENDPOINTS = [
  ['GET', '/api/alerts', 'התראות לפי סביבה'], ['GET', '/api/tasks', 'משימות'], ['GET', '/api/cases?kind=foi', 'בקשות מידע'],
  ['GET', '/api/case/:id', 'תיק עם המשפחה, המיילים והקבצים'], ['GET', '/api/email/:id', 'מייל'], ['GET', '/api/search?q=', 'חיפוש'],
  ['GET', '/api/deadlines', 'מועדים'], ['GET', '/api/intake', 'קליטה'], ['GET', '/api/templates', 'תבניות'],
  ['POST', '/api/case/:id', 'עדכון שדות'], ['POST', '/api/apex', 'פעולות Salesforce (תבנית, שליחה, שיוך, ייצוא, מידע לעם)'],
  ['POST', '/api/alerts/act', 'נקרא / בוצע / נודניק'],
];

export async function connectView() {
  render(view, h`<h1>API ו-MCP</h1>${skeleton(3)}`);
  const [d, it] = await Promise.all([api('/api/grants'), api('/api/bridge-tokens')]);
  render(view, h`<h1>API ו-MCP</h1>
    <p class="muted">חיבור של Claude או של סקריפטים לאפליקציה. כל חיבור עובר דרך הכניסה שלך ל-Salesforce ופועל בדיוק בהרשאות שלך.</p>
    <h2>MCP (Claude)</h2>
    <div class="card">
      <div class="field"><label>כתובת השרת</label><div class="row split"><code class="ltr grow">${d.mcpUrl}</code><button class="ghost" data-copy="${d.mcpUrl}">העתקה</button></div></div>
      <ul class="small">
        <li><b>claude.ai</b>: הגדרות ← Connectors ← Add custom connector, מדביקים את הכתובת ומתחברים עם Salesforce.</li>
        <li><b>Claude Code</b>: <code class="ltr">claude mcp add --transport http foi ${d.mcpUrl}</code>, ואז <code class="ltr">/mcp</code> להתחברות.</li>
      </ul>
      <div class="small muted">${d.tools.length} כלים: ${d.tools.join(', ')}. שליחת מייל והעלאה למידע לעם דורשות אישור מפורש שלך.</div>
    </div>
    <h2>API</h2>
    <div class="card">
      <p class="small">טוקן אישי לסקריפטים: <code class="ltr">Authorization: Bearer &lt;token&gt;</code> על כל כתובת <code class="ltr">/api/…</code> ועל <code class="ltr">/mcp</code>. כתיבה לא צריכה את הכותרת X-FOI.</p>
      <div class="actions"><a class="button" href="/login?kind=api">יצירת טוקן API</a></div>
      <details><summary class="small muted">כתובות עיקריות</summary><ul class="small">${ENDPOINTS.map(([m, p, t]) => h`<li><code class="ltr">${m} ${p}</code> · ${t}</li>`)}</ul></details>
    </div>
    <h2>Instinct (טוקן htlb_)</h2>
    <div class="card" data-instinct>
      <p class="small">טוקן לקריאה בלבד ל-Instinct או לעוזר אחר. הוא רואה רק את התיקים שאתה הבעלים שלהם, עם המענים והמיילים שבהם, ולא יכול לשנות או לשלוח כלום. כתובת: <code class="ltr">${it.apiUrl}</code> · <a href="${it.docsUrl}" target="_blank" rel="noopener">תיעוד</a></p>
      <form class="actions" data-new autocomplete="off">
        <input type="text" name="label" placeholder="שם לזיהוי, למשל Instinct" maxlength="80" aria-label="שם הטוקן">
        <label class="check"><input type="checkbox" name="bodies"> גם תוכן מיילים ונוסח בקשות</label>
        <button>יצירת טוקן ל-Instinct</button>
      </form>
      <div data-shown></div>
      <div class="list">${it.tokens.length ? it.tokens.map((t) => h`<div class="row split" data-bt="${t.id}">
        <div class="grow"><div class="l1"><span class="who">${t.label}</span><span class="tag grey ltr">${t.token_prefix}…</span><span class="tag grey">${t.bodies ? 'כולל תוכן' : 'פרטים בלבד'}</span></div>
          <div class="l3"><span>נוצר ${fullWhen(t.created_at)}</span>${t.expires_at ? h`<span>בתוקף עד ${fullWhen(t.expires_at)}</span>` : ''}<span>שימוש אחרון ${t.last_used_at ? fullWhen(t.last_used_at) : 'טרם'}</span><span>${t.calls_7d} קריאות ב-7 ימים</span></div></div>
        <button class="ghost" data-brevoke>ביטול</button></div>`) : h`<div class="empty">אין טוקנים</div>`}</div>
    </div>
    <h2>חיבורים פעילים (${d.grants.length})</h2>
    <div class="list">${d.grants.length ? d.grants.map((g) => h`<div class="row split" data-grant="${g.id}">
      <div class="grow"><div class="l1"><span class="who">${g.client_name || (g.kind === 'api' ? 'טוקן API' : 'MCP')}</span><span class="tag grey">${g.kind === 'api' ? 'API' : 'MCP'}</span></div>
        <div class="l3"><span>נוצר ${fullWhen(g.created_at)}</span><span>שימוש אחרון ${fullWhen(g.last_seen_at)}</span></div></div>
      <button class="ghost" data-revoke>ביטול</button></div>`) : h`<div class="empty">אין חיבורים</div>`}</div>`);
  $('[data-new]', view).addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target.elements;
    const btn = e.target.querySelector('button');
    btn.disabled = true;
    try {
      const { token } = await api('/api/bridge-tokens', { method: 'POST', body: { label: f.label.value, bodies: f.bodies.checked } });
      render($('[data-shown]', view), h`<div class="card"><b>הטוקן נוצר. העתיקו אותו עכשיו: הוא לא יוצג שוב.</b>
        <div class="row split"><code class="ltr grow" style="word-break:break-all">${token}</code><button class="ghost" data-tcopy>העתקה</button></div>
        <div class="small">מזינים אותו רק בהגדרות של Instinct, לא בצ'אט ולא במייל.</div></div>`);
      $('[data-tcopy]', view).addEventListener('click', () => navigator.clipboard.writeText(token).then(() => toast('הועתק')));
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false;
    }
  });
  $$('[data-brevoke]', view).forEach((b) => b.addEventListener('click', async () => {
    const row = b.closest('[data-bt]');
    if (!confirm('לבטל את הטוקן? Instinct יפסיק לקבל נתונים מיד.')) return;
    b.disabled = true;
    try {
      await api('/api/bridge-tokens/revoke', { method: 'POST', body: { id: row.dataset.bt } });
      toast('הטוקן בוטל');
      row.remove();
    } catch (err) {
      toast(err.message, true);
      b.disabled = false;
    }
  }));
  $$('[data-revoke]', view).forEach((b) => b.addEventListener('click', async () => {
    const row = b.closest('[data-grant]');
    if (!confirm('לבטל את החיבור? התוכנה תצטרך להתחבר מחדש.')) return;
    b.disabled = true;
    try {
      await api('/api/grants/revoke', { method: 'POST', body: { id: row.dataset.grant } });
      toast('החיבור בוטל');
      row.remove();
    } catch (e) {
      toast(e.message, true);
      b.disabled = false;
    }
  }));
}
