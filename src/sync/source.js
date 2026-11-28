// The official list: data.gov.il dataset 813 ("רשימת הממונים ברשויות הציבוריות מכח חוק חופש המידע"),
// published by the Ministry of Justice through CKAN. We read the datastore API, not the XLSX.

const CKAN = process.env.CKAN_BASE_URL || 'https://data.gov.il/api/3/action';
export const RESOURCE_ID = process.env.FOI_RESOURCE_ID || '0340becb-132a-4e2d-864b-562b8c17da42';
export const DATASET_URL = 'https://data.gov.il/he/datasets/ministry_of_justice/813/' + RESOURCE_ID;

async function ckan(action, params) {
  const url = `${CKAN}/${action}?${new URLSearchParams(params)}`;
  const res = await fetch(url, { headers: { 'User-Agent': 'htl-foi-commissioners-sync/1.0' } });
  if (!res.ok) throw new Error(`CKAN ${action} HTTP ${res.status}`);
  const body = await res.json();
  if (!body.success) throw new Error(`CKAN ${action} failed: ${JSON.stringify(body.error)}`);
  return body.result;
}

const COLS = {
  name: 'שם הרשות',
  type: 'MMDOfficesTypes',
  commissioner: 'שם הממונה',
  email: 'מייל',
  fax: 'פקס',
  address: 'כתובת למשלוח דואר',
  phone: 'טלפון',
  bank: 'פרטי חשבון בנק',
};

export async function fetchList() {
  const meta = await ckan('resource_show', { id: RESOURCE_ID });
  const rows = [];
  let offset = 0;
  for (;;) {
    const page = await ckan('datastore_search', { resource_id: RESOURCE_ID, limit: '1000', offset: String(offset) });
    rows.push(...page.records);
    offset += page.records.length;
    if (!page.records.length || offset >= page.total) break;
  }
  const missing = Object.values(COLS).filter((c) => rows.length && !(c in rows[0]));
  if (missing.length) throw new Error(`Source columns changed, missing: ${missing.join(', ')}`);
  if (rows.length < 500) throw new Error(`Source returned only ${rows.length} rows — refusing to reconcile`);
  return {
    lastModified: meta.last_modified || meta.metadata_modified || null,
    records: rows.map((r) => {
      const o = {};
      for (const [k, col] of Object.entries(COLS)) o[k] = (r[col] ?? '').toString().trim();
      return o;
    }),
  };
}
