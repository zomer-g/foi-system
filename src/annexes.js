// The annexes of a final petition as one PDF, ready to file: a list of annexes with their page numbers, then each annex
// in the order the petition mentions it, behind a cover page ("נספח א'" and its title), and a page number on every page.
//
// An annex's content comes from Salesforce, read as the signed-in user, through its source (petdoc.js / template.js):
//   request         the request's own file (the PDF on our first mail), else the request's text
//   correspondence  every mail of the request family in date order, but those that are annexes of their own
//   email           one mail (a decision), its text and its attached PDFs and images
//   file            one file of the case (a ContentVersion or a legacy Attachment): a PDF's pages or an image
//   none            a cover page that says the document is to be attached
// Hebrew is set right to left in David Libre (assets/fonts, OFL) with the Unicode bidi algorithm (bidi-js).

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import bidiFactory from 'bidi-js';
import { hebNum } from './petdoc.js';

const bidi = bidiFactory();
const FONT_DIR = fileURLToPath(new URL('../assets/fonts/', import.meta.url));
let fontBytes = null;
async function fonts() {
  fontBytes ||= Promise.all([readFile(`${FONT_DIR}DavidLibre-Regular.ttf`), readFile(`${FONT_DIR}DavidLibre-Bold.ttf`)]);
  return fontBytes;
}

const A4 = [595.28, 841.89];
const MARGIN = 56;

// ---------- right-to-left text ----------

// a logical line (as typed) → the order its characters are drawn left to right, a bracket on a right-to-left level
// mirrored (bidi-js's own mirroring map came back empty for Hebrew text, so the pairs are listed here)
const MIRROR = { '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{', '<': '>', '>': '<', '«': '»', '»': '«' };
export function visual(text) {
  const s = String(text);
  const levels = bidi.getEmbeddingLevels(s, 'rtl');
  // bidi-js works on UTF-16 indices; Hebrew and Latin are single units, anything else is dropped before this
  const chars = [...s].map((ch, i) => (levels.levels[i] % 2 && MIRROR[ch] ? MIRROR[ch] : ch));
  for (const [a, b] of bidi.getReorderSegments(s, levels)) chars.splice(a, b - a + 1, ...chars.slice(a, b + 1).reverse());
  return chars.join('');
}

// characters the font can draw: control marks, emoji and the like go, tabs become spaces, line breaks stay
const clean = (s, font) => {
  const set = font.__chars ||= new Set(font.getCharacterSet());
  return [...String(s ?? '').replace(/\r/g, '').replace(/\t/g, '    ').replace(/[‎‏‪-‮⁦-⁩﻿]/g, '')]
    .map((ch) => (ch === '\n' || set.has(ch.codePointAt(0)) ? ch : ch === ' ' ? ' ' : '')).join('');
};

// pdf-lib lays text out through fontkit, which reverses a string whose first letter is Hebrew. A line already in visual
// order is drawn piece by piece: runs of Hebrew letters handed over reversed (fontkit turns them back), the rest as is.
const HEB = /[֐-׿יִ-ﭏ]+/g;
function drawVisual(page, v, { x, y, size, font }) {
  let at = x;
  let last = 0;
  const put = (s, rtl) => {
    if (!s) return;
    page.drawText(rtl ? [...s].reverse().join('') : s, { x: at, y, size, font, color: rgb(0, 0, 0) });
    at += font.widthOfTextAtSize(s, size);
  };
  for (const m of v.matchAll(HEB)) {
    put(v.slice(last, m.index), false);
    put(m[0], true);
    last = m.index + m[0].length;
  }
  put(v.slice(last), false);
}

// greedy wrap of a logical paragraph to a width, by words (a word wider than the line is cut)
export function wrap(text, font, size, width) {
  const lines = [];
  for (const para of String(text ?? '').split(/\r?\n/)) {
    const words = para.split(/ +/);
    let line = '';
    for (const w of words) {
      const next = line ? `${line} ${w}` : w;
      if (font.widthOfTextAtSize(next, size) <= width) { line = next; continue; }
      if (line) lines.push(line);
      if (font.widthOfTextAtSize(w, size) <= width) { line = w; continue; }
      let cut = '';
      for (const ch of w) {
        if (font.widthOfTextAtSize(cut + ch, size) > width) { lines.push(cut); cut = ''; }
        cut += ch;
      }
      line = cut;
    }
    lines.push(line);
  }
  return lines;
}

