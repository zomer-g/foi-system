// The authority's decisions in a request's family: which emails are decisions, their dates, and the refusal grounds,
// read from the email text and from the attached letters (a decision is usually a PDF: "החלטה משלימה 2015-21-0750.pdf").
// The request's own Approve_d__c is not trusted alone: on old requests it holds the date the mail was forwarded into
// Salesforce (00001128: 20.3.2022, while the decisions came on 14.7 and 2.11.2022).

const MAX_FILES = 6;
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_TEXT = 15000;

// Did the decision weigh the interests (section 10) or consider partial disclosure (section 11)? The words it would use
// to say so; returns the first phrase found in the letters or mails, or null.
const BALANCE_RE = /סעיף\s*1[01](?!\d)|איזון|לאזן|האינטרס\s+הציבורי|אינטרס\s+ציבורי|מסירה\s+חלקית|באופן\s+חלקי|השמטת|השחרה|פרפרזה|הפרדה\s+בין/;
export function balanceIn(texts = []) {
  for (const t of texts) {
    const m = BALANCE_RE.exec(String(t || ''));
    if (m) return String(t).slice(Math.max(0, m.index - 80), m.index + 120).replace(/\s+/g, ' ').trim();
  }
  return null;
}

// decisions as the page sees them: without the letters' text
export const forPage = (decisions = []) => decisions.map(({ body: _b, ...d }) => ({ ...d, files: d.files.map(({ text: _t, ...f }) => f) }));

