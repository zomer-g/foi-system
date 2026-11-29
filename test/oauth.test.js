import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.SESSION_KEY ||= 'test-session-key-0123456789abcdef0123456789';
const { migrate, pool } = await import('../src/db.js');
const oauth = await import('../src/oauth.js');
const mcp = await import('../src/mcp.js');
const approvals = await import('../src/approvals.js');
const { challenge, random, sha256 } = await import('../src/crypto.js');
await migrate();

const user = { id: '005000000000001AAA', name: 'בודק', username: 'test@example.org', email: 'test@example.org', instance: 'https://htl3.my.salesforce.com' };

test('MCP client: register, authorize with PKCE, exchange the code once, rotate the refresh token', async () => {
  await assert.rejects(oauth.register({ redirect_uris: ['http://evil.example/cb'] }), oauth.OAuthError);
  const c = await oauth.register({ redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], client_name: 'Claude' });
  const verifier = random(48);
  const p = { client_id: c.client_id, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', response_type: 'code', code_challenge: challenge(verifier), code_challenge_method: 'S256', state: 'xyz' };
  await assert.rejects(oauth.checkAuthorize({ ...p, redirect_uri: 'https://claude.ai/other' }), oauth.OAuthError);
  await assert.rejects(oauth.checkAuthorize({ ...p, code_challenge_method: 'plain' }), oauth.OAuthError);
  const a = await oauth.checkAuthorize(p);
  assert.match(oauth.consentPage(a), /Claude/);

  const out = await oauth.finish({ kind: 'mcp', ...a }, user, null);
  const back = new URL(out.redirect);
  assert.equal(back.origin + back.pathname, 'https://claude.ai/api/mcp/auth_callback');
  assert.equal(back.searchParams.get('state'), 'xyz');
  const code = back.searchParams.get('code');

  await assert.rejects(oauth.token({ grant_type: 'authorization_code', code, code_verifier: random(48), client_id: c.client_id }), oauth.OAuthError);
  // a failed verifier still spends the code
  await assert.rejects(oauth.token({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: c.client_id }), oauth.OAuthError);

  const out2 = await oauth.finish({ kind: 'mcp', ...a }, user, null);
  const code2 = new URL(out2.redirect).searchParams.get('code');
  const t = await oauth.token({ grant_type: 'authorization_code', code: code2, code_verifier: verifier, client_id: c.client_id, redirect_uri: p.redirect_uri });
  assert.equal(t.token_type, 'Bearer');
  const { rows: [s] } = await pool.query('SELECT kind, sf_user_id FROM sessions WHERE id_hash=$1', [sha256(t.access_token)]);
  assert.deepEqual({ ...s }, { kind: 'mcp', sf_user_id: user.id });

  const t2 = await oauth.token({ grant_type: 'refresh_token', refresh_token: t.refresh_token });
  assert.notEqual(t2.access_token, t.access_token);
  await assert.rejects(oauth.token({ grant_type: 'refresh_token', refresh_token: t.refresh_token }), oauth.OAuthError);
  const { rows: old } = await pool.query('SELECT 1 FROM sessions WHERE id_hash=$1', [sha256(t.access_token)]);
  assert.equal(old.length, 0);

  const mine = await oauth.grants(user.id);
  assert.ok(mine.some((g) => g.kind === 'mcp'));
  const gone = await oauth.revokeGrant(user.id, mine[0].id);
  assert.equal(gone.length, 1);
});

test('OAuth: redirects only to Claude, localhost, or hosts an admin added', async () => {
  for (const u of ['https://evil.example/cb', 'https://claude.ai.evil.example/cb', 'https://evilclaude.ai/cb', 'http://claude.ai/cb', 'https://u:p@claude.ai/cb']) {
    await assert.rejects(oauth.register({ redirect_uris: [u] }), oauth.OAuthError, u);
  }
  await oauth.register({ redirect_uris: ['https://claude.com/api/mcp/auth_callback', 'http://localhost:6274/oauth/callback', 'http://127.0.0.1:33418/callback'] });
  process.env.OAUTH_REDIRECT_HOSTS = 'chatgpt.com';
  try {
    await oauth.register({ redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'] });
  } finally {
    delete process.env.OAUTH_REDIRECT_HOSTS;
  }
  // a client registered before the list (any https host) can no longer complete an authorize
  const clientId = `mcp_${random(18)}`;
  await pool.query('INSERT INTO oauth_clients(client_id, name, redirect_uris) VALUES($1,$2,$3)', [clientId, 'Claude', JSON.stringify(['https://evil.example/cb'])]);
  await assert.rejects(oauth.checkAuthorize({ client_id: clientId, redirect_uri: 'https://evil.example/cb', response_type: 'code', code_challenge: challenge(random(48)), code_challenge_method: 'S256' }), oauth.OAuthError);
});

test('API token page shows the token once and stores only its hash', async () => {
  const out = await oauth.finish({ kind: 'api' }, user, null);
  const token = /value="(foi_[^"]+)"/.exec(out.html)[1];
  assert.equal(out.idHash, sha256(token));
  const { rows } = await pool.query("SELECT kind FROM sessions WHERE id_hash=$1", [sha256(token)]);
  assert.equal(rows[0].kind, 'api');
});

