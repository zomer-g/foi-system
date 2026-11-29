// Petition generator (מחולל עתירה): a draft administrative petition under the Freedom of Information Law, built from a
// request's record in Salesforce (dates, the family's correspondence through HtlCaseExportService) and, for a refusal,
// from the FOI guide's decided cases (src/guide.js). Nothing is filed or sent: the result is a draft to edit and print.
//
// Citation discipline: the model never writes a case citation itself. It refers to guide material by id (R1, E3), the
// citations are rendered here verbatim from the guide, and any citation-shaped text in the model's prose that is not in
// the guide's results is flagged in the draft.

import { randomUUID } from 'node:crypto';
import { courtFor, COURTS } from './courts.js';
import * as guide from './guide.js';
import * as ai from './ai.js';
import * as pipeline from './pipeline.js';
import * as settings from './settings.js';
import * as cost from './cost.js';
import { petitionDoc, docText } from './template.js';
import { applyEdits, bodyText, renumber, hebNum } from './petdoc.js';
import * as annexLib from './annexes.js';
import { pool } from './db.js';
import { encrypt, decrypt } from './crypto.js';

// A run holds case content (mail bodies in the prompts, the facts in the text): its stages, text and document are kept
// AES-GCM with SESSION_KEY (rotating it loses saved runs, as it loses the AI keys). Rows from before stay readable.
const SEALED = 'enc:';
const seal = (v) => (v == null ? v : SEALED + encrypt(String(v)));
const unseal = (v) => (typeof v === 'string' && v.startsWith(SEALED) ? decrypt(v.slice(SEALED.length)) : v);
const openRow = (r) => (r ? { ...r, stages: unseal(r.stages), text: unseal(r.text), doc: unseal(r.doc) } : r);

// Kept: drafts and builds that never finished for 180 days from their last change, final petitions for two years;
// approval requests for 30 days. Run at start and daily (server.js).
export async function cleanup() {
  const a = await pool.query(`DELETE FROM petition_runs WHERE (status <> 'final' AND COALESCE(updated_at, created_at) < now() - interval '180 days')
    OR (status = 'final' AND COALESCE(updated_at, created_at) < now() - interval '730 days')`);
  await pool.query("DELETE FROM mcp_approvals WHERE created_at < now() - interval '30 days'");
  const n = a.rowCount ?? a.affectedRows ?? 0;
  if (n) console.log(`[petition] removed ${n} old runs`);
}
import { findSections, decisionEmails, readDecisions, partial, lastDecision, forPage, balanceIn } from './decisions.js';

// ---------- the record ----------

// dates on the request, in the order the law runs them (the deadline model in CLAUDE.md)
const DATE_FIELDS = [
  ['Request_d__c', 'הגשת הבקשה'],
  ['Receipt_d__c', 'אישור קבלה'],
  ['EB_d__c', 'הודעת הארכה לפי סעיף 7(ב)'],
  ['EC_d__c', 'הודעת הארכה לפי סעיף 7(ג)'],
  ['ETA_d__c', 'הודעה לצד שלישי לפי סעיף 13(א)'],
  ['ETC_d__c', 'דחיית התנגדות צד שלישי לפי סעיף 13(ב)'],
  ['HTL_3P_Accepted_d__c', 'קבלת התנגדות צד שלישי'],
  ['Approve_d__c', 'החלטת הרשות'],
  ['HTL_Legal_Deadline__c', 'המועד למתן החלטה לפי החוק'],
];

