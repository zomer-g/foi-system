// One reconciliation run: uploaded list → plan → (live only) write to Salesforce → change log.
// The list is a file an admin loaded from the gov.il page (table uploads); there is no automatic run.

import { pool, loadDecisions, getUpload } from './db.js';
import { SalesforceClient, ACCOUNT_SOQL } from './sf.js';
import { buildPlan, newContactFields, retireFields } from './plan.js';

let running = null;
export const currentRun = () => running;

// A live run writes to Salesforce, so it must follow a finished dry run of the same file.
export async function liveAllowed(uploadId) {
  const { rows: [r] } = await pool.query(`SELECT id FROM runs WHERE upload_id=$1 AND mode='dry' AND status IN ('ok','partial')
    ORDER BY id DESC LIMIT 1`, [uploadId]);
  return !!r;
}

export async function runSync({ mode = 'dry', trigger = 'manual', uploadId } = {}) {
  if (running) throw new Error(`Run #${running.id} is already in progress`);
  const upload = uploadId ? await getUpload(uploadId) : null;
  if (!upload) throw new Error('No uploaded commissioners file to run on');
  if (mode === 'live' && !(await liveAllowed(upload.id))) throw new Error(`File #${upload.id} has no finished dry run yet`);
  const label = upload.filename || upload.source_url || `upload #${upload.id}`;
  const lock = await pool.connect();
  const { rows: [l] } = await lock.query('SELECT pg_try_advisory_lock(813) AS ok');
  if (!l.ok) { lock.release(); throw new Error('Another run holds the lock'); }
  const { rows: [run] } = await pool.query('INSERT INTO runs(mode, trigger, upload_id, source_label, source_modified) VALUES($1,$2,$3,$4,$5) RETURNING id',
    [mode, trigger, upload.id, label, upload.file_modified || new Date(upload.uploaded_at).toISOString()]);
  running = { id: run.id, mode, step: 'מתחיל' };
  const sf = new SalesforceClient();
  try {
    running.step = 'קורא Accounts מסיילספורס';
    const accounts = await sf.query(ACCOUNT_SOQL);
    const decisions = await loadDecisions();
    const plan = buildPlan({ list: upload.records, accounts, ...decisions });

    running.step = 'שומר החלטות ופריטים לבדיקה';
    await saveState(run.id, plan);

    const log = [];
    if (mode === 'live') {
      running.step = 'כותב לסיילספורס';
      await apply(sf, plan, log, run.id);
    } else {
      planToLog(plan, log);
    }
    await insertChanges(run.id, log);

    const failed = log.filter((c) => c.status === 'failed').length;
    const summary = { ...plan.stats, changes: log.length, failed, api_usage: sf.apiUsage };
    const report = {
      missing: plan.missing,
      unlisted_accounts: plan.unlistedAccounts,
      duplicates: plan.duplicates,
      ignored: plan.ignored,
      shared_commissioner: plan.sharedCommissioner,
      committees_without_council: plan.noParent,
    };
    await pool.query('UPDATE runs SET finished_at=now(), status=$2, summary=$3, report=$4 WHERE id=$1',
      [run.id, failed ? 'partial' : 'ok', summary, report]);
    return { id: run.id, summary };
  } catch (err) {
    await pool.query("UPDATE runs SET finished_at=now(), status='error', error=$2 WHERE id=$1", [run.id, String(err.stack || err)]);
    throw err;
  } finally {
    await sf.revoke();
    running = null;
    await lock.query('SELECT pg_advisory_unlock(813)').catch(() => {});
    lock.release();
  }
}

