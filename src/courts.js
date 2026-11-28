// Which district court hears an FOI petition (עתירה מנהלית): the district court of the district where the authority
// sits, sitting as a court for administrative matters. The org has no structured address: BillingCity is empty and
// BillingStreet holds the commissioners list's free-text mailing address ("רח' הנביאים 37, ת.ד. 1114, ירושלים 9101001").
// So the locality is found by name inside the address, then in the authority's name ("עיריית חיפה"), then in the parent's.
// The table follows the districts of the district courts; Judea and Samaria go to Jerusalem. The user can always override.

export const COURTS = {
  jerusalem: { district: 'ירושלים', court: 'בית המשפט המחוזי בירושלים בשבתו כבית משפט לעניינים מנהליים' },
  telaviv: { district: 'תל אביב', court: 'בית המשפט המחוזי בתל אביב-יפו בשבתו כבית משפט לעניינים מנהליים' },
  center: { district: 'מרכז', court: 'בית המשפט המחוזי מרכז-לוד בשבתו כבית משפט לעניינים מנהליים' },
  haifa: { district: 'חיפה', court: 'בית המשפט המחוזי בחיפה בשבתו כבית משפט לעניינים מנהליים' },
  north: { district: 'צפון', court: 'בית המשפט המחוזי בנצרת בשבתו כבית משפט לעניינים מנהליים' },
  south: { district: 'דרום', court: 'בית המשפט המחוזי בבאר שבע בשבתו כבית משפט לעניינים מנהליים' },
};

