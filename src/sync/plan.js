// Pure reconciliation: official list + Salesforce snapshot + stored decisions → planned operations.
// Nothing here talks to the network or the database, so a dry run and a live run plan identically.

import { normName, similarity, normText, normPhone, normEmail, firstEmail, splitPersonName } from './normalize.js';

export const PLACEHOLDER_NAME = 'The Octopus RA'; // 5.5k nameless Accounts from a broken 2022 import
export const REVIEW_THRESHOLD = 0.5;
export const SKIP_TYPES = new Set((process.env.SKIP_TYPES ?? 'ועדים מקומיים').split(',').map((t) => t.trim()).filter(Boolean));
// Kinds that are always the top of their tree: never placed under another Account by a shared commissioner.
const TOP_TYPES = new Set(['רשות מקומית', 'משרד ממשלתי']);
const PUBLIC_MAIL = new Set(['gmail.com', 'walla.co.il', 'walla.com', 'bezeqint.net', '012.net.il', 'netvision.net.il',
  'zahav.net.il', 'hotmail.com', 'yahoo.com', '013net.net', 'smile.net.il', 'outlook.com']);
export const COMMISSIONER_TITLE = 'ממונה על חוק חופש המידע';
// Contact.HTL_Contact_Role__c: the authority's current commissioner, and the one it replaced (kept, never deleted)
export const ROLE_COMMISSIONER = 'ממונה על חופש המידע';
export const ROLE_FORMER = 'ממונה לשעבר';

// Account fields fed from the list. `cmp` normalises both sides before comparing.
export const ACCOUNT_FIELDS = [
  { field: 'Name', src: 'name', label: 'שם הרשות', cmp: normName, max: 255 },
  { field: 'Type', src: 'type', label: 'סוג', cmp: normText, max: 255 },
  { field: 'Phone', src: 'phone', label: 'טלפון', cmp: normPhone, max: 40 },
  { field: 'Fax', src: 'fax', label: 'פקס', cmp: normPhone, max: 40 },
  { field: 'BillingStreet', src: 'address', label: 'כתובת למשלוח דואר', cmp: normText, max: 255 },
  { field: 'FOI_Bank_Details__c', src: 'bank', label: 'פרטי חשבון בנק', cmp: normText, max: 2000 },
];

// Local committees appear on the list by settlement name only ("מבטחים"); as an Account that is ambiguous,
// so new ones are named "ועד מקומי מבטחים". The official name stays the key in match_decisions.
export function accountNameFor(r) {
  const name = normText(r.name);
  if (r.type === 'ועדים מקומיים' && !/^ועד/.test(name)) return `ועד מקומי ${name}`;
  return name;
}

const fieldValue = (def, r) => (def.field === 'Name' ? accountNameFor(r) : normText(r[def.src]));
const exactFor = (byNorm, norm, r) => {
  const alt = normName(accountNameFor(r));
  if (r._qualified) return alt !== normName(r.name) ? byNorm.get(alt) || [] : [];
  const ex = byNorm.get(norm) || [];
  return ex.length ? ex : byNorm.get(alt) || [];
};

// The list sometimes has one name for two bodies of different kinds (e.g. "גבעולים" as a local committee and as a
// municipal company). The row whose kind matches the existing Account keeps the plain key; the others get
// "name | kind" and never match the plain name.
function keyRows(list, byNorm) {
  const groups = new Map();
  for (const r of list) {
    const norm = normName(r.name);
    if (!groups.has(norm)) groups.set(norm, []);
    groups.get(norm).push(r);
  }
  const out = [];
  for (const [norm, rows] of groups) {
    const types = new Set(rows.map((r) => r.type));
    if (rows.length === 1 || types.size === 1) { for (const r of rows) out.push({ ...r, _key: norm }); continue; }
    const accType = (byNorm.get(norm) || [])[0]?.Type;
    const primary = rows.find((r) => r.type === accType) || rows[0];
    for (const r of rows) out.push(r === primary ? { ...r, _key: norm } : { ...r, _key: `${norm} | ${r.type}`, _qualified: true });
  }
  return out;
}

