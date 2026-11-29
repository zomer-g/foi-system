// Direct upload of a Case's files to מידע לעם (odata.org.il, CKAN 2.8) — the "מידע לעם API" button in Salesforce.
// No shared secret between Salesforce and this service: Apex writes a one-time job (random nonce, the files, the title)
// to Case.HTL_Odata_Job__c, then calls POST /odata/upload with only {caseId, nonce}. Everything else is read back from
// Salesforce with the read-write integration user, so a caller can only trigger a job a Salesforce user just wrote.
// The organization comes from the job's user record (User.HTL_Odata_Org__c), which only an admin can edit.

import { randomUUID, timingSafeEqual } from 'node:crypto';
import { pool } from './db.js';
import { SalesforceClient } from './sf.js';

const VERSION = process.env.SF_API_VERSION || '62.0';
const ODATA_URL = (process.env.ODATA_URL || 'https://www.odata.org.il').replace(/\/$/, '');
const JOB_TTL_MS = 10 * 60 * 1000;
// The site blocks some default client user agents
const UA = 'foi-commissioners-sync (HTL Salesforce bridge)';
const ID_RE = /^[a-zA-Z0-9]{15,18}$/;

export async function migrateOdata() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS odata_uploads (
      nonce text PRIMARY KEY,
      case_id text NOT NULL,
      user_id text,
      org text,
      dataset_id text,
      status text NOT NULL DEFAULT 'running', -- running | ok | error
      result jsonb,
      error text,
      created_at timestamptz NOT NULL DEFAULT now()
    );
  `);
}

class UploadError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function ckan(action, { json, form } = {}) {
  const key = process.env.ODATA_API_KEY;
  if (!key) throw new UploadError(500, 'ODATA_API_KEY is not set');
  const res = await fetch(`${ODATA_URL}/api/3/action/${action}`, {
    signal: AbortSignal.timeout(180_000),
    method: 'POST',
    headers: { Authorization: key, 'User-Agent': UA, ...(json ? { 'Content-Type': 'application/json' } : {}) },
    body: json ? JSON.stringify(json) : form,
  });
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = null; }
  if (!res.ok || !body?.success) {
    const err = body?.error ? JSON.stringify(body.error) : text.slice(0, 300);
    throw new UploadError(502, `מידע לעם ${action} → ${res.status}: ${err}`);
  }
  return body.result;
}

const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

// Reads and checks the job Salesforce wrote. Throws UploadError for anything that doesn't line up.
async function loadJob(sf, caseId, nonce) {
  const [c] = await sf.query(`SELECT Id, HTL_Odata_Job__c, LastModifiedById, LastModifiedDate FROM Case WHERE Id = '${caseId}'`);
  if (!c || !c.HTL_Odata_Job__c) throw new UploadError(404, 'אין בתיק בקשת העלאה פתוחה');
  let job;
  try { job = JSON.parse(c.HTL_Odata_Job__c); } catch { throw new UploadError(400, 'בקשת ההעלאה בתיק פגומה'); }
  if (!same(job.nonce, nonce)) throw new UploadError(403, 'קוד ההעלאה לא תואם');
  if (job.caseId?.slice(0, 15) !== caseId.slice(0, 15)) throw new UploadError(403, 'בקשת ההעלאה שייכת לתיק אחר');
  if (Date.now() - Date.parse(job.ts) > JOB_TTL_MS) throw new UploadError(410, 'בקשת ההעלאה פגה. נסו שוב');
  if (c.LastModifiedById?.slice(0, 15) !== String(job.userId).slice(0, 15)) throw new UploadError(403, 'בקשת ההעלאה לא נכתבה על ידי המשתמש שבה');
  if (!Array.isArray(job.versionIds) || !job.versionIds.length || !job.versionIds.every((v) => ID_RE.test(v))) {
    throw new UploadError(400, 'אין קבצים להעלאה');
  }
  if (!String(job.subject || '').trim()) throw new UploadError(400, 'חסרה כותרת');
  const [u] = await sf.query(`SELECT Id, HTL_Odata_Org__c FROM User WHERE Id = '${String(job.userId).replace(/[^a-zA-Z0-9]/g, '')}'`);
  const org = (u?.HTL_Odata_Org__c || '').trim();
  if (!org) throw new UploadError(400, 'למשתמש לא מוגדר ODATA-ORG');
  return { ...job, org };
}

async function download(sf, versionId) {
  const [v] = await sf.query(`SELECT Id, Title, FileExtension, PathOnClient, ContentSize FROM ContentVersion WHERE Id = '${versionId}'`);
  if (!v) throw new UploadError(404, `הקובץ ${versionId} לא נמצא`);
  if (!sf.token) await sf.login();
  const res = await fetch(`${sf.instance}/services/data/v${VERSION}/sobjects/ContentVersion/${versionId}/VersionData`, {
    signal: AbortSignal.timeout(180_000),
    headers: { Authorization: `Bearer ${sf.token}` },
  });
  if (!res.ok) throw new UploadError(502, `הורדת ${v.Title} מסיילספורס נכשלה (${res.status})`);
  const ext = v.FileExtension ? `.${v.FileExtension}` : '';
  const name = v.Title.toLowerCase().endsWith(ext.toLowerCase()) ? v.Title : v.Title + ext;
  return { name, data: Buffer.from(await res.arrayBuffer()) };
}

export async function handleUpload({ caseId, nonce }) {
  if (!ID_RE.test(caseId || '') || !/^[a-f0-9]{32}$/.test(nonce || '')) throw new UploadError(400, 'bad request');
  const sf = new SalesforceClient();
  try {
    const job = await loadJob(sf, caseId, nonce);
    const claimed = await pool.query(
      'INSERT INTO odata_uploads(nonce, case_id, user_id, org) VALUES($1,$2,$3,$4) ON CONFLICT (nonce) DO NOTHING RETURNING nonce',
      [nonce, caseId, job.userId, job.org],
    );
    if (!claimed.rowCount) throw new UploadError(409, 'בקשת ההעלאה הזו כבר בוצעה');
    let dataset = null;
    try {
      // A request that was uploaded before gets its new files added to the same dataset
      if (job.datasetId) {
        dataset = await ckan('package_show', { json: { id: job.datasetId } }).catch(() => null);
        if (dataset && dataset.organization?.name !== job.org) dataset = null;
      }
      // Private unless the user chose public (and confirmed a warning) in Salesforce
      const isPrivate = job.isPublic !== true;
      const created = !dataset;
      // Description typed in Salesforce; empty leaves an existing dataset's description as it is
      const notes = typeof job.notes === 'string' && job.notes.trim() ? job.notes.trim() : null;
      if (created) {
        dataset = await ckan('package_create', {
          json: { name: randomUUID(), title: job.subject.trim(), owner_org: job.org, private: isPrivate, ...(notes ? { notes } : {}) },
        });
      } else if (dataset.private !== isPrivate || (notes && dataset.notes !== notes)) {
        dataset = await ckan('package_patch', { json: { id: dataset.id, private: isPrivate, ...(notes ? { notes } : {}) } });
      }
      const resources = [];
      for (const id of job.versionIds) {
        const file = await download(sf, id);
        const form = new FormData();
        form.append('package_id', dataset.id);
        form.append('name', file.name);
        form.append('upload', new Blob([file.data]), file.name);
        const r = await ckan('resource_create', { form });
        resources.push({ id: r.id, name: r.name, size: file.data.length });
      }
      const result = {
        ok: true,
        created,
        datasetId: dataset.id,
        datasetUrl: `${ODATA_URL}/dataset/${dataset.name}`,
        title: dataset.title,
        org: job.org,
        private: dataset.private,
        resources,
      };
      await pool.query("UPDATE odata_uploads SET status='ok', dataset_id=$2, result=$3 WHERE nonce=$1", [nonce, dataset.id, result]);
      return result;
    } catch (e) {
      // A dataset that was already created is reported back, so a retry adds to it instead of opening another
      if (dataset) e.datasetId = dataset.id;
      await pool.query("UPDATE odata_uploads SET status='error', dataset_id=$3, error=$2 WHERE nonce=$1",
        [nonce, String(e.message).slice(0, 2000), dataset?.id || null]);
      throw e;
    }
  } finally {
    await sf.revoke();
  }
}

export function uploadErrorStatus(e) {
  return e instanceof UploadError ? e.status : 500;
}