// statute clauses named in a decision letter: "סעיף 9(ב)(4)", "סעיפים 9(א)(3) ו-9(ב)(6)", "ס' 14(ד)", "לפיסעיף9(ב)(4)"
const CLAUSE_RE = /(?:סעיפים|סעיף|ס['׳])\s*((?:\d{1,2}[א-ת]?\s*(?:\([א-ת0-9]{1,3}\)\s*){1,3}(?:\s*(?:,|ו-?|וכן)\s*)?)+)/g;
const ONE_RE = /\d{1,2}[א-ת]?\s*(?:\([א-ת0-9]{1,3}\)\s*){1,3}/g;
export function findSections(text) {
  const out = new Set();
  const t = String(text || '');
  for (const m of t.matchAll(CLAUSE_RE)) {
    // a section of another enactment ("סעיף 9(2)(ב) לפקודת מס הכנסה", quoted back from our own request letter)
    if (/^\s*(ל|של\s+)(פקודת|תקנות|תקנה)/.test(t.slice(m.index + m[0].length, m.index + m[0].length + 20))) continue;
    for (const one of m[1].matchAll(ONE_RE)) {
      const ref = one[0].replace(/\s+/g, '');
      // the refusal grounds: 8(n), 9(א|ב)(…) and 14(…); 7 is timing and 17 the petition itself
      if (/^(8\(\d|9\([אב]\)|14\()/.test(ref)) out.add(ref);
    }
  }
  return [...out];
}

const DECISION_TYPE = 'החלטה או מענה';

// emails: the family's EmailMessages (Id, Subject, FromAddress, MessageDate, ParentId); family: its Cases (Id,
// HTL_Email_Type__c); fromAuthority(address) says whether a sender is the authority. A decision is the authority's own
// mail (not a reply to our reply) whose subject says "החלטה", or any of its mail on a reply Case typed as a decision.
export function decisionEmails(emails = [], family = [], fromAuthority = () => true, authorityRef = null) {
  const typed = new Set(family.filter((f) => f.HTL_Email_Type__c === DECISION_TYPE).map((f) => f.Id));
  // a reply ("RE: החלטה מעודכנת") is a decision only when it carries a letter; otherwise it is talk about one
  // A reply Case typed as a decision (by the router or by hand) is one, letter or not: many decisions are the mail itself
  let out = emails.filter((e) => fromAuthority(e.FromAddress) && (typed.has(e.ParentId)
    || (/החלטה/.test(e.Subject || '') && (!/^\s*re\s*:/i.test(e.Subject || '') || e.HasAttachment))));
  // a Case can hold mail about another request: keep the decisions under the request's own reference number (the
  // Case's, or else the one most of the correspondence's subjects carry)
  const ref = authorityRef || mainRef(emails);
  if (ref) {
    const own = out.filter((e) => (e.Subject || '').includes(ref));
    if (own.length) out = own;
  }
  return out.sort((a, b) => String(a.MessageDate).localeCompare(String(b.MessageDate)));
}

// the reference number most subjects carry ("סימוכין 2015-21-0750", "תיק מס' 1234/22"), when one clearly leads
export function mainRef(emails = []) {
  const count = new Map();
  for (const e of emails) {
    for (const m of String(e.Subject || '').matchAll(/(?:סימוכין|אסמכתא|תיק(?: מס['׳]?)?|מספרנו)\s*:?\s*([\d][\d\-/]{4,}\d)/g)) count.set(m[1], (count.get(m[1]) || 0) + 1);
  }
  const [first, second] = [...count.entries()].sort((a, b) => b[1] - a[1]);
  return first && first[1] >= 2 && (!second || first[1] > second[1]) ? first[0] : null;
}

// the decision the petition is about: the last one that came with a letter, else the last one
export const lastDecision = (decisions) => [...decisions].reverse().find((d) => d.files.length) || decisions.at(-1);

// a decision that says it is partial
export const partial = (decisions) => decisions.some((d) => /חלקית/.test(d.subject || ''));

export async function pdfText(bytes) {
  const { extractText, getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const { text } = await extractText(pdf, { mergePages: true });
  return text;
}

const day = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });

// Read the decisions: their PDFs (as the signed-in user) and the sections in them. bodies: email id → text, if known.
export async function readDecisions(sf, picked, bodies = new Map(), { text = pdfText } = {}) {
  if (!picked.length) return [];
  const ids = picked.map((e) => `'${e.Id}'`).join(',');
  const links = await sf.query(`SELECT LinkedEntityId, ContentDocument.Title, ContentDocument.FileExtension, ContentDocument.ContentSize,
    ContentDocument.LatestPublishedVersionId FROM ContentDocumentLink WHERE LinkedEntityId IN (${ids})`, 100);
  const pdfs = links.filter((l) => /^pdf$/i.test(l.ContentDocument?.FileExtension || '') && (l.ContentDocument?.ContentSize || 0) <= MAX_BYTES)
    .slice(-MAX_FILES);
  const files = new Map();
  await Promise.all(pdfs.map(async (l) => {
    let sections = [];
    let body = '';
    let error = null;
    try {
      const res = await sf.request('GET', `/sobjects/ContentVersion/${l.ContentDocument.LatestPublishedVersionId}/VersionData`, undefined, { raw: true });
      body = String(await text(Buffer.from(await res.arrayBuffer())) || '');
      sections = findSections(body);
    } catch (e) {
      error = e.message;
    }
    const list = files.get(l.LinkedEntityId) || [];
    // the letter's text stays on the server, for the model (the authority's reasoning); the page gets the rest
    list.push({ title: l.ContentDocument.Title, versionId: l.ContentDocument.LatestPublishedVersionId, sections, error, text: body.slice(0, MAX_TEXT) });
    files.set(l.LinkedEntityId, list);
  }));
  return picked.map((e) => {
    const f = files.get(e.Id) || [];
    const sections = [...new Set([...findSections(bodies.get(e.Id)), ...f.flatMap((x) => x.sections)])];
    // the mail's own text: many decisions are written in the mail, with no letter attached
    return { id: e.Id, date: day(e.MessageDate), subject: e.Subject, from: e.FromAddress, files: f, sections,
      body: String(bodies.get(e.Id) || '').slice(0, MAX_TEXT) };
  // a reply whose only attachments are signature images is talk about a decision, not one
  }).filter((d) => !/^\s*(re|fw|fwd)\s*:/i.test(d.subject || '') || d.files.length || d.sections.length);
}