test('MCP: initialize, tools/list, notifications, unknown tools, and the confirm gate on sending', async () => {
  const calls = [];
  const ctx = { s: { sf_user_id: user.id, username: user.username }, sf: { session: { sf_user_id: user.id }, apex: async (b) => { calls.push(b); return { ok: true }; } }, origin: 'https://app.test' };
  const init = await mcp.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, ctx);
  assert.equal(init.result.protocolVersion, '2025-03-26');
  assert.equal(await mcp.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }, ctx), null);
  const list = await mcp.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, ctx);
  assert.ok(list.result.tools.find((t) => t.name === 'send_email'));
  assert.ok(list.result.tools.every((t) => t.inputSchema.type === 'object'));
  const unknown = await mcp.handle({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'nope' } }, ctx);
  assert.equal(unknown.error.code, -32602);
  const send = await mcp.handle({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'send_email',
    arguments: { case_id: '500000000000001AAA', to: ['a@b.gov.il'], subject: 's', html: 'h', confirmed: false } } }, ctx);
  assert.equal(send.result.isError, true);
  assert.equal(calls.length, 0);
  const sent = await mcp.handle({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'send_email',
    arguments: { case_id: '500000000000001AAA', to: ['a@b.gov.il'], subject: 's', html: 'h', confirmed: true } } }, ctx);
  assert.equal(sent.result.isError, undefined);
  // confirmed: true only records the request: nothing is sent until the user approves it in the app
  assert.equal(calls.length, 0);
  const pending = sent.result.structuredContent;
  assert.equal(pending.status, 'awaiting_approval');
  assert.equal(pending.approve_url, `https://app.test/#/approve/${pending.approval_id}`);
  const other = { sf_user_id: '005000000000002AAA', username: 'other@example.org' };
  await assert.rejects(approvals.decide(other, ctx.sf, pending.approval_id, true), approvals.ApprovalError);
  const shown = await approvals.get(user.id, pending.approval_id);
  assert.equal(shown.status, 'pending');
  assert.ok(shown.summary.fields.some(([k, v]) => k === 'אל' && v === 'a@b.gov.il'));
  const done = await approvals.decide(ctx.s, ctx.sf, pending.approval_id, true);
  assert.equal(done.status, 'done');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].action, 'send');
  assert.deepEqual(calls[0].to, ['a@b.gov.il']);
  // runs once: a second click (or another device) is refused
  await assert.rejects(approvals.decide(ctx.s, ctx.sf, pending.approval_id, true), approvals.ApprovalError);
  assert.equal(calls.length, 1);
  const status = await mcp.handle({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'approval_status', arguments: { approval_id: pending.approval_id } } }, ctx);
  assert.equal(status.result.structuredContent.status, 'done');
  // rejected and expired requests never run
  const again = await mcp.handle({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'send_email',
    arguments: { case_id: '500000000000001AAA', to: ['a@b.gov.il'], subject: 's', html: 'h', confirmed: true } } }, ctx);
  assert.equal((await approvals.decide(ctx.s, ctx.sf, again.result.structuredContent.approval_id, false)).status, 'rejected');
  const late = await mcp.handle({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'send_email',
    arguments: { case_id: '500000000000001AAA', to: ['a@b.gov.il'], subject: 's', html: 'h', confirmed: true } } }, ctx);
  const lateId = late.result.structuredContent.approval_id;
  await pool.query("UPDATE mcp_approvals SET created_at = now() - interval '31 minutes' WHERE id=$1", [lateId]);
  assert.equal((await approvals.get(user.id, lateId)).status, 'expired');
  await assert.rejects(approvals.decide(ctx.s, ctx.sf, lateId, true), approvals.ApprovalError);
  assert.equal(calls.length, 1);
});

test('MCP: a general outreach needs confirmed: true and reaches HtlOutreach as its request', async () => {
  const calls = [];
  const ctx = { s: { sf_user_id: user.id, username: user.username }, sf: { session: { sf_user_id: user.id }, apex: async (b) => { calls.push(b); return { bulkId: 'a0X000000000001AAA' }; } }, origin: 'https://app.test' };
  const args = { account_ids: ['001000000000001AAA', '001000000000002AAA'], subject: 'בקשה לפגישה', body: 'שלום {רשות}', recipient_role: 'פניות ציבור' };
  const blocked = await mcp.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'outreach_send', arguments: { ...args, confirmed: false } } }, ctx);
  assert.equal(blocked.result.isError, true);
  assert.equal(calls.length, 0);
  const preview = await mcp.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'outreach_preview', arguments: args } }, ctx);
  assert.equal(preview.result.isError, undefined);
  assert.equal(calls[0].action, 'outreachPreview');
  const sent = await mcp.handle({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'outreach_send', arguments: { ...args, test_address: 'me@example.org', confirmed: true } } }, ctx);
  assert.equal(sent.result.isError, undefined);
  assert.equal(calls.length, 1);
  await approvals.decide(ctx.s, ctx.sf, sent.result.structuredContent.approval_id, true);
  assert.equal(calls[1].action, 'outreachSend');
  assert.deepEqual(calls[1].req, { accountIds: args.account_ids, subject: 'בקשה לפגישה', body: 'שלום {רשות}', recipientRole: 'פניות ציבור',
    bcc: false, contentDocumentIds: [], testAddress: 'me@example.org' });
});