const isBlank = (v) => v == null || String(v).trim() === '';

function fits(def, value) {
  return String(value).length <= def.max;
}

function contactLabel(c) {
  return [normText(c.Name), c.Email ? `<${c.Email}>` : ''].filter(Boolean).join(' ');
}

function listCommissioner(r) {
  const name = normText(r.commissioner);
  const email = firstEmail(r.email);
  if (!name && !email) return null;
  if (/^(לא ידוע|אין|-+)$/.test(name) && !email) return null;
  return { name, email, phone: normText(r.phone) };
}

/**
 * A replaced commissioner: no longer a recipient (FoiCommissioner__c, "NOT a commissioner"), marked former, with the date
 * (Israel) and the commissioner that took its place when there is one. The Contact stays on the Account and on its Cases.
 */
export function retireFields(id, replacedBy, now = new Date()) {
  return { Id: id, FoiCommissioner__c: true, HTL_Contact_Role__c: ROLE_FORMER,
    HTL_Commissioner_Until__c: now.toLocaleDateString('sv-SE', { timeZone: 'Asia/Jerusalem' }), HTL_Replaced_By__c: replacedBy || null };
}

export function newContactFields(accountId, com) {
  const { FirstName, LastName } = splitPersonName(com.name || com.email.split('@')[0]);
  const f = { AccountId: accountId, LastName, Title: COMMISSIONER_TITLE, HTL_Contact_Role__c: ROLE_COMMISSIONER };
  if (FirstName) f.FirstName = FirstName;
  if (com.email) f.Email = com.email;
  if (com.phone && com.phone.length <= 40) f.Phone = com.phone;
  return f;
}

/**
 * @param {object} p
 * @param {Array} p.list            records from source.fetchList()
 * @param {Array} p.accounts        Account records with nested Contacts.records
 * @param {Map}   p.matchDecisions  normName → {action:'link'|'create'|'ignore', account_id}
 * @param {Map}   p.conflictDecisions key → {decision, list_value}
 */
