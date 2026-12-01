// Reads an authority's fee account (Account.FOI_Bank_Details__c, free Hebrew text such as "בנק לאומי, סניף 123,
// חשבון 12345/67") into its bank, branch and account numbers, for the copy buttons. Pure: no DOM, tested in node.
// A number the text does not hold is null; the bank number may come from the bank's name (Israeli bank codes).
// The page shows what was read next to the original text, so a misread is visible before it is pasted anywhere.

// most specific first: "הבינלאומי" contains "לאומי", "פועלי אגודת ישראל" is not "הפועלים"
const BANK_CODES = [
  [/פועלי אגודת ישראל|פאג"?י/, '52'],
  [/בינלאומי/, '31'],
  [/מרכנתיל/, '17'],
  [/דיסקונט/, '11'],
  [/לאומי/, '10'],
  [/פועלים/, '12'],
  [/מזרחי/, '20'],
  [/אוצר החייל/, '14'],
  [/איגוד|אגוד/, '13'],
  [/הדואר/, '09'],
  [/דקסיה/, '68'],
  [/ערבי ישראל|בנק ערבי/, '34'],
  [/יו ?בנק|בנק יו\b/, '26'],
  [/מסד/, '46'],
  [/ירושלים/, '54'],
  [/יהב/, '04'],
];
const NAMES = 'בנק|הפועלים|פועלים|לאומי|מזרחי טפחות|מזרחי|דיסקונט|מרכנתיל|איגוד|אגוד|הבינלאומי|בינלאומי|אוצר החייל|הדואר';

const NUM = String.raw`(\d[\d/\- ]*\d|\d)`;
const GAP = String.raw`\s*[:\-,]?[\s‏]*`;
const ACCOUNT_WORDS = `מספר חשבון|מס'? החשבון|מס'? חשבון|מס\\. חשבון|חשבון מס'?|חשבון מספר|מ"ח|מ\\.ח|מס'? ח-ן|מס\\. ח-ן|ח-ן|ח"ן|ח\\.ן|חש'|(?<=\\s|^)חן|מס'? חשבון בנק|מס חשבון בנק`;
const digits = (s) => (s ? s.replace(/\D/g, '') : null);

function first(text, patterns) {
  for (const re of patterns) {
    const m = re.exec(text);
    if (m) return m[1];
  }
  return null;
}

export function parseBank(text) {
  const t = String(text || '').replace(/[–—]/g, '-').replace(/‏/g, '');
  if (!t.trim()) return null;
  // "10-902-44660078": bank, branch and account in one
  const joined = /(?:^|[^\d])(\d{1,2})-(\d{3})-(\d{4,})(?!\d)/.exec(t);
  let account = first(t, [new RegExp(`(?:${ACCOUNT_WORDS})${GAP}${NUM}`), new RegExp(`חשבון${GAP}${NUM}`)]);
  let branch = first(t, [/(?:מספר סניף|מס'? סניף)\s*[:\-]?\s*(\d{1,4})(?!\d)/, /סניף(?:(?!בנק|חשבון|ח-ן)\D){0,25}?(\d{1,4})(?!\d)/]);
  let bank = first(t, [
    /(?:מספר בנק|מס'? בנק|בנק מספר|בנק מס'?)\s*[:\-]?\s*(\d{1,2})(?!\d)/,
    new RegExp(`(?:${NAMES})\\s*[-:]?\\s*\\(\\s*(\\d{1,2})\\s*\\)`),
    new RegExp(`(?:${NAMES})\\s*[-:]?\\s*(\\d{1,2})(?=[\\s,;.]|$)`),
    new RegExp(`\\(\\s*(\\d{1,2})\\s*\\)\\s*בנק`),
    /בנק [^\d,]{2,20}?\s*:\s*(\d{1,2})(?!\d)/,
  ]);
  if (joined && !account) [bank, branch, account] = [bank || joined[1], branch || joined[2], joined[3]];
  let bankFromName = false;
  if (!bank) {
    const hit = BANK_CODES.find(([re]) => re.test(t));
    if (hit) { bank = hit[1]; bankFromName = true; }
  }
  const out = { bank: digits(bank), bankFromName, branch: digits(branch), account: digits(account), accountAsWritten: account ? account.trim() : null };
  return out.bank || out.branch || out.account ? out : null;
}