export function timeline(c) {
  return DATE_FIELDS.filter(([f]) => c?.[f]).map(([field, label]) => ({ field, label, date: c[field] }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

const DECISION = 'החלטה או מענה';

// What kind of petition fits: a decision on record (a linked reply typed as a decision, or a decision date) means a
// refusal (whole or partial, the user says which); none, with the deadline passed, means no answer.
export function classify(c, family = [], today = new Date().toISOString().slice(0, 10)) {
  const decided = !!c?.Approve_d__c || family.some((f) => f.Id !== c?.Id && f.HTL_Email_Type__c === DECISION);
  if (decided) return { kind: 'refusal', reason: c?.Approve_d__c ? 'יש תאריך החלטה בבקשה' : 'קושר לבקשה מענה מסוג "החלטה או מענה"' };
  const due = c?.HTL_Legal_Deadline__c;
  if (due && due < today) return { kind: 'no-answer', reason: `המועד לפי החוק (${due}) חלף ואין החלטה בתיק` };
  return { kind: 'no-answer', reason: due ? `המועד לפי החוק (${due}) טרם חלף: עתירה על אי מענה מוקדמת` : 'אין החלטה בתיק', early: !!due };
}

// refusal grounds in a decision's text (decisions.js)
export { findSections };

// ---------- guide material, with ids the model refers to ----------

// examples: foi_examples_by_section results; searches: foi_guide_search results. Only what comes back here may be
// quoted: E<n> is a decided example with its rulings, R<n> a rule (snippet) with the rulings cited for it.
// The guide writes its rules and examples as lists ("- …", "• …", line breaks); a petition needs sentences. Footnote
// marks ([12]) go too: the citation is rendered from the result's own rulings.
// The guide's editorial notes on an example ("הערה: הפתרון שהציע בית-המשפט העליון חריג…") are for its readers, not
// for a petition: the note and what follows it in the example go.
export const noNote = (t) => String(t || '').replace(/\s*הערה:.*$/s, '').trim();

export function prose(text) {
  return String(text || '').replace(/^\s*(?:[-–—•*·]|\d+[.)])\s+/gm, '').replace(/\[\d+[א-ת]?\]/g, '')
    // a footnote number glued to the end of a sentence ("הפרוטוקולים.87")
    .replace(/([.א-ת"״)])\d{1,3}(?=\s|$)/g, '$1')
    .replace(/\s*\n+\s*/g, ' ').replace(/\s+([,.;:])/g, '$1').replace(/\s{2,}/g, ' ').trim()
    // a footnote number left standing after the last sentence ("…שמסירתו נדרשה. 17")
    .replace(/([.א-ת"״)])\s+\d{1,3}$/, '$1');
}

// the guide's chapter title without its number and section ("12.5 סעיף 9(ב)(4) — דיונים ותרשומות פנימיות")
export const groundName = (heading) => String(heading || '').replace(/^\s*[\d.]+\s*/, '')
  .replace(/^סעיף\s+\d{1,2}[א-ת]?(\([א-ת0-9]{1,3}\))*\s*[-–—:]?\s*/, '').trim() || null;


// searchSections[i] is the ground the i-th search was about, so its rules and examples belong under that ground
export function material({ examples = [], searches = [], searchSections = [] } = {}) {
  const items = [];
  const allowed = [];
  let e = 0;
  let r = 0;
  const seenEx = new Set();
  const key = (t) => prose(t).replace(/[^א-תa-z0-9]/gi, '').slice(0, 80);
  for (const res of examples) {
    for (const s of res?.sections || []) {
      for (const ex of s.examples || []) {
        if (fragment(ex.description)) continue;
        const rulings = uniqueRulings((ex.rulings || []).map((x) => ({ text: cleanCitation(prose(x.text)), url: x.links?.[0] || null })));
        seenEx.add(key(ex.description));
        allowed.push(...rulings.map((x) => x.text));
        // two examples the guide's export glued together at a footnote mark are two items, each with its own ruling
        for (const part of unglue(ex.description, rulings)) {
          items.push({ id: `E${++e}`, kind: 'example', section: s.sectionRef, heading: s.heading, chapterUrl: s.anchorUrl || s.chapterUrl,
            text: noNote(prose(part.text)), outcome: ex.outcome, rulings: part.rulings });
        }
      }
    }
  }
  searches.forEach((res, i) => {
    const section = searchSections[i] || null;
    for (const hit of res?.results || []) {
      // cut the raw snippet first, while its footnote marks ([12]) are still there: a ruling stays only if its mark is in
      // what is left (the rest belonged to the part that was cut off)
      const kept = ruleText(hit.snippet);
      const marks = new Set([...String(kept).matchAll(/\[(\d+[א-ת]?\d*[א-ת]?)\]/g)].map((m) => m[1]));
      const cut = kept.length < String(hit.snippet || '').trim().length;
      const cited = (hit.citedInSnippet || []).filter((x) => !cut || !x.footnoteId || marks.has(String(x.footnoteId)));
      const rulings = uniqueRulings(cited.map((x) => ({ text: cleanCitation(prose(x.text)), url: x.links?.[0] || null })));
      items.push({ id: `R${++r}`, kind: 'rule', section, chapter: hit.chapter, chapterUrl: hit.chapterUrl, text: prose(kept), rulings });
      allowed.push(...rulings.map((x) => x.text));
      // the result's own decided examples belong to the same result, so they may be quoted with it
      for (const ex of hit.caseLawExamples || []) {
        // the same chapter's examples come back with every hit on it, and again from foi_examples_by_section
        if (seenEx.has(key(ex.text)) || fragment(ex.text)) continue;
        seenEx.add(key(ex.text));
        const exR = uniqueRulings((ex.citations || []).map((x) => ({ text: cleanCitation(prose(x.text)), url: x.links?.[0] || null })));
        items.push({ id: `E${++e}`, kind: 'example', section, chapter: hit.chapter, chapterUrl: hit.chapterUrl, text: noNote(prose(ex.text)), rulings: exR });
        allowed.push(...exR.map((x) => x.text));
      }
    }
  });
  return { items, allowed };
}

// A search snippet runs on into the next part of the chapter ("… 12. סעיף 9(ב)(4) – דיונים ותרשומות פנימיות סעיף …"):
// the rule is its own paragraph, cut at the next numbered heading, and not longer than about 700 characters.
export function ruleText(t) {
  let x = String(t || '');
  const head = /\s\d{1,2}(?:\.\d{1,2})*\.?\s+(?:סעיף|פרק)\s+\d/.exec(x.slice(40));
  if (head) x = x.slice(0, 40 + head.index);
  if (x.length > 700) {
    const cut = x.slice(0, 700).lastIndexOf('. ');
    x = cut > 200 ? x.slice(0, cut + 1) : x.slice(0, 700);
  }
  x = x.trim();
  // the snippet stops where the search window ends, often mid-word ("נוהל מס' 6. – פנ"): back to the last full sentence
  if (!/[.!?"״)\]]$/.test(x)) {
    // a full stop after a word, not after a number ("נוהל מס' 6.")
    const ends = [...x.matchAll(/(?<=[א-תa-z"״)\]])\.\s/gi)].map((m) => m.index);
    const end = ends.at(-1) ?? -1;
    if (end > 80) x = x.slice(0, end + 1);
  }
  return x;
}

// a decided example that lost its title in the guide's export: a list item ("ג. הרשות לא הציגה…") with no "situation –"
export const fragment = (t) => /^\s*[א-ת]['׳]?\.\s/.test(String(t || '')) && !/\s[–—-]\s/.test(String(t).slice(0, 120));

// "…מסמך פנימי של הרשות.99חוות דעת משפטית – בית המשפט…": a footnote number between a full stop and the next example's
// title. Split there; when there are as many rulings as parts they go in order, otherwise every part keeps them all.
export function unglue(text, rulings = []) {
  const parts = String(text || '').split(/(?<=\.)\d{1,3}(?=[א-ת][^.]{2,80}\s[–—-]\s)/).map((x) => x.trim()).filter(Boolean);
  if (parts.length < 2) return [{ text, rulings }];
  return parts.map((t, i) => ({ text: t, rulings: rulings.length === parts.length ? [rulings[i]] : rulings }));
}

// A footnote of the guide is a citation with the guide's own notes around it ("…(10/1/2019). יש לציין כי נכון למועד זה
// (פברואר 2021), ההליך תלוי ועומד…", "לדוגמה, רשות מקומית… עת"מ (חיפה) 37964-01-17…"). A petition cites only the
// citations: each sentence that names a proceeding is kept from the proceeding on; notes ("יש לציין", "נכון למועד") go.
const PROCEEDING = /(?:עע["״]?[מם]|עת["״]?מ|ע["״]?א|רע["״]?א|בג["״]?[ץצ]|ה["״]?פ|דנ["״]?[מא]|בר["״]?מ|ת["״]?א)\s/;
export function cleanCitation(text) {
  const parts = String(text || '').split(/(?<=[)\dא-ת'׳"״])\.\s+/);
  const kept = parts.filter((s) => /\d{2,6}[-/]\d{2}/.test(s) && !/^\s*(?:יש לציין|נכון למועד|יצוין|הערה)/.test(s))
    .map((s) => { const m = PROCEEDING.exec(s); return (m ? s.slice(m.index) : s).trim().replace(/[.\s]+$/, ''); })
    .filter(Boolean);
  const t = String(text || '').trim();
  return kept.length ? `${kept.join('; ')}${/\.$/.test(t) ? '.' : ''}` : t;
}

// the same ruling twice in one list (the guide cites it in two footnotes) is cited once, by its file number
export function uniqueRulings(list = []) {
  const seen = new Set();
  return list.filter((r) => {
    const k = (String(r.text).match(/\d{2,6}[-/]\d{2}(?:[-/]\d{2})?/) || [r.text])[0].replace(/\//g, '-');
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// Citation-shaped text in prose: a proceeding type and a file number ("עע"מ 3908/11", "בג"ץ 1234/20", "עת"מ 45120-03-22").
const CITE_RE = /(?:עע["״]?מ|עת["״]?מ|בג["״]?ץ|בג["״]?צ|ע["״]?א|רע["״]?א|דנ["״]?מ|דנ["״]?א|ע["״]?ם|ה["״]?פ|ת["״]?א|בר["״]?מ)\s*\(?[א-ת"״' ]*\)?\s*\d{2,6}[-/]\d{2}(?:[-/]\d{2})?/g;
const fileNo = (s) => (String(s).match(/\d{2,6}[-/]\d{2}(?:[-/]\d{2})?/) || [''])[0].replace(/\//g, '-');

// citations in the text whose file number is not in any allowed (guide) citation
export function strayCitations(text, allowed) {
  const known = new Set(allowed.flatMap((a) => [...String(a).matchAll(/\d{2,6}[-/]\d{2}(?:[-/]\d{2})?/g)].map((m) => m[0].replace(/\//g, '-'))));
  return [...String(text || '').matchAll(CITE_RE)].map((m) => m[0].trim()).filter((c) => !known.has(fileNo(c)));
}

// ---------- the case, from Salesforce ----------

const MAX_BODY = 6000;
const MAX_ALL = 60000;

// The petitioner's own mailboxes. The request goes out with a BCC to foi@htl.org.il, which comes back by
// Email-to-Case as an "incoming" email, so direction is judged by the sender, not by EmailMessage.Incoming.
// The org's other mailboxes (personal Gmail addresses) come from OUR_ADDRESSES (comma-separated), not from the code.
const escRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const OUR_EXTRA = ['zomerg@gmail.com', ...String(process.env.OUR_ADDRESSES || '').split(',')].map((x) => x.trim().toLowerCase()).filter(Boolean);
const OURS = new RegExp(`(@(htl\\.org\\.il|octopus\\.org\\.il)|${OUR_EXTRA.map(escRe).join('|')})(?![\\w.-])`, 'i');
export const ours = (from) => OURS.test(String(from || ''));
// A mail we forwarded to ourselves (old correspondence copied into the record): documentation, not a step in the
// request. Our own sender, a Fwd/FW subject, and no recipient outside our addresses.
export function isForward(m) {
  if (!ours(m?.fromText) || !/^\s*(?:fwd?|fw|הועבר)\s*:/i.test(m?.subject || '')) return false;
  const to = String(m?.toText || '').match(/[^\s<>"';,]+@[a-z0-9.-]+\.[a-z]{2,}/gi) || [];
  return to.every((x) => ours(x));
}
const addressOf = (s) => (String(s || '').match(/[^\s<>"';,]+@[a-z0-9.-]+\.[a-z]{2,}/i) || [''])[0].toLowerCase();
const domainOf = (a) => a.split('@')[1] || '';

// opts.accountId picks one authority when the request went to several
export async function context(sf, data, caseId, opts = {}) {
  const detail = await data.caseDetail(sf, caseId);
  const root = detail.rootId !== detail.case.Id ? await data.caseDetail(sf, detail.rootId) : detail;
  const c = root.case;
  const [exp, found] = await Promise.all([
    data.apex(sf, { action: 'export', caseId: c.Id }),
    authorities(sf, c, root.emails),
  ]);
  const chosen = found.find((x) => x.Id === opts.accountId) || (found.length === 1 ? found[0] : null);
  const acc = chosen ? await authority(sf, chosen.Id, chosen.via) : null;
  // a request to several authorities: keep our own messages and the chosen authority's replies
  const theirs = new Set(chosen?.domains || []);
  const multi = found.length > 1 && !!chosen;
  const keep = (m) => !multi || ours(m.fromText) || theirs.has(domainOf(addressOf(m.fromText)));
  let budget = MAX_ALL;
  const bodies = bodiesOf(exp.markdown);
  const messages = (exp.messages || []).filter(keep).map((m) => {
    const full = m.body || bodies.get(Number(m.index)) || '';
    const body = String(full).slice(0, Math.min(MAX_BODY, Math.max(budget, 0)));
    budget -= body.length;
    return { index: m.index, incoming: !ours(m.fromText), date: m.dateText, docType: m.docType || null,
      caseNumber: m.caseNumber, subject: m.subject, from: m.fromText, to: m.toText, attachments: m.attachments || [], body,
      cut: body.length < String(full).length, forward: isForward(m) };
  });
  const decisionText = messages.filter((m) => m.incoming).map((m) => m.body).join('\n');
  // the authority's decisions, with the grounds read from their attached letters
  const fromAuthority = (addr) => !ours(addr) && (!multi || theirs.has(domainOf(addressOf(addr))));
  // the picked mails' own text too: a decision written in the mail (no letter) names its ground and reasoning there
  const picked = decisionEmails(root.emails, root.family, fromAuthority, c.Authority_Ref__c);
  const bodyRows = picked.length ? await sf.query(`SELECT Id, TextBody FROM EmailMessage WHERE Id IN (${picked.map((e) => `'${e.Id}'`).join(',')})`, 50) : [];
  const decisions = await readDecisions(sf, picked, new Map(bodyRows.map((r) => [r.Id, r.TextBody || ''])));
  const last = lastDecision(decisions);
  return {
    case: c, rootId: root.rootId, family: root.family, url: root.url, header: exp.header || {},
    messages, authority: acc?.account || null, commissioners: acc?.commissioners || [],
    candidates: found.map(({ Id, Name, via }) => ({ id: Id, name: Name, via })),
    court: courtFor(acc?.account),
    classification: last ? { kind: partial(decisions) ? 'partial' : 'refusal', reason: `זוהתה החלטה מיום ${last.date.split('-').reverse().join('.')}: "${last.subject || ''}"` }
      : classify(c, multi ? messages.filter((m) => m.incoming).map((m) => ({ HTL_Email_Type__c: m.docType })) : root.family),
    sections: [...new Set([...findSections(decisionText), ...decisions.flatMap((d) => d.sections)])],
    decisions, decisionDate: last?.date || c.Approve_d__c || null,
    // whether the decision weighed the interests or partial disclosure (sections 10, 11), in its own words
    balanceSaid: balanceIn([...decisions.flatMap((d) => d.files.map((x) => x.text)), decisionText]),
    timeline: timeline(c),
  };
}

// The export's messages carry no body: the text is only in its Markdown, one section per message ("## 4. <date> | …"),
// the body quoted with "> " after the header lines.
export function bodiesOf(md) {
  const out = new Map();
  const ent = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&amp;': '&' };
  for (const sec of String(md || '').split(/\n(?=## \d+\. )/)) {
    const m = /^## (\d+)\. /.exec(sec);
    if (!m) continue;
    const text = sec.split('\n').filter((l) => l.startsWith('>')).map((l) => l.replace(/^> ?/, '').replace(/ {2}$/, ''))
      .join('\n').replace(/&(lt|gt|quot|#39|amp);/g, (e) => ent[e]).trim();
    if (text) out.set(Number(m[1]), text);
  }
  return out;
}

// Many requests have no Account on the Case (most personal ones, and old requests sent to several authorities at once).
// Then the authorities are those whose contacts the request was sent to: by exact address, else by the address's
// domain (never a public mail provider's or our own).
const PUBLIC_MAIL = /^(gmail|walla|hotmail|outlook|yahoo|live|icloud|012|013|netvision|bezeqint|zahav)\./i;
export function recipients(emails = []) {
  const to = emails.filter((e) => !e.Incoming || ours(e.FromAddress)).flatMap((e) => String(e.ToAddress || '').split(/[;,\s]+/))
    .map((a) => a.trim().toLowerCase()).filter((a) => /^[^@\s'\\]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(a) && !ours(a));
  const domains = [...new Set(to.map(domainOf))].filter((d) => !PUBLIC_MAIL.test(d));
  return { addresses: [...new Set(to)].slice(0, 60), domains: domains.slice(0, 30) };
}

async function authorities(sf, c, emails) {
  if (c.AccountId) return [{ Id: c.AccountId, via: 'case', domains: recipients(emails).domains }];
  const { addresses, domains } = recipients(emails);
  if (!addresses.length) return [];
  const byAddress = await sf.query(`SELECT AccountId, Account.Name, Email FROM Contact WHERE Email IN (${addresses.map((a) => `'${a}'`).join(',')})
    AND AccountId != null AND Account.Name != 'The Octopus RA' LIMIT 200`, 200);
  const out = new Map();
  for (const x of byAddress) {
    const a = out.get(x.AccountId) || { Id: x.AccountId, Name: x.Account?.Name, via: 'recipient', domains: [] };
    a.domains = [...new Set([...a.domains, domainOf(x.Email.toLowerCase())])];
    out.set(x.AccountId, a);
  }
  const covered = new Set([...out.values()].flatMap((a) => a.domains));
  for (const d of domains.filter((x) => !covered.has(x)).slice(0, 10)) {
    const [x] = await sf.query(`SELECT AccountId, Account.Name FROM Contact WHERE Email LIKE '%@${d}' AND AccountId != null
      AND Account.Name != 'The Octopus RA' AND Title LIKE '%ממונה%' LIMIT 1`, 1);
    if (x && !out.has(x.AccountId)) out.set(x.AccountId, { Id: x.AccountId, Name: x.Account?.Name, via: 'domain', domains: [d] });
  }
  return [...out.values()].sort((a, b) => String(a.Name).localeCompare(String(b.Name), 'he'));
}

// The authority, its parent (for "ועד מקומי" under a regional council) and its commissioners. A commissioner is a
// contact titled "ממונה"; the FoiCommissioner__c checkbox, despite its name, marks those who are NOT one.
async function authority(sf, accountId, via) {
  const [a] = await sf.query(`SELECT Id, Name, Type, BillingStreet, ParentId, Parent.Name, Parent.BillingStreet
    FROM Account WHERE Id = '${accountId}'`, 1);
  if (!a) return null;
  const contacts = await sf.query(`SELECT Id, Name, Title, Email FROM Contact WHERE AccountId = '${a.Id}'
    AND Title LIKE '%ממונה%' ORDER BY Name LIMIT 10`, 10);
  return { account: { ...a, via }, commissioners: contacts.filter((x) => /ממונה/.test(x.Title || '')) };
}

// ---------- guide lookups ----------

const NO_ANSWER_QUERIES = ['המועדים למתן החלטה בבקשה לפי סעיף 7', 'אי מענה לבקשת מידע במועד'];

// search queries from a ground's chapter titles: the title, and each pair of its words ("דיונים ותרשומות פנימיות" →
// itself, "דיונים ותרשומות", "ותרשומות פנימיות"), with no brackets, numbers or punctuation for the substring match
export function guideQueries(titles = []) {
  const out = new Set();
  for (const t of titles) {
    const words = String(t || '').replace(/[()[\]"״'׳.,:;–—-]/g, ' ').split(/\s+/).filter((w) => w && !/\d/.test(w));
    if (!words.length) continue;
    out.add(words.join(' '));
    for (let k = 0; k + 1 < words.length; k++) out.add(`${words[k]} ${words[k + 1]}`);
  }
  return [...out].slice(0, 6);
}

// a guide page: decoded, without the anchor, query or trailing slash
export function pageOf(u) {
  let x = String(u || '').split('#')[0].split('?')[0];
  try { x = decodeURI(x); } catch { /* keep it as it is */ }
  x = x.replace(/\/+$/, '').toLowerCase();
  // the guide's chapters are "…/chapter-12/" under paths it writes in more than one way: the chapter is the page
  return (x.match(/chapter-\d+/) || [x])[0];
}

export async function guideMaterial({ kind, sections, subject }, g = guide) {
  if (!g.configured()) return { items: [], allowed: [], error: 'המדריך לא מחובר (FOI_GUIDE_TOKEN חסר)' };
  try {
    if (kind === 'no-answer') {
      const searches = await Promise.all(NO_ANSWER_QUERIES.map((q) => g.search(q, 5)));
      return material({ searches });
    }
    const examples = await Promise.all(sections.map((s) => g.examplesBySection(s)));
    // The rules (snippets) behind each ground. The search returns one hit per chapter, its best passage for the query,
    // so a query with the request's subject in it can rank the ground's own chapter out of the top hits; several short
    // queries, about the ground's own chapter title and its tests, each bring that chapter's passage on their point.
    // The guide's search ANDs every word and matches them as substrings, so a long query ("… סעיף 9(ב)(4)") finds
    // nothing: short queries, two or three words of the chapter's own title, no section number or brackets.
    const queries = sections.map((s, i) => guideQueries((examples[i]?.sections || []).map((x) => groundName(x.heading))));
    const raw = await Promise.all(queries.map((qs) => Promise.all(qs.map((q) => g.search(q, 10)))));
    // Stay on the ground's own page of the guide: a hit from another chapter is dropped, so neither its rule nor its
    // rulings can leak in. Pages are compared decoded and without the anchor (the guide writes them both ways).
    // (Sections 10 and 11 are a fixed block of the user's own, not guide material.)
    const onPage = raw.map((list, i) => {
      const pages = new Set((examples[i]?.sections || []).flatMap((s) => [pageOf(s.chapterUrl), pageOf(s.anchorUrl)]).filter(Boolean));
      const seen = new Set();
      const results = list.flatMap((res) => res?.results || [])
        .filter((r) => !pages.size || pages.has(pageOf(r.chapterUrl)))
        .filter((r) => { const k = prose(r.snippet).slice(0, 200); if (seen.has(k)) return false; seen.add(k); return true; });
      if (!results.length) {
        const hits = [...new Set(list.flatMap((res) => (res?.results || []).map((h) => pageOf(h.chapterUrl))))];
        console.log(`[guide] ${sections[i]}: no rule on page ${[...pages].join(' ')}; hits were on ${hits.join(' ') || 'nothing'}`);
      }
      return { results };
    });
    return material({ examples, searches: onPage, searchSections: sections });
  } catch (e) {
    return { items: [], allowed: [], error: e.message };
  }
}

// ---------- the draft ----------

export const KINDS = { 'no-answer': 'אי מענה', refusal: 'דחיית הבקשה', partial: 'דחייה חלקית' };

// Without the model (drafting off, no key, or it failed): the facts from the record and, under each ground, only the
// guide items the user picked as relevant (use: their ids). Nothing from the guide goes in by default: whether a decided
// case fits this request is a judgment, not a search hit.
export function plain(ctx, kind, mat, use = new Set()) {
  const facts = ctx.timeline.map((t) => `ביום ${hebDate(t.date)}: ${t.label}.`);
  for (const m of ctx.messages) facts.push(`ביום ${m.date || ''} ${m.incoming ? 'השיבה המשיבה' : 'פנתה העותרת'}: "${m.subject || ''}"${m.docType ? ` (${m.docType})` : ''}.`);
  const picked = (k, s) => mat.items.filter((i) => i.kind === k && use.has(i.id) && (s === undefined || i.section === s));
  const tests = kind === 'no-answer'
    ? [{ title: '', rule: '', ruleRefs: picked('rule').map((r) => r.id), examples: picked('example').map((e) => ({ ref: e.id, point: '' })), application: '' }]
    : ctx.chosenSections.map((s) => ({
      title: s, heading: groundName(mat.items.find((i) => i.section === s && i.heading)?.heading), rule: '',
      ruleRefs: picked('rule', s).map((r) => r.id), examples: picked('example', s).map((e) => ({ ref: e.id, point: '' })), application: '',
    }));
  return { facts, issue: '', tests, remedies: [], warnings: [] };
}

const hebDate = (iso) => (iso ? iso.split('-').reverse().join('.') : '');

// The whole draft. opts: { kind, sections, courtKey, notes }
// The whole draft, built by the seven-stage pipeline (pipeline.js), which logs each stage on job.stages as it runs.
// opts: { kind, sections, courtKey, accountId, use, revise: { previous: { <stage>: output }, comments }, notes }
export async function draft(sf, data, caseId, opts = {}, deps = {}, job = {}) {
  const ctx = await context(sf, data, caseId, opts);
  const kind = KINDS[opts.kind] ? opts.kind : ctx.classification.kind;
  ctx.chosenSections = kind === 'no-answer' ? [] : (opts.sections?.length ? opts.sections : ctx.sections).filter((s) => /^\d{1,2}[א-ת]?(\([א-ת0-9]{1,3}\)){1,3}$/.test(s));
  const court = opts.courtKey && COURTS[opts.courtKey] ? { ...ctx.court, key: opts.courtKey, ...COURTS[opts.courtKey], source: 'user', sourceLabel: 'נבחר ידנית', sure: true, note: null } : ctx.court;
  const drafter = deps.drafter !== undefined ? deps.drafter : await ai.active();
  const r = await pipeline.run(ctx, kind, job, {
    drafter, guidance: await (deps.guidance || settings.guidance)(), use: opts.use, llm: deps.llm, prices: await (deps.prices || cost.prices)(),
    revision: opts.revise?.previous && opts.revise.comments ? opts.revise : null,
    getMaterial: (sections) => guideMaterial({ kind, sections, subject: ctx.case.Subject }, deps.guide),
    noModel: { tests: (mat, use) => plain({ ...ctx, chosenSections: kind === 'no-answer' ? [] : ctx.chosenSections }, kind, mat, use).tests },
  });
  ctx.balanceSaid = r.balanceSaid;
  console.log(`[petition] ${caseId}: ${drafter ? `${drafter.provider} ${r.generated ? 'drafted' : 'did not draft'}` : 'no model'}; stages ${job.stages.map((x) => `${x.key}=${x.status}`).join(' ')}`);
  const out = assemble(ctx, kind, court, r.mat, r.body, { generated: r.generated, model: drafter?.model || (drafter ? 'claude' : null),
    llmError: r.failed.length ? r.failed.join('; ') : null });
  // the guide's items for the picker, which of them are in, and each stage's output for the next revision round
  out.material = r.mat.items.map(({ id, kind: k, section, heading, chapter, text, outcome, rulings }) => ({ id, kind: k, section, heading, chapter, text, outcome, rulings }));
  out.used = [...r.use];
  out.stageOutputs = Object.fromEntries(job.stages.filter((x) => x.status === 'done').map((x) => [x.key, x.output]));
  out.stages = job.stages;
  out.spend = r.spend;
  out.doc = petitionDoc(out, await (deps.profile || settings.profile)());
  return out;
}
// ---------- runs: every build kept for review ----------

// opts: what it was built with (kind, sections, courtKey, accountId, use, notes), so it can be revised later
const optsJson = (out, opts) => JSON.stringify(opts ? { ...opts, revise: undefined, kind: out.kind, sections: out.sections, courtKey: out.court?.key || opts.courtKey || null } : null);
export async function saveRun(userId, out, opts = null, id = randomUUID()) {
  // the row usually exists already (status 'building', written when the build started): fill it in
  await pool.query(`INSERT INTO petition_runs(id, sf_user_id, case_id, case_number, kind, model, stages, text, warnings, doc, opts, status)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'draft')
    ON CONFLICT (id) DO UPDATE SET case_number=$4, kind=$5, model=$6, stages=$7, text=$8, warnings=$9, doc=$10, opts=$11, status='draft', updated_at=now()`,
  [id, userId, out.caseId, out.caseNumber, out.kind, out.model || null,
    seal(JSON.stringify(out.stages || [])), seal(docText(out.doc)), JSON.stringify(out.warnings || []), seal(JSON.stringify(out.doc)), optsJson(out, opts)]);
  return id;
}

// A build in progress is written to its run row from the start and after every stage, so a restart (a deploy) mid-build
// keeps the stages already done and paid for; on the next start such a row becomes 'interrupted' (db.migrate).
async function startRow(id, userId, caseId, opts) {
  await pool.query(`INSERT INTO petition_runs(id, sf_user_id, case_id, kind, stages, text, opts, status) VALUES($1,$2,$3,$4,'[]','',$5,'building')`,
    [id, userId, caseId, opts?.kind || null, JSON.stringify(opts ? { ...opts, revise: undefined } : null)]);
}
async function flushRow(id, job, status = null) {
  await pool.query('UPDATE petition_runs SET stages=$2, status=COALESCE($3, status), updated_at=now() WHERE id=$1 AND status=$4',
    [id, seal(JSON.stringify(job.stages || [])), status, 'building']);
}

// A build: it runs as a job (minutes) and is saved as a run when done. Shared by the app and MCP.
// One build at a time per user: a double click or a looping client would otherwise pay for the same build twice.
export async function launch(s, sf, data, caseId, opts, { onDone } = {}) {
  if (busy(s.sf_user_id)) throw new data.BadRequest('כבר נבנית עתירה. יש להמתין לסיומה (כמה דקות) ולנסות שוב.');
  const runId = randomUUID();
  const saved = await startRow(runId, s.sf_user_id, caseId, opts).then(() => true, (e) => { console.error('[petition] start run:', e.message); return false; });
  return start(s.sf_user_id, async (job) => {
    job.runId = saved ? runId : null;
    const tick = saved ? setInterval(() => flushRow(runId, job).catch((e) => console.error('[petition] flush run:', e.message)), 10_000) : null;
    try {
      const out = await draft(sf, data, caseId, opts, {}, job);
      // kept for review and editing (MCP petition_run); a failure to save does not lose the draft
      out.runId = await saveRun(s.sf_user_id, out, opts, runId).catch((e) => { console.error('[petition] save run:', e.message); return null; });
      onDone?.(out);
      return out;
    } catch (e) {
      if (saved) await flushRow(runId, job, 'failed').catch(() => {});
      throw e;
    } finally {
      if (tick) clearInterval(tick);
    }
  });
}

// A revision round from a saved run: the same options, each stage's earlier output, and the user's comments
export async function revise(s, sf, data, runId, comments, { all = false } = {}) {
  const r = await row(s.sf_user_id, runId, all);
  const opts = JSON.parse(r.opts || 'null') || { kind: r.kind, sections: [] };
  const stages = JSON.parse(r.stages);
  const previous = Object.fromEntries(stages.filter((x) => x.status === 'done' && x.output).map((x) => [x.key, x.output]));
  const relevance = stages.find((x) => x.key === 'relevance')?.output?.picks?.map((p) => p.id) || [];
  return await launch(s, sf, data, r.case_id, { ...opts, use: opts.use?.length ? opts.use : relevance, revise: { previous, comments: String(comments).slice(0, 8000) } });
}

// An admin reviews every user's runs, but a run's content is case content: another user's run opens for an admin only
// when Salesforce lets the admin see its case. → the `all` flag for the calls below.
export async function adminAll(s, sf, runId, isAdmin) {
  if (!isAdmin) return false;
  const { rows: [r] } = await pool.query('SELECT sf_user_id, case_id FROM petition_runs WHERE id=$1', [String(runId || '')]);
  if (!r || r.sf_user_id === s.sf_user_id) return false;
  if (!/^[a-zA-Z0-9]{15,18}$/.test(r.case_id || '')) return false;
  const seen = await sf.query(`SELECT Id FROM Case WHERE Id = '${r.case_id}'`, 1);
  return seen.length > 0;
}

// a run to read or change: the owner's, or any for an admin
async function row(userId, id, all) {
  const { rows } = all
    ? await pool.query('SELECT * FROM petition_runs WHERE id=$1', [String(id)])
    : await pool.query('SELECT * FROM petition_runs WHERE id=$1 AND sf_user_id=$2', [String(id), userId]);
  if (!rows[0]) throw new NotFoundRun('הריצה לא נמצאה');
  return openRow(rows[0]);
}
const docOf = (r) => {
  const doc = JSON.parse(r.doc || 'null');
  if (!doc) {
    if (r.status === 'building') throw new BadRun('העתירה עדיין נבנית');
    if (r.status === 'interrupted' || r.status === 'failed') throw new BadRun('הבנייה לא הסתיימה, ולכן אין מסמך. אפשר לבנות מחדש או לתקן לפי הערות (השלבים שהושלמו נשמרו)');
    throw new BadRun('לריצה זו לא נשמר מסמך (נבנתה לפני שנשמרו מסמכים): יש לבנות את העתירה מחדש');
  }
  return doc;
};
export class BadRun extends Error {}

async function saveDoc(id, doc, status) {
  await pool.query('UPDATE petition_runs SET doc=$2, text=$3, status=COALESCE($4, status), updated_at=now() WHERE id=$1',
    [id, seal(JSON.stringify(doc)), seal(docText(doc)), status || null]);
}

// The user's edited document from the app (it parses the page back into blocks): a draft again until marked final
export async function setDoc(userId, id, doc, { all = false } = {}) {
  const r = await row(userId, id, all);
  const old = docOf(r);
  if (!Array.isArray(doc?.blocks) || !doc.cover) throw new BadRun('מסמך לא תקין');
  // the cover, signature and affidavit as edited; annexes keep their sources (the page only carries their titles)
  const annexes = (doc.annexes || old.annexes).map((a) => ({ ...(old.annexes.find((o) => o.id === a.id) || {}), ...a }));
  const next = { ...old, ...doc, annexes };
  await saveDoc(r.id, next, 'draft');
  return { id: r.id, status: 'draft', text: bodyText(next) };
}

// Edits by paragraph number or by text (MCP petition_edit): see petdoc.applyEdits
export async function edit(userId, id, edits, { all = false } = {}) {
  const r = await row(userId, id, all);
  const { doc, applied, errors } = applyEdits(docOf(r), edits);
  if (applied.length) await saveDoc(r.id, doc, 'draft');
  return { id: r.id, status: applied.length ? 'draft' : r.status, applied, errors, text: bodyText(doc) };
}

// Final: annexes numbered by their first mention, every reference rewritten, new {נספח: …} added
export async function finalize(userId, id, { all = false } = {}) {
  const r = await row(userId, id, all);
  const { doc, warnings } = renumber(docOf(r));
  await saveDoc(r.id, doc, 'final');
  return { id: r.id, status: 'final', annexes: doc.annexes.map((a, i) => ({ letter: `${hebNum(i + 1)}'`, ...a })), warnings, text: bodyText(doc) };
}

// The annexes' titles and sources (and new annexes, appended): the order stays the one the text sets
const SOURCE_TYPES = new Set(['request', 'correspondence', 'email', 'file', 'none']);
export async function setAnnexes(userId, id, list, { all = false } = {}) {
  const r = await row(userId, id, all);
  const doc = docOf(r);
  const clean = (a) => {
    const src = a?.source || {};
    const type = SOURCE_TYPES.has(src.type) ? src.type : 'none';
    const sid = (v) => (/^[a-zA-Z0-9]{15,18}$/.test(String(v || '')) ? String(v) : null);
    return { title: String(a?.title || '').slice(0, 300).trim(),
      source: type === 'email' ? { type, emailId: sid(src.emailId) }
        : type === 'file' ? { type, kind: src.kind === 'att' ? 'att' : 'cv', fileId: sid(src.fileId), name: String(src.name || '').slice(0, 200) } : { type } };
  };
  let made = doc.annexes.reduce((m, a) => Math.max(m, Number(String(a.id).replace(/\D/g, '')) || 0), 0);
  for (const a of list || []) {
    const c = clean(a);
    const have = a?.id && doc.annexes.find((x) => x.id === a.id);
    if (a?.remove && have) doc.annexes = doc.annexes.filter((x) => x.id !== a.id);
    else if (have) Object.assign(have, c.title ? c : { source: c.source });
    else if (c.title) doc.annexes.push({ id: `a${++made}`, ...c });
  }
  // a final document stays final: an annex added here is listed after the mentioned ones (renumber warns if unmentioned)
  const out = r.status === 'final' ? renumber(doc) : { doc, warnings: [] };
  await saveDoc(r.id, out.doc, null);
  return { id: r.id, status: r.status, annexes: out.doc.annexes.map((a, i) => ({ letter: `${hebNum(i + 1)}'`, ...a })), warnings: out.warnings };
}

// the body with its paragraph numbers, and annex i's letter, for MCP
export const bodyOf = (doc) => bodyText(doc);
export const letter = (i) => `${hebNum(i + 1)}'`;

// The annexes of a final petition as one PDF (annexes.js), read from Salesforce as the signed-in user
export async function annexPdf(userId, sf, data, id, { all = false } = {}) {
  const r = await row(userId, id, all);
  if (r.status !== 'final') throw new BadRun('יש לסמן את העתירה כסופית לפני יצירת הנספחים');
  const doc = docOf(r);
  if (!doc.annexes.length) throw new BadRun('אין נספחים בעתירה');
  const bytes = await annexLib.bundle(await annexLib.gather(sf, data, r.case_id, doc), { caseNumber: r.case_number });
  return { bytes, name: `נספחים ${r.case_number || ''}.pdf`.replace(/\s+\./, '.') };
}

// an admin (ai.isAdmin) sees every user's runs, to review the generator; anyone else only their own
export async function runs(userId, limit = 20, { all = false } = {}) {
  const n = Math.min(Math.max(Number(limit) || 20, 1), 100);
  const { rows } = all
    ? await pool.query('SELECT id, sf_user_id, case_id, case_number, kind, model, stages, created_at FROM petition_runs ORDER BY created_at DESC LIMIT $1', [n])
    : await pool.query(`SELECT id, sf_user_id, case_id, case_number, kind, model, stages, created_at FROM petition_runs
    WHERE sf_user_id=$1 ORDER BY created_at DESC LIMIT $2`, [userId, n]);
  return rows.map(openRow).map((r) => ({ id: r.id, user: r.sf_user_id, caseId: r.case_id, caseNumber: r.case_number, kind: r.kind, model: r.model, createdAt: r.created_at,
    stages: JSON.parse(r.stages).map((s) => `${s.key}=${s.status}${s.error ? ` (${s.error.slice(0, 80)})` : ''}`),
    spend: cost.total(JSON.parse(r.stages)) }));
}

// one run of the user's: the petition text, warnings and each stage (prompts only on request: they are long)
export async function run(userId, id, { prompts = false, all = false, doc = false } = {}) {
  const r = await row(userId, id, all);
  const d = JSON.parse(r.doc || 'null');
  return { id: r.id, caseId: r.case_id, caseNumber: r.case_number, kind: r.kind, model: r.model, createdAt: r.created_at,
    status: r.status || 'draft', updatedAt: r.updated_at || null,
    warnings: JSON.parse(r.warnings || '[]'), text: r.text, spend: cost.total(JSON.parse(r.stages)),
    // the body with its paragraph numbers and **bold** / [[to fill in]] markup, the form petition_edit takes
    body: d ? bodyText(d) : null,
    annexes: d ? d.annexes.map((a, i) => ({ letter: `${hebNum(i + 1)}'`, ...a })) : [],
    ...(doc && d ? { doc: d } : {}),
    stages: JSON.parse(r.stages).map(({ prompt, ...s }) => (prompts ? { ...s, prompt } : s)) };
}
export class NotFoundRun extends Error {}

// What the form needs before drafting: no guide or model calls
export async function summary(sf, data, caseId, opts = {}) {
  const ctx = await context(sf, data, caseId, opts);
  return {
    caseId: ctx.case.Id, caseNumber: ctx.case.CaseNumber, subject: ctx.case.Subject, classification: ctx.classification,
    kinds: Object.entries(KINDS).map(([key, label]) => ({ key, label })), court: ctx.court,
    courtOptions: Object.entries(COURTS).map(([key, v]) => ({ key, ...v })), sections: ctx.sections,
    authority: ctx.authority ? { id: ctx.authority.Id, name: ctx.authority.Name, address: ctx.authority.BillingStreet, via: ctx.authority.via } : null,
    commissioners: ctx.commissioners.map((x) => ({ name: x.Name, title: x.Title })), timeline: ctx.timeline, candidates: ctx.candidates,
    decisions: forPage(ctx.decisions), decisionDate: ctx.decisionDate,
    guide: guide.configured(), llm: !!(await ai.active()),
  };
}

// A draft can take minutes (the model at high effort), longer than a request should stay open: it runs as a job the
// browser polls. Jobs are per user, in memory, and dropped an hour after they finish.
const jobs = new Map();
export function start(userId, fn) {
  const id = randomUUID();
  const j = { userId, status: 'running', startedAt: Date.now() };
  jobs.set(id, j);
  fn(j).then((result) => Object.assign(j, { status: 'done', result }), (e) => {
    console.error('[petition] job failed:', e.message);
    Object.assign(j, { status: 'error', error: e.message });
  })
    .finally(() => setTimeout(() => jobs.delete(id), 3600_000).unref());
  return id;
}
function busy(userId) {
  for (const j of jobs.values()) if (j.userId === userId && j.status === 'running') return true;
  return false;
}
export function job(userId, id) {
  const j = jobs.get(id);
  if (!j || j.userId !== userId) return null;
  // while it runs, the stages without their prompts and outputs (those come with the finished draft)
  const stages = (j.stages || []).map(({ prompt: _p, output: _o, ...x }) => x);
  return { status: j.status, seconds: Math.round((Date.now() - j.startedAt) / 1000), stages, draft: j.result, error: j.error, runId: j.runId || null };
}

// Resolve ids to the guide's text, check every prose field for citations the guide did not return.
export function assemble(ctx, kind, court, mat, body, meta = {}) {
  const byId = new Map(mat.items.map((i) => [i.id, i]));
  const unknown = [];
  const ref = (id) => {
    const it = byId.get(id);
    if (!it) unknown.push(id);
    return it;
  };
  // An id the model wrote into its own prose ("כפי שנקבע בE3") means nothing to a court: it becomes the case's title
  // from the guide ("כפי שנקבע בעניין 159 שעות לחשיפת יומן"); an unknown id is dropped
  const titleOf = (it) => String(it?.text || '').split(/\s[–—-]\s/)[0].replace(/[.,]$/, '').slice(0, 80).trim();
  const named = (s) => String(s || '').replace(/(^|[\s("'״-])([ובלכשמ]{0,2})-?([ER]\d{1,3})(?!\d)/g, (m, pre, prefix, id) => {
    const it = byId.get(id);
    if (!it || it.kind !== 'example') return `${pre}${prefix}עניין זה`;
    return `${pre}${prefix}עניין ${titleOf(it)}`;
  }).replace(/\s{2,}/g, ' ');
  const tests = (body.tests || []).map((t) => ({
    title: named(t.title), heading: t.heading || null, rule: named(t.rule),
    application: (Array.isArray(t.application) ? t.application : [t.application]).map((x) => named(String(x || '').trim())).filter(Boolean),
    // a rule is an R item; a decided case named as a rule is printed once, among the examples
    rules: (t.ruleRefs || []).map(ref).filter((i) => i && i.kind === 'rule'),
    examples: (t.examples || []).map((e) => ({ point: named(e.point), role: e.role || null, item: ref(e.ref) }))
      .filter((e, i, all) => e.item && all.findIndex((x) => x.item?.id === e.item.id) === i),
  }));
  const prose = [...(body.facts || []), body.issue, ...tests.flatMap((t) => [t.title, t.rule, ...t.application, ...t.examples.map((e) => e.point)]),
    ...(body.remedies || []), ...(body.balance || []), ...(body.interest || [])].join('\n');
  const stray = strayCitations(prose, mat.allowed);
  const warnings = [...(body.warnings || [])];
  // the list of what was not delivered is the factual heart of a petition on no answer, and the model built it
  if ((body.items || []).some((x) => x?.item && x.delivered !== 'full')) {
    warnings.push('רשימת פרטי המידע שטרם נמסרו נבנתה בידי המודל מתוך הבקשה ומעני הרשות: יש לבדוק כל פריט מול הצרופות שנמסרו בפועל.');
  }
  if (stray.length) warnings.unshift(`בטקסט מופיעים ציטוטים שלא הגיעו מהמדריך ויש למחוק או לאמת: ${[...new Set(stray)].join('; ')}`);
  if (unknown.length) warnings.unshift(`המודל הפנה למזהים שאינם בחומר המדריך (הושמטו): ${[...new Set(unknown)].join(', ')}`);
  if (mat.error) warnings.unshift(`חומר מהמדריך לא נטען: ${mat.error}`);
  if (meta.llmError) warnings.unshift(`ניסוח אוטומטי נכשל: ${meta.llmError}`);
  const ap = ctx.case.Approve_d__c;
  if (ap && ctx.decisionDate && ctx.decisionDate !== ap && Math.abs(new Date(ctx.decisionDate) - new Date(ap)) > 3 * 864e5) {
    warnings.unshift(`תאריך ההחלטה בתיק (${ap.split('-').reverse().join('.')}) שונה מתאריך מייל ההחלטה (${ctx.decisionDate.split('-').reverse().join('.')}). בטיוטה נלקח תאריך המייל.`);
  }
  if (ctx.candidates.length > 1) warnings.unshift(`הבקשה נשלחה ל-${ctx.candidates.length} רשויות: העובדות כוללות רק את פניותינו ואת מענה ${ctx.authority?.Name || 'הרשות שנבחרה'}. יש לוודא שלא נשמט מענה שנשלח מכתובת אחרת.`);
  if (!ctx.authority) warnings.unshift('לא זוהתה הרשות: אין חשבון בתיק ואין איש קשר שתואם לנמען הבקשה.');
  else if (ctx.authority.via !== 'case') warnings.unshift(`הרשות זוהתה לפי ${ctx.authority.via === 'recipient' ? 'כתובת הנמען' : 'הדומיין של הנמען'} (${ctx.authority.Name}): יש לאמת.`);
  if (!court.key) warnings.unshift('לא זוהה בית המשפט: יש לבחור מחוז.');
  else if (!court.sure) warnings.unshift(`בית המשפט נבחר לפי ${court.sourceLabel}${court.place ? ` (${court.place})` : ''}${court.note ? `. ${court.note}` : ''}: יש לאמת.`);
  if (kind === 'no-answer' && ctx.classification.early) warnings.unshift(ctx.classification.reason);
  const c = ctx.case;
  return {
    kind, kindLabel: KINDS[kind], generated: !!meta.generated, model: meta.generated ? meta.model || null : null,
    caseId: c.Id, caseNumber: c.CaseNumber, subject: c.Subject, url: ctx.url,
    court, courtOptions: Object.entries(COURTS).map(([key, v]) => ({ key, ...v })),
    authority: ctx.authority ? { id: ctx.authority.Id, name: ctx.authority.Name, type: ctx.authority.Type, address: ctx.authority.BillingStreet, via: ctx.authority.via } : null,
    commissioners: ctx.commissioners.map((x) => ({ name: x.Name, title: x.Title, email: x.Email })),
    authorityRef: c.Authority_Ref__c || null, timeline: ctx.timeline, decisionDate: ctx.decisionDate, decisions: forPage(ctx.decisions), classification: ctx.classification,
    sections: ctx.chosenSections, suggestedSections: ctx.sections, messages: ctx.messages.map(({ body: _b, ...m }) => m),
    facts: body.facts || [], issue: body.issue || '', tests, remedies: body.remedies || [], warnings,
    answered: !!body.answered, items: (body.items || []).filter((x) => x?.item),
    interest: (body.interest || []).map((x) => named(String(x || '').trim())).filter(Boolean),
    balance: (body.balance || []).filter(Boolean), balanceSaid: ctx.balanceSaid || null,
    sources: [...new Set(mat.items.map((i) => i.chapterUrl).filter(Boolean))],
  };
}
