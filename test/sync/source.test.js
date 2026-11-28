// The manual commissioners load: xlsx/csv readers, header mapping and the record shape the plan consumes.
// All rows are synthetic (fake authorities, example.org addresses).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync, crc32 } from 'node:zlib';

process.env.SESSION_KEY ||= 'test-session-key-0123456789abcdef0123456789';
const { readXlsx, readCsv, unzip } = await import('../../src/sync/xlsx.js');
const { parseListFile, rowsToRecords, checkGovilUrl } = await import('../../src/sync/source.js');
const { buildPlan } = await import('../../src/sync/plan.js');

// ---------- a tiny xlsx writer for the fixture ----------

function zip(files) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text, 'utf8');
    const data = deflateRawSync(raw);
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nameBuf.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    locals.push(lh, nameBuf, data);
    central.push(ch, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const xmlEsc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// rows: array of arrays; strings go to the shared-string table, except cells wrapped as { inline: '...' } or numbers.
function xlsx(rows, modified = '2026-11-04T08:39:36Z') {
  const sst = [];
  const sheetRows = rows.map((row, r) => {
    if (!row) return '';
    const cells = row.map((v, c) => {
      const ref = String.fromCharCode(65 + c) + (r + 1);
      if (v == null || v === '') return '';
      if (typeof v === 'number') return `<c r="${ref}"><v>${v}</v></c>`;
      if (typeof v === 'object') return `<c r="${ref}" t="inlineStr"><is><t>${xmlEsc(v.inline)}</t></is></c>`;
      sst.push(v);
      return `<c r="${ref}" s="1" t="s"><v>${sst.length - 1}</v></c>`;
    }).join('');
    return `<row r="${r + 1}">${cells}</row>`;
  }).join('');
  return zip({
    '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    'xl/workbook.xml': '<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="גיליון1" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<?xml version="1.0"?><Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': `<?xml version="1.0"?><worksheet><sheetData>${sheetRows}</sheetData></worksheet>`,
    'xl/sharedStrings.xml': `<?xml version="1.0"?><sst count="${sst.length}">${sst.map((s) => `<si><t xml:space="preserve">${xmlEsc(s)}</t></si>`).join('')}</sst>`,
    'docProps/core.xml': `<?xml version="1.0"?><cp:coreProperties><dcterms:modified xsi:type="dcterms:W3CDTF">${modified}</dcterms:modified></cp:coreProperties>`,
  });
}

// Same headers as the gov.il file, including its trailing spaces.
const HEAD = ['שם הרשות', 'סיווג רשות ', 'שם הממונה', 'דואר אלקטרוני ', 'פקס', 'כתובת למשלוח דואר ', 'טלפון',
  'קישור לאתר האינטרנט של הרשות', 'פרטי חשבון בנק לצורך העברה בנקאית', 'תיאור הרשות '];
const ROWS = [
  HEAD,
  ['עיריית דוגמה', 'רשות מקומית', 'ישראל ישראלי', 'foi@example.org', '03-0000000', 'רחוב הדוגמה 1\nדוגמה 1000000', '03-0000001',
    'https://example.org', 'בנק 99 סניף 999 חשבון 12345', 'עירייה לדוגמה'],
  ['משרד הבדיקות', 'משרד ממשלתי', 'פלונית אלמונית', 'FOI@Example.GOV.IL', '', 'ת"ד 1 ירושלים', { inline: '02-0000002' }, '', '', ''],
  [], // a blank row inside the table
  ['כפר בדיה', 'ועדים מקומיים', 'שם לדוגמה', 'vaad@example.org', '', '', 4000000, '', '', ''],
];

test('readXlsx: shared, inline and number cells, header with trailing spaces, modified stamp', () => {
  const { rows, modified, sheet } = readXlsx(xlsx(ROWS));
  assert.equal(sheet, 'גיליון1');
  assert.equal(modified, '2026-11-04T08:39:36Z');
  assert.equal(rows[0][1], 'סיווג רשות ');
  assert.equal(rows[1][5], 'רחוב הדוגמה 1\nדוגמה 1000000');
  assert.equal(rows[2][6], '02-0000002');
  assert.equal(rows[2][4], '');
  assert.deepEqual(rows[3], []);
  assert.equal(rows[4][6], '4000000');
});

test('parseListFile (xlsx): records in the shape buildPlan reads', () => {
  const r = parseListFile(xlsx(ROWS), 'freedom_of_information_r11.xlsx', { minRows: 1 });
  assert.equal(r.format, 'xlsx');
  assert.equal(r.lastModified, '2026-11-04T08:39:36Z');
  assert.equal(r.records.length, 3); // the blank row is dropped
  assert.deepEqual(r.records[0], {
    name: 'עיריית דוגמה', type: 'רשות מקומית', commissioner: 'ישראל ישראלי', email: 'foi@example.org', fax: '03-0000000',
    address: 'רחוב הדוגמה 1\nדוגמה 1000000', phone: '03-0000001', bank: 'בנק 99 סניף 999 חשבון 12345',
    website: 'https://example.org', description: 'עירייה לדוגמה',
  });
  assert.equal(r.records[1].phone, '02-0000002');
  assert.equal(r.records[2].type, 'ועדים מקומיים');
});

test('parseListFile (csv): the old data.gov.il headers still map, BOM and quoted newlines', () => {
  const csv = '\uFEFF_id,שם הרשות,MMDOfficesTypes,שם הממונה,מייל,פקס,כתובת למשלוח דואר,טלפון,פרטי חשבון בנק\r\n'
    + '1,עיריית דוגמה,רשות מקומית,ישראל ישראלי,foi@example.org,,"רחוב ""הדוגמה"" 1\nדוגמה",03-0000001,\r\n'
    + '2,משרד הבדיקות,משרד ממשלתי,פלונית אלמונית,foi@example.gov.il,,,,\r\n';
  const r = parseListFile(Buffer.from(csv), 'list.csv', { minRows: 1 });
  assert.equal(r.format, 'csv');
  assert.equal(r.records.length, 2);
  assert.equal(r.records[0].address, 'רחוב "הדוגמה" 1\nדוגמה');
  assert.equal(r.records[1].type, 'משרד ממשלתי');
  assert.equal(r.records[1].website, '');
  assert.deepEqual(readCsv('a,b\n1,"x,y"'), [['a', 'b'], ['1', 'x,y']]);
});

test('parseListFile refuses missing columns, short lists and old xls', () => {
  assert.throws(() => rowsToRecords([['שם הרשות', 'טלפון'], ['א', '1']], { minRows: 1 }), /חסרות עמודות/);
  assert.throws(() => rowsToRecords([['משהו אחר']], { minRows: 1 }), /שורת כותרות/);
  assert.throws(() => parseListFile(xlsx(ROWS), 'x.xlsx'), /מינימום 500/);
  assert.throws(() => parseListFile(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), 'x.xls'), /xls ישן/);
  assert.throws(() => parseListFile(Buffer.from('%PDF-1.7'), 'x.pdf'), /לא נתמך/);
  assert.throws(() => unzip(Buffer.from('not a zip at all, just text padding....')), /not a zip/);
});