async function saveState(runId, plan) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    for (const a of plan.autoLinks) {
      await c.query(`INSERT INTO match_decisions(norm, source_name, action, account_id, decided_by) VALUES($1,$2,'link',$3,'auto')
        ON CONFLICT (norm) DO NOTHING`, [a.norm, a.source_name, a.account_id]);
    }
    await c.query('DELETE FROM review_items');
    for (const r of plan.review) {
      await c.query('INSERT INTO review_items(norm, source_name, type, candidates, record, run_id) VALUES($1,$2,$3,$4,$5,$6)',
        [r.norm, r.source_name, r.type, JSON.stringify(r.candidates), JSON.stringify(r.record), runId]);
    }
    for (const k of plan.conflicts) {
      await c.query(`INSERT INTO conflicts(key, account_id, contact_id, authority, field, label, sf_value, list_value, sf_modified, open, run_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,true,$10)
        ON CONFLICT (key) DO UPDATE SET account_id=EXCLUDED.account_id, contact_id=EXCLUDED.contact_id, authority=EXCLUDED.authority,
          label=EXCLUDED.label, sf_value=EXCLUDED.sf_value, list_value=EXCLUDED.list_value, sf_modified=EXCLUDED.sf_modified,
          open=true, run_id=EXCLUDED.run_id`,
        [k.key, k.account_id, k.contact_id ?? null, k.authority, k.field, k.label, k.sf_value, k.list_value, k.sf_modified ?? null, runId]);
    }
    // Anything not re-raised this run is settled (values now agree, or a decision covers the current list value).
    await c.query('UPDATE conflicts SET open=false WHERE run_id IS DISTINCT FROM $1', [runId]);
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

function planToLog(plan, log) {
  const p = { status: 'planned' };
  for (const cr of plan.creates) {
    for (const [field, v] of Object.entries(cr.fields)) log.push({ ...p, kind: 'account_create', authority: cr.source_name, field, new_value: v });
    if (cr.commissioner) log.push({ ...p, kind: 'contact_create', authority: cr.source_name, field: 'Contact', new_value: contactSummary(newContactFields(null, cr.commissioner)) });
  }
  for (const u of plan.accountUpdates) for (const ch of u.changes) log.push({ ...p, kind: 'account_update', authority: u.authority, account_id: u.account_id, field: ch.field, old_value: ch.old, new_value: ch.new, decided: !!ch.decided });
  for (const cc of plan.contactCreates) {
    log.push({ ...p, kind: 'contact_create', authority: cc.authority, account_id: cc.account_id, field: 'Contact', new_value: contactSummary(cc.fields), decided: !!cc.retire?.length });
    for (const r of cc.retire || []) log.push({ ...p, kind: 'contact_retire', authority: cc.authority, account_id: cc.account_id, contact_id: r.id, field: 'FoiCommissioner__c', old_value: `${r.name}: ממונה`, new_value: 'אינו ממונה', decided: true });
  }
  for (const cr of plan.contactRetires) for (const r of cr.retire) log.push({ ...p, kind: 'contact_retire', authority: cr.authority, account_id: cr.account_id, contact_id: r.id, field: 'FoiCommissioner__c', old_value: `${r.name}: ממונה`, new_value: 'אינו ממונה', decided: true });
  for (const u of plan.contactUpdates) for (const ch of u.changes) log.push({ ...p, kind: 'contact_update', authority: u.authority, account_id: u.account_id, contact_id: u.contact_id, field: ch.field, old_value: ch.old, new_value: ch.new, decided: !!ch.decided });
}

const contactSummary = (f) => [f.FirstName, f.LastName].filter(Boolean).join(' ') + (f.Email ? ` <${f.Email}>` : '') + (f.Phone ? ` ${f.Phone}` : '');

function resultFields(res, entry) {
  return res.success ? { status: 'applied' } : { status: 'failed', error: (res.errors || []).map((e) => `${e.statusCode}: ${e.message}`).join('; ') };
}