export function buildPlan({ list, accounts, matchDecisions, conflictDecisions }) {
  const byId = new Map(accounts.map((a) => [a.Id, a]));
  const real = accounts.filter((a) => a.Name !== PLACEHOLDER_NAME);
  const byNorm = new Map();
  const emailIdx = new Map();
  for (const a of real) {
    a._norm = normName(a.Name);
    if (!byNorm.has(a._norm)) byNorm.set(a._norm, []);
    byNorm.get(a._norm).push(a);
    for (const c of a.Contacts?.records || []) {
      const e = normEmail(c.Email);
      if (!e) continue;
      if (!emailIdx.has(e)) emailIdx.set(e, new Set());
      emailIdx.get(e).add(a.Id);
    }
  }

  const out = {
    autoLinks: [], review: [], creates: [], accountUpdates: [], contactCreates: [], contactUpdates: [], contactRetires: [],
    conflicts: [], missing: [], unlistedAccounts: [], duplicates: [], ignored: [], skipped: [], noParent: [], sharedCommissioner: [],
    stats: {},
  };
  const claimed = new Map(); // accountId → normName of the list row that claimed it
  const rowAccount = new Map(); // list row → matched Account
  const skippedRows = [];
  const seen = new Set();

  // Pass 1: accounts already taken by a stored link or a unique exact name are not offered as candidates to other rows.
  const rows = keyRows(list, byNorm);
  const taken = new Set();
  for (const r of rows) {
    const norm = r._key;
    const dec = matchDecisions.get(norm);
    if (dec?.action === 'link') taken.add(dec.account_id);
    else if (!dec) { const ex = exactFor(byNorm, norm, r); if (ex.length === 1) taken.add(ex[0].Id); }
  }

  const resolve = (key, listValue) => {
    const d = conflictDecisions.get(key);
    return d && d.list_value === listValue ? d.decision : null;
  };

  // The Account where this commissioner (by email) already is a Contact — a subsidiary, planning committee or unit
  // often shares the commissioner of its parent body. A local committee stands for its regional council.
  // Unique answer only; the duplicate rule would block a second Contact for the same person anyway.
  const sourceAccount = (email, selfId) => {
    if (!email) return null;
    const ids = new Set();
    for (const id of emailIdx.get(email) || []) {
      if (id === selfId) continue;
      const a = byId.get(id);
      const up = SKIP_TYPES.has(a.Type) ? a.ParentId : a.Id;
      if (!up || up === selfId) return null;
      ids.add(up);
    }
    return ids.size === 1 ? byId.get([...ids][0]) || null : null;
  };

  // The commissioner's email is a Contact only on this Account's own local committees (copies from the first run):
  // the Account is the person's real home, so the Contact is created here despite the duplicate rule.
  const onlyOwnCommittees = (email, selfId) => {
    const ids = [...(emailIdx.get(email) || [])].filter((id) => id !== selfId);
    return ids.length > 0 && ids.every((id) => { const a = byId.get(id); return SKIP_TYPES.has(a.Type) && a.ParentId === selfId; });
  };

  // Where a list commissioner goes on an existing Account: under the source authority (Parent), a new Contact,
  // or the shared-commissioner report when the person is on several Accounts.
  // A local authority or a ministry is never put under another body; it is the commissioner's home.
  const placeCommissioner = (account, authority, com, upd, retire) => {
    const top = TOP_TYPES.has(account.Type);
    let src = top ? null : sourceAccount(com.email, account.Id);
    // Replacing an Account's own commissioner moves it only under a local authority or ministry, or its current Parent,
    // never under a sibling company.
    if (src && retire.length && !TOP_TYPES.has(src.Type) && src.Id !== account.ParentId) src = null;
    const elsewhere = [...(emailIdx.get(com.email) || [])].filter((id) => id !== account.Id);
    if (src) {
      setParent(account, authority, src, upd);
      if (retire.length) out.contactRetires.push({ account_id: account.Id, authority, retire });
    } else if (elsewhere.length && !top && !onlyOwnCommittees(com.email, account.Id)) {
      out.sharedCommissioner.push({ authority, account_id: account.Id, email: com.email, accounts: elsewhere.map((id) => byId.get(id)?.Name) });
    } else {
      out.contactCreates.push({ account_id: account.Id, authority, fields: newContactFields(account.Id, com), retire,
        allowDuplicates: elsewhere.length > 0 });
    }
  };

  // Put an existing Account under `parent`: fill a blank Parent, raise a conflict for a different one.
  const setParent = (account, authority, parent, upd) => {
    if (account.ParentId === parent.Id) return;
    const label = `${parent.Name} (${parent.Id})`;
    if (isBlank(account.ParentId)) { upd.set.ParentId = parent.Id; upd.changes.push({ field: 'ParentId', old: null, new: label }); return; }
    const key = `${account.Id}|ParentId`;
    const d = resolve(key, parent.Id);
    if (d === 'take_list') { upd.set.ParentId = parent.Id; upd.changes.push({ field: 'ParentId', old: account.ParentId, new: label, decided: true }); }
    else if (!d) out.conflicts.push({ key, account_id: account.Id, authority, field: 'ParentId', label: 'רשות אם (Parent)',
      sf_value: byId.get(account.ParentId)?.Name ?? account.ParentId, list_value: parent.Id, sf_modified: account.LastModifiedDate });
  };

  for (const r of rows) {
    const norm = r._key;
    if (!norm) continue;
    if (seen.has(norm)) { out.duplicates.push(r.name); continue; }
    seen.add(norm);

    // 1. Which Account is this?
    let account = null;
    const dec = matchDecisions.get(norm);
    if (dec?.action === 'ignore') { out.ignored.push(r.name); continue; }
    // Kinds the service leaves alone (by default local committees): no Account is created and nothing is written,
    // also for committees created before this rule (29.10.2026).
    if (SKIP_TYPES.has(r.type)) { out.skipped.push(r.name); skippedRows.push(r); continue; }
    if (dec?.action === 'link') account = byId.get(dec.account_id) || null;
    if (!account && dec?.action !== 'create') {
      const exact = exactFor(byNorm, norm, r);
      if (exact.length === 1 && !claimed.has(exact[0].Id)) {
        account = exact[0];
        out.autoLinks.push({ norm, source_name: r.name, account_id: account.Id });
      } else {
        // Same name, other kind, and no distinct "ועד מקומי" name to create under → a human decides; never create a twin.
        const twins = r._qualified && accountNameFor(r) === normText(r.name) ? byNorm.get(normName(r.name)) || [] : [];
        if (twins.length) {
          out.review.push({ norm, source_name: r.name, type: r.type, record: r,
            candidates: twins.map((a) => ({ id: a.Id, name: a.Name, type: a.Type, score: 1, why: 'שם זהה, סוג אחר ברשימה' })) });
          continue;
        }
        const cands = candidates(r, norm, real, emailIdx, byId, taken);
        if (exact.length > 1 || cands.length) {
          out.review.push({ norm, source_name: r.name, type: r.type, record: r, candidates: exact.length > 1
            ? exact.map((a) => ({ id: a.Id, name: a.Name, type: a.Type, score: 1, why: 'שם זהה (כפילות)' }))
            : cands });
          continue;
        }
      }
    }

    // 2. New authority → create Account (+ commissioner Contact).
    if (!account) {
      const fields = {};
      for (const def of ACCOUNT_FIELDS) {
        const v = fieldValue(def, r);
        if (v && fits(def, v)) fields[def.field] = v;
      }
      let commissioner = listCommissioner(r);
      const src = commissioner && sourceAccount(commissioner.email, null);
      if (src) { fields.ParentId = src.Id; commissioner = null; }
      out.creates.push({ norm, source_name: r.name, fields, commissioner, parent: src ? src.Name : null });
      continue;
    }
    if (claimed.has(account.Id)) {
      out.review.push({ norm, source_name: r.name, type: r.type, record: r,
        candidates: [{ id: account.Id, name: account.Name, type: account.Type, score: 0, why: `כבר משויך ל"${claimed.get(account.Id)}"` }] });
      continue;
    }
    claimed.set(account.Id, r.name);
    rowAccount.set(r, account);

    // 3. Account field diffs: fill blanks, record conflicts.
    const upd = { account_id: account.Id, authority: r.name, set: {}, changes: [] };
    out.accountUpdates.push(upd);
    const { set, changes } = upd;
    for (const def of ACCOUNT_FIELDS) {
      const listV = fieldValue(def, r);
      if (!listV || !fits(def, listV)) continue;
      const sfV = account[def.field];
      if (isBlank(sfV)) { set[def.field] = listV; changes.push({ field: def.field, old: null, new: listV }); continue; }
      if (def.cmp(sfV) === def.cmp(listV)) continue;
      const key = `${account.Id}|${def.field}`;
      const d = resolve(key, listV);
      if (d === 'take_list') { set[def.field] = listV; changes.push({ field: def.field, old: sfV, new: listV, decided: true }); }
      else if (!d) out.conflicts.push({ key, account_id: account.Id, authority: r.name, field: def.field, label: def.label, sf_value: sfV, list_value: listV, sf_modified: account.LastModifiedDate });
    }

    // 4. Commissioner Contact.
    const com = listCommissioner(r);
    if (!com) continue;
    const active = (account.Contacts?.records || []).filter((c) => c.FoiCommissioner__c !== true);
    const match = active.find((c) => (com.email && normEmail(c.Email) === com.email))
      || active.find((c) => com.name && normName(c.Name) === normName(com.name));
    if (match) {
      const cset = {};
      const cchanges = [];
      if (com.email) {
        if (isBlank(match.Email)) { cset.Email = com.email; cchanges.push({ field: 'Email', old: null, new: com.email }); }
        else if (normEmail(match.Email) !== com.email) {
          const key = `${match.Id}|Email`;
          const d = resolve(key, com.email);
          if (d === 'take_list') { cset.Email = com.email; cchanges.push({ field: 'Email', old: match.Email, new: com.email, decided: true }); }
          else if (!d) out.conflicts.push({ key, account_id: account.Id, contact_id: match.Id, authority: r.name, field: 'Contact.Email', label: `מייל הממונה (${normText(match.Name)})`, sf_value: match.Email, list_value: com.email, sf_modified: match.LastModifiedDate });
        }
      }
      if (com.name && normName(match.Name) !== normName(com.name)) {
        const key = `${match.Id}|Name`;
        const d = resolve(key, com.name);
        if (d === 'take_list') {
          const n = splitPersonName(com.name);
          Object.assign(cset, { FirstName: n.FirstName, LastName: n.LastName });
          cchanges.push({ field: 'Name', old: match.Name, new: com.name, decided: true });
        } else if (!d) out.conflicts.push({ key, account_id: account.Id, contact_id: match.Id, authority: r.name, field: 'Contact.Name', label: 'שם הממונה', sf_value: match.Name, list_value: com.name, sf_modified: match.LastModifiedDate });
      }
      if (com.phone && com.phone.length <= 40 && isBlank(match.Phone)) { cset.Phone = com.phone; cchanges.push({ field: 'Phone', old: null, new: com.phone }); }
      if (isBlank(match.Title)) { cset.Title = COMMISSIONER_TITLE; cchanges.push({ field: 'Title', old: null, new: COMMISSIONER_TITLE }); }
      if (isBlank(match.HTL_Contact_Role__c)) { cset.HTL_Contact_Role__c = ROLE_COMMISSIONER; cchanges.push({ field: 'HTL_Contact_Role__c', old: null, new: ROLE_COMMISSIONER }); }
      if (cchanges.length) out.contactUpdates.push({ contact_id: match.Id, account_id: account.Id, authority: r.name, set: cset, changes: cchanges });
    } else if (!active.length) {
      placeCommissioner(account, r.name, com, upd, []);
    } else {
      const key = `${account.Id}|commissioner`;
      const listV = [com.name, com.email ? `<${com.email}>` : ''].filter(Boolean).join(' ');
      const d = resolve(key, listV);
      if (d === 'take_list' || d === 'take_list_replace') {
        placeCommissioner(account, r.name, com, upd, d === 'take_list_replace' ? active.map((c) => ({ id: c.Id, name: c.Name })) : []);
      } else if (!d) {
        out.conflicts.push({ key, account_id: account.Id, authority: r.name, field: 'commissioner', label: 'ממונה (איש קשר)',
          sf_value: active.map(contactLabel).join('; '), list_value: listV,
          sf_modified: active.map((c) => c.LastModifiedDate).sort().pop() });
      }
    }
  }

  // Local committees under their regional council (Account.ParentId). The list has no such column, so the council is
  // the one regional council on the list sharing the commissioner's email, email domain, phone/fax or bank details.
  // Applies to committee Accounts that already exist (the service creates none); a blank Parent is filled, a different
  // one becomes a conflict.
  const councilRows = [...rowAccount.keys()].filter((r) => /^מועצה אזורית/.test(normText(r.name)));
  const idx = { email: new Map(), domain: new Map(), phone: new Map(), bank: new Map() };
  const put = (kind, key, r) => { if (!key) return; if (!idx[kind].has(key)) idx[kind].set(key, new Set()); idx[kind].get(key).add(r); };
  const domainOf = (e) => (e && !PUBLIC_MAIL.has(e.split('@')[1]) ? e.split('@')[1] : '');
  const longPhone = (v) => { const d = normPhone(v); return d.length >= 8 ? d : ''; };
  const bankKey = (v) => { const t = normName(v); return t.length > 15 ? t : ''; };
  for (const c of councilRows) {
    const e = firstEmail(c.email);
    put('email', e, c); put('domain', domainOf(e), c);
    put('phone', longPhone(c.phone), c); put('phone', longPhone(c.fax), c);
    put('bank', bankKey(c.bank), c);
  }
  for (const r of skippedRows) {
    if (r.type !== 'ועדים מקומיים') continue;
    const d = matchDecisions.get(r._key);
    const child = (d?.action === 'link' && byId.get(d.account_id)) || (byNorm.get(normName(accountNameFor(r))) || [])[0];
    if (!child) continue;
    const e = firstEmail(r.email);
    let council = null;
    for (const [kind, key] of [['email', e], ['domain', domainOf(e)], ['phone', longPhone(r.phone)], ['phone', longPhone(r.fax)], ['bank', bankKey(r.bank)]]) {
      const hit = key && idx[kind].get(key);
      if (hit?.size === 1) { council = [...hit][0]; break; }
    }
    if (!council) { out.noParent.push(r.name); continue; }
    const parent = rowAccount.get(council);
    if (child.ParentId === parent.Id) continue;
    if (isBlank(child.ParentId)) {
      out.accountUpdates.push({ account_id: child.Id, authority: r.name, set: { ParentId: parent.Id },
        changes: [{ field: 'ParentId', old: null, new: `${parent.Name} (${parent.Id})` }] });
      continue;
    }
    const key = `${child.Id}|ParentId`;
    const d2 = resolve(key, parent.Id);
    if (d2 === 'take_list') {
      out.accountUpdates.push({ account_id: child.Id, authority: r.name, set: { ParentId: parent.Id },
        changes: [{ field: 'ParentId', old: child.ParentId, new: `${parent.Name} (${parent.Id})`, decided: true }] });
    } else if (!d2) {
      out.conflicts.push({ key, account_id: child.Id, authority: r.name, field: 'ParentId', label: 'מועצה אזורית (Parent)',
        sf_value: byId.get(child.ParentId)?.Name ?? child.ParentId, list_value: parent.Id, sf_modified: child.LastModifiedDate });
    }
  }

  out.accountUpdates = out.accountUpdates.filter((u) => u.changes.length);

  // Authorities we once linked that are no longer on the list → report only.
  for (const [norm, d] of matchDecisions) {
    if (d.action === 'link' && !seen.has(norm)) {
      const a = byId.get(d.account_id);
      out.missing.push({ norm, source_name: d.source_name, account_id: d.account_id, account_name: a?.Name ?? '(לא נמצא)' });
    }
  }
  const linkedIds = new Set([...claimed.keys()]);
  for (const a of real) if (!linkedIds.has(a.Id) && !SKIP_TYPES.has(a.Type)) out.unlistedAccounts.push({ id: a.Id, name: a.Name, type: a.Type });

  out.stats = {
    list_rows: list.length,
    accounts_total: accounts.length,
    accounts_placeholder: accounts.length - real.length,
    matched: claimed.size,
    auto_links: out.autoLinks.length,
    review: out.review.length,
    creates: out.creates.length,
    account_updates: out.accountUpdates.length,
    contact_creates: out.contactCreates.length,
    contact_updates: out.contactUpdates.length,
    conflicts: out.conflicts.length,
    missing: out.missing.length,
    unlisted_accounts: out.unlistedAccounts.length,
    duplicates: out.duplicates.length,
    ignored: out.ignored.length,
    skipped_types: out.skipped.length,
    committees_without_council: out.noParent.length,
    shared_commissioner_unresolved: out.sharedCommissioner.length,
    contact_retires: out.contactRetires.reduce((n, c) => n + c.retire.length, 0),
  };
  return out;
}

function candidates(r, norm, real, emailIdx, byId, taken) {
  const scores = new Map();
  const add = (a, score, why) => {
    const cur = scores.get(a.Id);
    if (!cur || cur.score < score) scores.set(a.Id, { id: a.Id, name: a.Name, type: a.Type, score: Math.round(score * 100) / 100, why });
  };
  for (const a of real) {
    if (taken.has(a.Id)) continue;
    let s = similarity(norm, a._norm);
    if (s < 0.35) continue;
    if (a.Type && r.type && a.Type !== r.type) s -= 0.15;
    if (s >= REVIEW_THRESHOLD) add(a, s, 'שם דומה');
  }
  const email = firstEmail(r.email);
  // A shared commissioner email only hints at the same body when the kinds agree
  // (local committees share their regional council's commissioner).
  for (const id of emailIdx.get(email) || []) {
    const a = byId.get(id);
    if (taken.has(id) || (a.Type && r.type && a.Type !== r.type)) continue;
    add(a, 0.85, 'אותו מייל ממונה');
  }
  return [...scores.values()].sort((x, y) => y.score - x.score).slice(0, 5);
}