// localities (cities, local and regional councils, and places that show up in mailing addresses), by district
const PLACES = {
  jerusalem: `ירושלים, בית שמש, מבשרת ציון, אבו גוש, קרית יערים, טלזסטון, מטה יהודה, צור הדסה, מוצא עילית, הר הצופים, גבעת רם,
    עין כרם, תלפיות, גילה, רמות, פסגת זאב, בית הכרם, קרית היובל, הר חוצבים, כפר עציון, בית זית, צובה, קרית ענבים, נווה אילן,
    מעלה אדומים, מודיעין עילית, ביתר עילית, אריאל, אפרת, גבעת זאב, אורנית, אלקנה, קרני שומרון, קדומים, עמנואל, קרית ארבע,
    בית אל, אלפי מנשה, הר אדר, מטה בנימין, מועצה אזורית שומרון, גוש עציון, הר חברון, מגילות, בקעת הירדן, מעלה אפרים, כוכב יעקב,
    עפרה, שילה, ברקן, יקיר, אלון שבות, תקוע, פסגות, כפר אדומים, ענתות, עלמון, בית אריה, עלי, טלמון, נוקדים, קרית נטפים,
    מגילות ים המלח, ערבות הירדן, כרמי צור, גינות שומרון, ד נ צפון יהודה, הר טוב`,
  telaviv: `תל אביב יפו, תל אביב, תא, יפו, רמת אביב, רמת גן, גבעתיים, בני ברק, חולון, בת ים, הרצליה, הרצליה פיתוח, רמת השרון,
    קרית אונו, אור יהודה, מועצה מקומית אזור, כפר שמריהו, גני תקווה, רמת החייל, נווה צדק, קרית שאול, מקווה ישראל`,
  center: `פתח תקווה, פתח תקוה, ראשון לציון, רחובות, נס ציונה, לוד, רמלה, מודיעין מכבים רעות, מודיעין, כפר סבא, רעננה,
    הוד השרון, נתניה, ראש העין, יבנה, גן יבנה, קרית עקרון, גדרה, שוהם, אלעד, יהוד מונוסון, יהוד, כפר יונה, טירה, טייבה,
    קלנסווה, אבן יהודה, באר יעקב, מזכרת בתיה, סביון, כוכב יאיר, צור יגאל, ג'לג'וליה, כפר קאסם, כפר ברא, תל מונד, קדימה צורן,
    קדימה, צורן, פרדסיה, עמק חפר, דרום השרון, לב השרון, חוף השרון, מועצה אזורית גזר, חבל מודיעין, מועצה אזורית ברנר, גן רווה, חבל יבנה, עמק לוד,
    גדרות, נווה ירק, חבצלת השרון, רמות השבים, נחשונים, בית דגן, מבקיעים, גבעת שמואל, קרית שדה התעופה, נמל התעופה,
    נתבג, שהם, מגדיאל, צפריה, שדות דן, כפר חבד, נחל שורק, עמק שורק, ד נ עמק שורק, ד נ עמק השורק, גבעת ברנר, שפיים, בני עיש,
    איירפורט סיטי, ראשלצ, פת, קלנסואה, כפר קסאם, כפר ויתקין, יד בנימין`,
  haifa: `חיפה, מפרץ חיפה, הר הכרמל, נווה שאנן, קרית אתא, קרית ביאליק, קרית מוצקין, קרית ים, קרית חיים, נשר, טירת כרמל,
    חדרה, זכרון יעקב, אור עקיבא, פרדס חנה כרכור, פרדס חנה, כרכור, בנימינה גבעת עדה, בנימינה, גבעת עדה, אום אל פחם,
    באקה אל גרביה, באקה, דלית אל כרמל, עספיא, כפר קרע, ערערה, ג'סר א זרקא, פוריידיס, חריש, קציר, מועצה אזורית מנשה, אלונה, חוף הכרמל,
    מועצה אזורית זבולון, עמק זבולון, עתלית, יקנעם עילית, יקנעם, קרית טבעון, טבעון, בסמת טבעון, רכסים, מעלה עירון, מועצה אזורית זמר, בית שערים,
    טירת הכרמל, אום אל פאחם, כפר פינס, ד נ מנשה, עין השופט, ברטעה, מועצה מקומית בסמה, ג'ת, ביר אל מכסור, כפר המכבי, זמר,
    מבוא כרמל`,
  north: `נצרת, נוף הגליל, נצרת עילית, עפולה, טבריה, צפת, כרמיאל, עכו, נהריה, קרית שמונה, מעלות תרשיחא, שלומי, בית שאן,
    מגדל העמק, שפרעם, סח'נין, סחנין, טמרה, עראבה, קצרין, רמת ישי, ראש פינה, חצור הגלילית, יבנאל, כפר תבור, כפר כנא,
    כפר ורדים, מגאר, ירכא, כאבול, כפר יאסיף, אבו סנאן, ג'ולס, פקיעין, חורפיש, בית ג'אן, עין מאהל, דבוריה, יפיע, ריינה,
    משהד, טורעאן, עילבון, דיר חנא, בענה, נחף, מג'ד אל כרום, ג'דיידה מכר, מזרעה, שעב, כפר מנדא, זרזיר,
    מטה אשר, מועצה אזורית משגב, עמק יזרעאל, מועצה אזורית גלבוע, מועצה אזורית גולן, רמת הגולן, גליל עליון, גליל תחתון, מבואות החרמון, עמק המעיינות, מרום הגליל, מעלה יוסף,
    מועצה אזורית מגידו, עמק הירדן, בוסתן אל מרג', אל בטוף, מסעדה, מג'דל שמס, בוקעאתא, עין קיניה, ראש הנקרה, תפן, מעלות,
    מטולה, אכסאל, איכסאל, אעבלין, איעבלין, בועינה נוגידאת, בוקעתא, טובא זנגריה, טובאת, יאנוח, כאוכב, כעביה, כפר כמא,
    מועצה מקומית מגדל, מעיליא, סאגור, עילוט, פסוטה, ראמה, גוש חלב, יסוד המעלה, כסרא סמיע, שבלי, דיר אל אסד, גוליס, כפר גוליס,
    מירון, חצור, גליל מערבי, ד נ גליל מערבי, אשרת, כברי, ד נ משגב, פארק תעשיות משגב, קידמת גליל, גורנות הגליל, כפר עוזר, נהלל,
    ד נ גלבוע, ד נ גליל עליון, הגליל העליון, תל חי, בית השיטה, מעלה חרמון, כנרת, הגולן, סכנין, תמרה, אליכין`,
  south: `באר שבע, אשדוד, אשקלון, אילת, דימונה, ערד, נתיבות, אופקים, שדרות, קרית גת, קרית מלאכי, ירוחם, מצפה רמון, רהט,
    תל שבע, להבים, עומר, מיתר, כסיפה, חורה, לקיה, ערערה בנגב, שגב שלום, מועצה אזורית אשכול, שער הנגב, שדות נגב, מועצה אזורית מרחבים, בני שמעון,
    רמת נגב, מועצה אזורית תמר, ים המלח, חבל אילות, ערבה תיכונה, חוף אשקלון, מועצה אזורית לכיש, מועצה אזורית שפיר, מועצה אזורית יואב, אבו בסמה, נווה מדבר, אל קסום, באר טוביה, גן הדרום,
    נווה זוהר, שדה בוקר, ניר עם, חלוצה, ד נ הנגב, ד נ נגב, ערבה, ד נ ערבה, מרכז ספיר, מישור רותם, ד נ שקמים, שקמים,
    צומת גילת, הערבה התיכונה, נהורה, ד נ לכיש, לכיש דרום, רמת הנגב, אחוה`,
};