async function apply(sf, plan, log, runId) {
  // 1. New authorities. Record the link right after each batch so a later failure can never cause a duplicate create.
  for (let i = 0; i < plan.creates.length; i += 200) {
    const batch = plan.creates.slice(i, i + 200);
    const results = await sf.createMany('Account', batch.map((c) => c.fields));
    const contacts = [];
    for (const [j, cr] of batch.entries()) {
      const res = results[j];
      const st = resultFields(res);
      if (res.success) {
        await pool.query(`INSERT INTO match_decisions(norm, source_name, action, account_id, decided_by) VALUES($1,$2,'link',$3,'created')
          ON CONFLICT (norm) DO UPDATE SET action='link', account_id=EXCLUDED.account_id, decided_by='created', decided_at=now()`,
        [cr.norm, cr.source_name, res.id]);
        if (cr.commissioner) contacts.push({ cr, fields: newContactFields(res.id, cr.commissioner) });
      }
      for (const [field, v] of Object.entries(cr.fields)) log.push({ kind: 'account_create', authority: cr.source_name, account_id: res.id ?? null, field, new_value: v, ...st });
    }
    const cres = contacts.length ? await sf.createMany('Contact', contacts.map((c) => c.fields)) : [];
    contacts.forEach((c, j) => log.push({ kind: 'contact_create', authority: c.cr.source_name, account_id: c.fields.AccountId, contact_id: cres[j].id ?? null, field: 'Contact', new_value: contactSummary(c.fields), ...resultFields(cres[j]) }));
  }

  // 2. Updates to existing Accounts.
  if (plan.accountUpdates.length) {
    const res = await sf.updateMany('Account', plan.accountUpdates.map((u) => ({ Id: u.account_id, ...u.set })));
    plan.accountUpdates.forEach((u, j) => {
      for (const ch of u.changes) log.push({ kind: 'account_update', authority: u.authority, account_id: u.account_id, field: ch.field, old_value: ch.old, new_value: ch.new, decided: !!ch.decided, ...resultFields(res[j]) });
    });
  }

  // 3. New commissioner Contacts on existing Accounts; on "replace", the previous ones become former commissioners
  // (retireFields: not a recipient, role ממונה לשעבר, end date, replaced by the new one). Nothing is deleted or unlinked.
  // An Account placed under its source authority keeps no commissioner of its own: its previous ones are retired directly.
  const retire = plan.contactRetires.flatMap((c) => c.retire.map((r) => ({ c, r })));
  for (const allowDuplicates of [false, true]) {
    const group = plan.contactCreates.filter((c) => !!c.allowDuplicates === allowDuplicates);
    if (!group.length) continue;
    const res = await sf.createMany('Contact', group.map((c) => c.fields), { allowDuplicates });
    // The plan already ruled out the same email on another Contact, so a duplicate alert here is a fuzzy name match
    // with a different person (e.g. same surname elsewhere): save it anyway.
    const dup = group.map((c, j) => j).filter((j) => !res[j].success && (res[j].errors || []).some((e) => e.statusCode === 'DUPLICATES_DETECTED'));
    if (dup.length) {
      const again = await sf.createMany('Contact', dup.map((j) => group[j].fields), { allowDuplicates: true });
      dup.forEach((j, k) => { res[j] = again[k]; });
    }
    group.forEach((c, j) => {
      log.push({ kind: 'contact_create', authority: c.authority, account_id: c.account_id, contact_id: res[j].id ?? null, field: 'Contact', new_value: contactSummary(c.fields), decided: !!c.retire?.length, ...resultFields(res[j]) });
      if (res[j].success) for (const r of c.retire || []) retire.push({ c, r, by: res[j].id });
    });
  }
  if (retire.length) {
    const rres = await sf.updateMany('Contact', retire.map(({ r, by }) => retireFields(r.id, by)));
    retire.forEach(({ c, r }, j) => log.push({ kind: 'contact_retire', authority: c.authority, account_id: c.account_id, contact_id: r.id, field: 'HTL_Contact_Role__c', old_value: `${r.name}: ממונה`, new_value: 'ממונה לשעבר', decided: true, ...resultFields(rres[j]) }));
  }

  // 4. Updates to existing commissioner Contacts.
  if (plan.contactUpdates.length) {
    const res = await sf.updateMany('Contact', plan.contactUpdates.map((u) => ({ Id: u.contact_id, ...u.set })));
    plan.contactUpdates.forEach((u, j) => {
      for (const ch of u.changes) log.push({ kind: 'contact_update', authority: u.authority, account_id: u.account_id, contact_id: u.contact_id, field: ch.field, old_value: ch.old, new_value: ch.new, decided: !!ch.decided, ...resultFields(res[j]) });
    });
  }
}

async function insertChanges(runId, log) {
  for (let i = 0; i < log.length; i += 500) {
    const chunk = log.slice(i, i + 500);
    const vals = [];
    const params = [];
    chunk.forEach((c, j) => {
      const b = j * 11;
      vals.push(`($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9},$${b + 10},$${b + 11})`);
      params.push(runId, c.kind, c.authority ?? null, c.account_id ?? null, c.contact_id ?? null, c.field ?? null,
        c.old_value == null ? null : String(c.old_value), c.new_value == null ? null : String(c.new_value), !!c.decided, c.status, c.error ?? null);
    });
    await pool.query(`INSERT INTO changes(run_id, kind, authority, account_id, contact_id, field, old_value, new_value, decided, status, error) VALUES ${vals.join(',')}`, params);
  }
}
