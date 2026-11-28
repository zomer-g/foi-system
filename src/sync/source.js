// The official list of public authorities and their FOI commissioners, as published by the government FOI unit
// (היחידה הממשלתית לחופש המידע) on https://www.gov.il/he/pages/list_of_authorities: one Excel file, replaced every month
// under a new name (…/BlobFolder/generalpage/list_of_authorities/he/freedom_of_information_rNN.xlsx).
// The gov.il page itself refuses automated clients, so the admin uploads the file (or pastes its link) by hand.
// data.gov.il dataset 813 used to carry the same list but stopped being updated (last change 1.1.2023).

import { readXlsx, readCsv } from './xlsx.js';

export const GOVIL_PAGE = 'https://www.gov.il/he/pages/list_of_authorities';
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MIN_ROWS = Number(process.env.SYNC_MIN_ROWS || 500);

// Record key → accepted column headers (after normHeader). The first is the gov.il file's; the others are the old
// data.gov.il names, so a CSV export from there still loads.
const COLUMNS = {
  name: ['שם הרשות'],
  type: ['סיווג רשות', 'MMDOfficesTypes', 'סוג רשות'],
  commissioner: ['שם הממונה'],
  email: ['דואר אלקטרוני', 'מייל', 'דואל'],
  fax: ['פקס'],
  address: ['כתובת למשלוח דואר'],
  phone: ['טלפון'],
  bank: ['פרטי חשבון בנק לצורך העברה בנקאית', 'פרטי חשבון בנק'],
  // Read and kept on the record (shown in review), not written to Salesforce.
  website: ['קישור לאתר האינטרנט של הרשות'],
  description: ['תיאור הרשות'],
};
const REQUIRED = ['name', 'type', 'commissioner', 'email', 'fax', 'address', 'phone', 'bank'];

export const normHeader = (s) => String(s ?? '').replace(/["'״׳]/g, '').replace(/\s+/g, ' ').trim();

function headerMap(row) {
  const map = {};
  row.forEach((h, i) => {
    const n = normHeader(h);
    for (const [key, names] of Object.entries(COLUMNS)) if (!(key in map) && names.includes(n)) map[key] = i;
  });
  return map;
}

// Turn a table (array of rows) into engine records: { name, type, commissioner, email, fax, address, phone, bank, ... }.
export function rowsToRecords(rows, { minRows = MIN_ROWS } = {}) {
  // The header is the first row (within the first 10) that has the authority-name column.
  let hi = -1;
  let map = {};
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    map = headerMap(rows[i] || []);
    if ('name' in map) { hi = i; break; }
  }
  if (hi < 0) throw new Error('לא נמצאה שורת כותרות עם העמודה "שם הרשות"');
  const missing = REQUIRED.filter((k) => !(k in map)).map((k) => COLUMNS[k][0]);
  if (missing.length) throw new Error(`חסרות עמודות בקובץ: ${missing.join(', ')}`);

  const records = [];
  for (const row of rows.slice(hi + 1)) {
    const o = {};
    for (const key of Object.keys(COLUMNS)) o[key] = key in map ? String(row?.[map[key]] ?? '').replace(/ /g, ' ').trim() : '';
    if (!o.name) continue; // blank or trailing rows
    records.push(o);
  }
  if (records.length < minRows) throw new Error(`בקובץ רק ${records.length} רשויות (מינימום ${minRows}) — לא מיישבים מול רשימה חלקית`);
  return records;
}

// Parse an uploaded file. → { format, lastModified, records }
export function parseListFile(buf, filename = '', opts = {}) {
  if (!buf?.length) throw new Error('הקובץ ריק');
  if (buf.length > MAX_FILE_BYTES) throw new Error('הקובץ גדול מ-10MB');
  if (buf[0] === 0x50 && buf[1] === 0x4b) { // "PK": a zip, i.e. xlsx
    const { rows, modified } = readXlsx(buf);
    return { format: 'xlsx', lastModified: modified, records: rowsToRecords(rows, opts) };
  }
  if (buf[0] === 0xd0 && buf[1] === 0xcf) throw new Error('קובץ xls ישן אינו נתמך: שמרו אותו כ-xlsx או csv');
  if (/\.csv$/i.test(filename) || !/\.\w+$/.test(filename)) {
    return { format: 'csv', lastModified: null, records: rowsToRecords(readCsv(buf), opts) };
  }
  throw new Error('סוג קובץ לא נתמך: יש להעלות xlsx או csv');
}

// A file link copied from the gov.il page. Only gov.il's file store is allowed (no arbitrary server-side fetch).
export function checkGovilUrl(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch { throw new Error('קישור לא תקין'); }
  if (u.protocol !== 'https:' || u.hostname !== 'www.gov.il' || u.port || u.username || !u.pathname.startsWith('/BlobFolder/')
    || !/\.(xlsx|csv)$/i.test(u.pathname)) {
    throw new Error('מותר רק קישור לקובץ xlsx או csv בכתובת https://www.gov.il/BlobFolder/…');
  }
  return u;
}

export async function fetchGovilFile(raw) {
  const u = checkGovilUrl(raw);
  const res = await fetch(u, { redirect: 'error', signal: AbortSignal.timeout(60_000), headers: { 'User-Agent': 'htl-foi-commissioners-sync/1.0' } });
  if (!res.ok) throw new Error(`gov.il החזיר HTTP ${res.status} — הורידו את הקובץ מהדף והעלו אותו ידנית`);
  if (Number(res.headers.get('content-length') || 0) > MAX_FILE_BYTES) throw new Error('הקובץ גדול מ-10MB');
  const chunks = [];
  let size = 0;
  for await (const c of res.body) {
    size += c.length;
    if (size > MAX_FILE_BYTES) throw new Error('הקובץ גדול מ-10MB');
    chunks.push(c);
  }
  return { buf: Buffer.concat(chunks), filename: decodeURIComponent(u.pathname.split('/').pop()), url: u.href };
}
