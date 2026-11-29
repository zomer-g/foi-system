// Out-of-band approval for the MCP tools whose effect leaves the org: an email, a general outreach, an upload to מידע לעם.
// `confirmed: true` is an argument the model sets, so text planted in an incoming email that a tool returned could make
// a model set it too. Such a call therefore only records the exact request here; the user sees it in the app (a phone
// notification links there) and approves it, and the app runs it with the user's own web session. The model learns
// the outcome from approval_status. A request is good for 30 minutes and runs at most once.

import { pool, audit } from './db.js';
import { random } from './crypto.js';
import * as push from './push.js';

export const TTL_MINUTES = 30;
const ID_RE = /^[A-Za-z0-9_-]{16,40}$/;

// tool → { run(args, sf), preview?(args, sf) }, registered by mcp.js next to the tool itself
const tools = new Map();
export const register = (tool, def) => tools.set(tool, def);

export class ApprovalError extends Error {}

// summary: { title, fields: [[label, value]], html? } — what the approval page shows, built by the tool from its args
export async function request(s, tool, args, summary, origin) {
  if (!tools.has(tool)) throw new Error(`no approval handler for ${tool}`);
  const id = random(18);
  await pool.query(`INSERT INTO mcp_approvals(id, sf_user_id, tool, args, summary, client_name) VALUES($1,$2,$3,$4,$5,$6)`,
    [id, s.sf_user_id, tool, JSON.stringify(args), JSON.stringify(summary), s.client_name || null]);
  audit(s, `approvalRequest:${tool}`, args.case_id || null, true, { approval: id });
  push.sendTo(s.sf_user_id, { title: 'נדרש אישור לפעולה מ-MCP', body: summary.title, url: `/#/approve/${id}`, tag: `approve-${id}` })
    .catch((e) => console.error('[approvals] push', e.message));
  return {
    status: 'awaiting_approval', approval_id: id, approve_url: `${origin}/#/approve/${id}`, expires_minutes: TTL_MINUTES,
    next: 'Nothing was done yet. Ask the user to open approve_url (a notification was also sent to their phone), check the content and approve it there. Then call approval_status with approval_id.',
  };
}

async function load(userId, id) {
  if (!ID_RE.test(String(id || ''))) throw new ApprovalError('מזהה אישור לא תקין');
  const { rows: [r] } = await pool.query(`SELECT *, (created_at < now() - interval '${TTL_MINUTES} minutes') AS stale FROM mcp_approvals WHERE id=$1 AND sf_user_id=$2`,
    [id, userId]);
  if (!r) throw new ApprovalError('בקשת האישור לא נמצאה');
  return r;
}
const statusOf = (r) => (r.status === 'pending' && r.stale ? 'expired' : r.status);

// for the app's approval page (and approval_status): the request as recorded, and a fresh preview where the tool has one
export async function get(userId, id, sf = null) {
  const r = await load(userId, id);
  const status = statusOf(r);
  const args = JSON.parse(r.args);
  let preview = null;
  const def = tools.get(r.tool);
  if (sf && status === 'pending' && def?.preview) preview = await def.preview(args, sf).catch((e) => ({ error: e.message }));
  return { id: r.id, tool: r.tool, status, client: r.client_name, createdAt: r.created_at, decidedAt: r.decided_at,
    summary: JSON.parse(r.summary), preview, result: r.result ? JSON.parse(r.result) : null };
}

// the user's decision, from the app's web session only (server.js refuses bearer tokens here)
export async function decide(s, sf, id, approve) {
  await load(s.sf_user_id, id);
  // claim it atomically: a double click or two devices can't run it twice
  const { rows: [r] } = await pool.query(`UPDATE mcp_approvals SET status=$3, decided_at=now() WHERE id=$1 AND sf_user_id=$2 AND status='pending'
    AND created_at >= now() - interval '${TTL_MINUTES} minutes' RETURNING *`, [id, s.sf_user_id, approve ? 'running' : 'rejected']);
  if (!r) throw new ApprovalError('הבקשה כבר טופלה או שפג תוקפה');
  const args = JSON.parse(r.args);
  if (!approve) {
    audit(s, `approvalReject:${r.tool}`, args.case_id || null, true, { approval: id });
    return { status: 'rejected' };
  }
  try {
    const out = await tools.get(r.tool).run(args, sf);
    await pool.query("UPDATE mcp_approvals SET status='done', result=$2 WHERE id=$1", [id, JSON.stringify(out ?? null)]);
    audit(s, `mcp:${r.tool}`, args.case_id || null, true, { approval: id, ...detail(r.tool, args) });
    return { status: 'done', result: out };
  } catch (e) {
    await pool.query("UPDATE mcp_approvals SET status='failed', result=$2 WHERE id=$1", [id, JSON.stringify({ error: e.message })]).catch(() => {});
    audit(s, `mcp:${r.tool}`, args.case_id || null, false, { approval: id, error: e.message });
    throw e;
  }
}

// what the audit log keeps of each approved action (as the app's own sends keep)
function detail(tool, a) {
  if (tool === 'send_email') return { to: a.to, cc: a.cc || [], subject: a.subject, files: (a.content_version_ids || []).length };
  if (tool === 'outreach_send') return { accounts: (a.account_ids || []).length, subject: a.subject, role: a.recipient_role || null, test: a.test_address || null };
  if (tool === 'odata_upload') return { files: (a.version_ids || []).length, subject: a.subject, public: a.is_public === true };
  return {};
}
