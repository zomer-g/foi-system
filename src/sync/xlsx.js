// Minimal readers for the commissioners file: .xlsx (first worksheet) and .csv. No dependency: an .xlsx is a zip of XML
// parts, and we need only the cell text of one sheet. Not a general spreadsheet library: no formulas, dates or styles.

import { inflateRawSync } from 'node:zlib';

// ---------- zip ----------

// Returns a Map of entry name → () => Buffer (entries are inflated on demand).
export function unzip(buf) {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a zip file');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad zip central directory');
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    out.set(name, () => {
      if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error(`bad zip entry ${name}`);
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + size);
      if (method === 0) return data;
      if (method === 8) return inflateRawSync(data);
      throw new Error(`unsupported zip method ${method} in ${name}`);
    });
  }
  return out;
}

// ---------- xml helpers ----------

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export function decodeXml(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
    return ENT[e] ?? m;
  });
}

const attr = (tag, name) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];

// Text of a shared/inline string item: all <t> runs, without phonetic hints (<rPh>).
function runText(xml) {
  const clean = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  let s = '';
  for (const m of clean.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) s += m[1];
  return decodeXml(s);
}

function colIndex(ref) {
  const letters = ref.match(/^[A-Z]+/)?.[0] || '';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

// ---------- xlsx ----------

// → { rows: string[][], modified: ISO string | null, sheet: name }
export function readXlsx(buf) {
  const zip = unzip(buf);
  const part = (name) => { const f = zip.get(name); return f ? f().toString('utf8') : null; };
  const wb = part('xl/workbook.xml');
  if (!wb) throw new Error('not an xlsx file (no xl/workbook.xml)');
  const sheetTag = wb.match(/<sheet\b[^>]*>/)?.[0];
  if (!sheetTag) throw new Error('xlsx has no worksheet');
  const rid = attr(sheetTag, 'r:id');
  const rels = part('xl/_rels/workbook.xml.rels') || '';
  let target = null;
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) if (attr(m[0], 'Id') === rid) target = attr(m[0], 'Target');
  const sheetPath = !target ? 'xl/worksheets/sheet1.xml' : target.startsWith('/') ? target.slice(1) : `xl/${target}`;
  const sheet = part(sheetPath);
  if (!sheet) throw new Error(`xlsx worksheet missing: ${sheetPath}`);

  const shared = [];
  const sst = part('xl/sharedStrings.xml');
  if (sst) for (const m of sst.matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)) shared.push(m[1] ? runText(m[1]) : '');

  const rows = [];
  for (const rm of sheet.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const rn = Number(attr(rm[1], 'r')) || rows.length + 1;
    const row = [];
    for (const cm of (rm[2] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const a = cm[1];
      const body = cm[2] || '';
      const ref = attr(a, 'r');
      const idx = ref ? colIndex(ref) : row.length;
      const t = attr(a, 't');
      const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      let val = '';
      if (t === 's') val = v == null ? '' : shared[Number(v)] ?? '';
      else if (t === 'inlineStr') val = runText(body.match(/<is>([\s\S]*?)<\/is>/)?.[1] || '');
      else if (v != null) {
        val = decodeXml(v);
        // A number typed into a cell (phone, fax): drop Excel's float noise, keep the digits.
        if ((t == null || t === 'n') && /^-?\d+(\.\d+)?(E[+-]?\d+)?$/i.test(val)) {
          const num = Number(val);
          if (Number.isFinite(num)) val = Number.isInteger(num) ? BigInt(num).toString() : String(num);
        }
      }
      while (row.length < idx) row.push('');
      row[idx] = val;
    }
    while (rows.length < rn - 1) rows.push([]);
    rows[rn - 1] = row;
  }

  const core = part('docProps/core.xml') || '';
  const modified = core.match(/<dcterms:modified[^>]*>([^<]+)</)?.[1] || null;
  return { rows, modified, sheet: decodeXml(attr(sheetTag, 'name') || '') };
}

// ---------- csv ----------

// RFC 4180: quoted fields, doubled quotes, newlines inside quotes. Strips a UTF-8 BOM.
export function readCsv(text) {
  if (Buffer.isBuffer(text)) text = text.toString('utf8');
  text = text.replace(/^﻿/, '');
  const rows = [];
  let row = [];
  let field = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else q = false;
      } else field += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}