// pages of running text, right aligned; items: { text, bold?, size?, gap? }
class TextPages {
  constructor(doc, regular, bold) {
    Object.assign(this, { doc, regular, bold, page: null, y: 0 });
  }
  newPage() {
    this.page = this.doc.addPage(A4);
    this.y = A4[1] - MARGIN;
  }
  add({ text, bold = false, size = 11, gap = 0, center = false }) {
    const font = bold ? this.bold : this.regular;
    const lh = size * 1.45;
    if (!this.page) this.newPage();
    this.y -= gap;
    for (const l of wrap(clean(text, font), font, size, A4[0] - 2 * MARGIN)) {
      if (this.y - lh < MARGIN + 20) this.newPage();
      this.y -= lh;
      const v = visual(l);
      const w = font.widthOfTextAtSize(v, size);
      drawVisual(this.page, v, { x: center ? (A4[0] - w) / 2 : A4[0] - MARGIN - w, y: this.y, size, font });
    }
  }
}

// ---------- content of an annex ----------

const fmtDate = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  const p = new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(d);
  return p;
};
const htmlText = (h) => String(h || '').replace(/<(br|\/p|\/div|\/tr|\/li)[^>]*>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
  .replace(/\n{3,}/g, '\n\n').trim();

// mail as text: who, to whom, when, the subject, then the body
function mailItems(e) {
  return [
    { text: `מאת: ${e.FromName ? `${e.FromName} <${e.FromAddress}>` : e.FromAddress || ''}`, bold: true, gap: 10 },
    { text: `אל: ${e.ToAddress || ''}${e.CcAddress ? ` | העתק: ${e.CcAddress}` : ''}` },
    { text: `תאריך: ${fmtDate(e.MessageDate)}` },
    { text: `נושא: ${e.Subject || ''}`, bold: true },
    { text: (e.text || htmlText(e.html) || '').trim() || '(ללא תוכן)', gap: 6 },
  ];
}

const isPdf = (name, ext) => /pdf$/i.test(ext || '') || /\.pdf$/i.test(name || '');
const isImage = (name, ext) => /^(png|jpe?g)$/i.test(ext || '') || /\.(png|jpe?g)$/i.test(name || '');

async function bytesOf(sf, data, kind, fileId) {
  const { res, name } = await data.file(sf, kind, fileId);
  return { bytes: new Uint8Array(await res.arrayBuffer()), name };
}

// what one annex holds: a list of parts { mail } | { text } | { pdf: bytes, name } | { image: bytes, name } | { note }
// The whole bundle is built in memory, so its files share one budget: past it a file is named, not merged.
export const BUDGET_BYTES = 80 * 1024 * 1024;
export async function contentOf(sf, data, a, { detail, ownMail, budget = { left: BUDGET_BYTES } }) {
  const src = a.source || { type: 'none' };
  const parts = [];
  const attached = async (files, wanted = () => true) => {
    for (const f of files.filter(wanted)) {
      if (!isPdf(f.title, f.extension) && !isImage(f.title, f.extension)) {
        if (!/\.(gif|bmp)$|^image\d*\./i.test(f.title || '')) parts.push({ note: `הקובץ "${f.title}" מצורף בנפרד (אינו PDF או תמונה)` });
        continue;
      }
      if (f.size != null && f.size > budget.left) {
        parts.push({ note: `הקובץ "${f.title}" מצורף בנפרד (קובץ הנספחים הגיע לגודל המרבי)` });
        continue;
      }
      try {
        const { bytes, name } = await bytesOf(sf, data, f.kind, f.id);
        if (bytes.length > budget.left) {
          parts.push({ note: `הקובץ "${f.title}" מצורף בנפרד (קובץ הנספחים הגיע לגודל המרבי)` });
          continue;
        }
        budget.left -= bytes.length;
        parts.push(isPdf(name, f.extension) ? { pdf: bytes, name } : { image: bytes, name });
      } catch (e) {
        parts.push({ note: `לא ניתן היה לקרוא את "${f.title}": ${e.message}` });
      }
    }
  };
  if (src.type === 'request') {
    const root = detail.case;
    const first = [...detail.emails].filter((e) => !e.Incoming && e.ParentId === root.Id).sort((x, y) => String(x.MessageDate).localeCompare(String(y.MessageDate)))[0];
    if (first) {
      const e = await data.email(sf, first.Id, { markRead: false });
      const pdfs = e.files.filter((f) => isPdf(f.title, f.extension));
      if (pdfs.length) await attached(pdfs);
    }
    if (!parts.length) parts.push({ text: root.Description || '(נוסח הבקשה לא נמצא בתיק)' });
  } else if (src.type === 'correspondence') {
    const mails = [...detail.emails].filter((e) => !ownMail.has(e.Id)).sort((x, y) => String(x.MessageDate).localeCompare(String(y.MessageDate)));
    for (const m of mails) parts.push({ mail: await data.email(sf, m.Id, { markRead: false }) });
    if (!mails.length) parts.push({ note: 'אין התכתבות בתיק' });
  } else if (src.type === 'email' && src.emailId) {
    const e = await data.email(sf, src.emailId, { markRead: false });
    parts.push({ mail: e });
    await attached(e.files, (f) => !/^image\d*\./i.test(f.title || '')); // logos in signatures are not the letter
  } else if (src.type === 'file' && src.fileId) {
    await attached([{ kind: src.kind || 'cv', id: src.fileId, title: src.name || 'מסמך', extension: (src.name || '').split('.').pop() }]);
  } else {
    parts.push({ note: 'המסמך יצורף' });
  }
  return parts;
}

// ---------- the bundle ----------

async function partPages(out, part, regular, bold) {
  if (part.pdf) {
    try {
      const src = await PDFDocument.load(part.pdf, { ignoreEncryption: true });
      for (const p of await out.copyPages(src, src.getPageIndices())) out.addPage(p);
      return;
    } catch (e) {
      part = { note: `לא ניתן היה לשלב את "${part.name}": ${e.message}` };
    }
  }
  if (part.image) {
    try {
      const img = /png$/i.test(part.name) ? await out.embedPng(part.image) : await out.embedJpg(part.image);
      const page = out.addPage(A4);
      const s = Math.min((A4[0] - 2 * MARGIN) / img.width, (A4[1] - 2 * MARGIN) / img.height, 1);
      page.drawImage(img, { x: (A4[0] - img.width * s) / 2, y: (A4[1] - img.height * s) / 2, width: img.width * s, height: img.height * s });
      return;
    } catch (e) {
      part = { note: `לא ניתן היה לשלב את התמונה "${part.name}": ${e.message}` };
    }
  }
  const t = new TextPages(out, regular, bold);
  if (part.mail) for (const x of mailItems(part.mail)) t.add(x);
  else if (part.text) t.add({ text: part.text });
  else t.add({ text: part.note, gap: 20 });
}

// annexes: [{ title, parts }] in order → PDF bytes
export async function bundle(annexes, { caseNumber = '' } = {}) {
  const [rb, bb] = await fonts();
  const out = await PDFDocument.create();
  out.registerFontkit(fontkit);
  out.setTitle(`נספחים${caseNumber ? ` ${caseNumber}` : ''}`);
  const regular = await out.embedFont(rb, { subset: true });
  const bold = await out.embedFont(bb, { subset: true });

  // the annexes first, on their own pages, to know where each starts; the list goes in front of them after
  const starts = [];
  for (const [i, a] of annexes.entries()) {
    starts.push(out.getPageCount());
    const cover = new TextPages(out, regular, bold);
    cover.newPage();
    cover.y = A4[1] / 2 + 60;
    cover.add({ text: `נספח ${hebNum(i + 1)}'`, bold: true, size: 30, center: true });
    cover.add({ text: a.title, size: 16, center: true, gap: 18 });
    for (const part of a.parts) await partPages(out, part, regular, bold);
  }

  // the list of annexes: as many pages as it takes, then moved to the front
  const listDoc = await PDFDocument.create();
  listDoc.registerFontkit(fontkit);
  const lr = await listDoc.embedFont(rb, { subset: true });
  const lb = await listDoc.embedFont(bb, { subset: true });
  const rows = (offset) => {
    const t = new TextPages(listDoc, lr, lb);
    t.add({ text: 'רשימת נספחים', bold: true, size: 18, center: true });
    annexes.forEach((a, i) => t.add({ text: `נספח ${hebNum(i + 1)}' – ${a.title} ........ עמ' ${starts[i] + 1 + offset}`, size: 12, gap: 8 }));
    return t;
  };
  rows(1); // a first pass to count the list's own pages
  const listPages = listDoc.getPageCount();
  for (let k = listPages - 1; k >= 0; k--) listDoc.removePage(k);
  rows(listPages);
  const copied = await out.copyPages(listDoc, listDoc.getPageIndices());
  copied.forEach((p, k) => out.insertPage(k, p));

  // a page number on every page
  out.getPages().forEach((p, i) => {
    const s = String(i + 1);
    const { width } = p.getSize();
    p.drawText(s, { x: (width - regular.widthOfTextAtSize(s, 10)) / 2, y: 24, size: 10, font: regular });
  });
  return out.save();
}

// A final petition's annexes, read from Salesforce: [{ title, parts }]
export async function gather(sf, data, caseId, doc) {
  const first = await data.caseDetail(sf, caseId);
  const detail = first.rootId && first.rootId !== first.case.Id ? await data.caseDetail(sf, first.rootId) : first;
  const ownMail = new Set(doc.annexes.filter((a) => a.source?.type === 'email' && a.source.emailId).map((a) => a.source.emailId));
  const out = [];
  const budget = { left: BUDGET_BYTES };
  for (const a of doc.annexes) out.push({ title: a.title, parts: await contentOf(sf, data, a, { detail, ownMail, budget }) });
  return out;
}
