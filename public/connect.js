// "API ו-MCP" (#/connect): how to connect Claude (or any MCP client) and scripts. Both sign in with Salesforce, as the
// user, through the app's own OAuth server; this screen lists those connections and revokes them.

import { $$, view, h, render, api, fullWhen, toast, skeleton } from './lib.js';

const ENDPOINTS = [
  ['GET', '/api/alerts', 'התראות לפי סביבה'], ['GET', '/api/tasks', 'משימות'], ['GET', '/api/cases?kind=foi', 'בקשות מידע'],
  ['GET', '/api/case/:id', 'תיק עם המשפחה, המיילים והקבצים'], ['GET', '/api/email/:id', 'מייל'], ['GET', '/api/search?q=', 'חיפוש'],
  ['GET', '/api/deadlines', 'מועדים'], ['GET', '/api/intake', 'קליטה'], ['GET', '/api/templates', 'תבניות'],
  ['POST', '/api/case/:id', 'עדכון שדות'], ['POST', '/api/apex', 'פעולות Salesforce (תבנית, שליחה, שיוך, ייצוא, מידע לעם)'],
  ['POST', '/api/alerts/act', 'נקרא / בוצע / נודניק'],
];

export async function connectView() {
  render(view, h`<h1>API ו-MCP</h1>${skeleton(3)}`);
  const d = await api('/api/grants');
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
    <h2>חיבורים פעילים (${d.grants.length})</h2>
    <div class="list">${d.grants.length ? d.grants.map((g) => h`<div class="row split" data-grant="${g.id}">
      <div class="grow"><div class="l1"><span class="who">${g.client_name || (g.kind === 'api' ? 'טוקן API' : 'MCP')}</span><span class="tag grey">${g.kind === 'api' ? 'API' : 'MCP'}</span></div>
        <div class="l3"><span>נוצר ${fullWhen(g.created_at)}</span><span>שימוש אחרון ${fullWhen(g.last_seen_at)}</span></div></div>
      <button class="ghost" data-revoke>ביטול</button></div>`) : h`<div class="empty">אין חיבורים</div>`}</div>`);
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