test('checkGovilUrl: only gov.il file links', () => {
  assert.equal(checkGovilUrl('https://www.gov.il/BlobFolder/generalpage/list_of_authorities/he/freedom_of_information_r11.xlsx').hostname, 'www.gov.il');
  for (const bad of ['http://www.gov.il/BlobFolder/a.xlsx', 'https://evil.example/BlobFolder/a.xlsx', 'https://www.gov.il/he/pages/list_of_authorities',
    'https://www.gov.il/BlobFolder/a.exe', 'https://www.gov.il:8443/BlobFolder/a.xlsx', 'https://user@www.gov.il/BlobFolder/a.xlsx', 'nonsense']) {
    assert.throws(() => checkGovilUrl(bad), /קישור|מותר רק/, bad);
  }
});

test('the parsed records run through buildPlan: match, create and fill blanks', () => {
  const { records } = parseListFile(xlsx(ROWS), 'x.xlsx', { minRows: 1 });
  const accounts = [{ Id: '001A', Name: 'עירית דוגמה', Type: 'רשות מקומית', Phone: null, Fax: null, BillingStreet: null, FOI_Bank_Details__c: null, Contacts: null }];
  const plan = buildPlan({ list: records, accounts, matchDecisions: new Map(), conflictDecisions: new Map() });
  assert.equal(plan.stats.list_rows, 3);
  assert.ok(plan.creates.some((c) => c.source_name === 'משרד הבדיקות'));
  const up = plan.accountUpdates.find((u) => u.account_id === '001A');
  assert.equal(up.set.Phone, '03-0000001');
  assert.equal(up.set.FOI_Bank_Details__c, 'בנק 99 סניף 999 חשבון 12345');
  assert.ok(plan.contactCreates.some((c) => c.account_id === '001A' && c.fields.Email === 'foi@example.org'));
});

test('uploads are stored; a live run needs a finished dry run of the same file', async () => {
  const db = await import('../../src/sync/db.js');
  const { liveAllowed } = await import('../../src/sync/run.js');
  await db.migrate();
  const { records } = parseListFile(xlsx(ROWS), 'x.xlsx', { minRows: 1 });
  const id = await db.saveUpload({ filename: 'x.xlsx', sha256: 'abc', format: 'xlsx', fileModified: '2026-11-04T08:39:36Z', records, by: 'admin@example.org' });
  const u = await db.getUpload(id);
  assert.equal(u.row_count, 3);
  assert.equal(u.records[0].name, 'עיריית דוגמה');
  assert.equal(await liveAllowed(id), false);
  await db.pool.query("INSERT INTO runs(mode, trigger, status, upload_id) VALUES('dry','manual','error',$1)", [id]);
  assert.equal(await liveAllowed(id), false);
  await db.pool.query("INSERT INTO runs(mode, trigger, status, upload_id) VALUES('dry','manual','ok',$1)", [id]);
  assert.equal(await liveAllowed(id), true);
});

test('parseMultipart: the file field of an HTML form', async () => {
  const { parseMultipart } = await import('../../src/sync/index.js');
  const file = xlsx(ROWS);
  const body = Buffer.concat([
    Buffer.from('------b0\r\nContent-Disposition: form-data; name="file"; filename="C:\\fakepath\\רשימה.xlsx"\r\nContent-Type: application/octet-stream\r\n\r\n'),
    file, Buffer.from('\r\n------b0--\r\n'),
  ]);
  const parts = parseMultipart(body, 'multipart/form-data; boundary=----b0');
  assert.equal(parts.length, 1);
  assert.equal(parts[0].name, 'file');
  assert.equal(parts[0].filename, 'רשימה.xlsx');
  assert.ok(parts[0].data.equals(file));
});