// quotes, geresh and hyphens out; one space between words. Spelling varies (קריית / קרית, דליית / דלית, רווה / רוה),
// so a double yod or vav counts as one, and עילית is עלית.
export function norm(s) {
  return String(s || '').replace(/["'`״׳]/g, '').replace(/[-–—_.,;:()\/\\]/g, ' ').replace(/יי/g, 'י').replace(/וו/g, 'ו')
    .replace(/עילית/g, 'עלית')
    .replace(/\s+/g, ' ').trim();
}

// places near a district line: the draft marks the court as one to verify. Judea and Samaria go to Jerusalem
// (confirmed by the user 5.11.2026); the draft only notes it.
const VERIFY = new Set(['יקנעם עילית', 'יקנעם', 'קרית טבעון', 'טבעון', 'בסמת טבעון', 'רכסים', 'מועצה אזורית מגידו', 'עין השופט',
  'זרזיר', 'מועצה אזורית זבולון', 'עמק זבולון', 'כפר המכבי', 'מועצה אזורית מנשה', 'ד נ מנשה', 'חריש', 'מועצה אזורית זמר',
  'מעלה עירון', 'מקווה ישראל', 'פת'].map(norm));
const JUDEA_SAMARIA = /מעלה אדומים|מודיעין עלית|ביתר עלית|אריאל|אפרת|גבעת זאב|אורנית|אלקנה|קרני שומרון|קדומים|עמנואל|קרית ארבע|בית אל|אלפי מנשה|הר אדר|בנימין|שומרון|גוש עציון|הר חברון|מגילות|בקעת הירדן|ערבות הירדן|מעלה אפרים|כוכב יעקב|עפרה|שילה|ברקן|יקיר|אלון שבות|תקוע|פסגות|כפר אדומים|ענתות|עלמון|בית אריה|עלי|טלמון|נוקדים|קרית נטפים|כרמי צור|צפון יהודה/;

const TABLE = Object.entries(PLACES).flatMap(([key, list]) =>
  list.split(',').map((p) => norm(p)).filter(Boolean).map((name) => ({ name, key })));

// The district of the locality named LAST in the text: an address ends with the city, and street names can be other
// cities' names ("רחוב יפו 97, ירושלים"). A name counts only as a whole word, with an optional one-letter prefix (בחיפה).
export function placeIn(text) {
  const t = ` ${norm(text)} `;
  let best = null;
  for (const p of TABLE) {
    const re = new RegExp(`(?<=[^א-ת][בלמו]?)${p.name.replace(/ /g, ' ')}(?=[^א-ת])`, 'g');
    for (const m of t.matchAll(re)) {
      const end = m.index + p.name.length;
      if (!best || end > best.end || (end === best.end && p.name.length > best.name.length)) best = { ...p, end };
    }
  }
  return best ? { place: best.name, key: best.key } : null;
}

// a national body (a ministry, a government unit) without an address: its head office is almost always in Jerusalem,
// but that is a guess the user must confirm
const NATIONAL = /^(משרד ממשלתי|יחידת סמך|מוסד ממלכתי)$/;

// account: { Name, Type, BillingStreet, Parent: { Name, BillingStreet } }
export function courtFor(account) {
  const a = account || {};
  const tries = [
    ['address', a.BillingStreet, 'כתובת הרשות'],
    ['name', a.Name, 'שם הרשות'],
    ['parentAddress', a.Parent?.BillingStreet, 'כתובת רשות האם'],
    ['parentName', a.Parent?.Name, 'שם רשות האם'],
  ];
  for (const [source, text, label] of tries) {
    const hit = text && placeIn(text);
    if (!hit) continue;
    const verify = VERIFY.has(hit.place);
    const note = verify ? 'יישוב סמוך לגבול מחוז: יש לאמת את אזור השיפוט.'
      : hit.key === 'jerusalem' && JUDEA_SAMARIA.test(hit.place) ? 'יהודה ושומרון: בית המשפט בירושלים.' : null;
    return { key: hit.key, ...COURTS[hit.key], place: hit.place, source, sourceLabel: label, sure: source === 'address' && !verify, note };
  }
  if (NATIONAL.test(a.Type || '')) {
    return { key: 'jerusalem', ...COURTS.jerusalem, place: null, source: 'national', sourceLabel: 'גוף ארצי בלי כתובת: ירושלים כברירת מחדל', sure: false };
  }
  return { key: null, district: null, court: null, place: null, source: null, sourceLabel: 'לא זוהה מחוז: יש לבחור ידנית', sure: false };
}
