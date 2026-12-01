import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBank } from '../public/bank.js';

const read = (s) => {
  const b = parseBank(s);
  return b && [b.bank, b.branch, b.account];
};

// shapes taken from the authorities' fee account texts (made-up numbers)
test('fee account text: bank, branch and account numbers', () => {
  assert.deepEqual(read('בנק הדואר, סניף 001, חשבון 21551'), ['09', '001', '21551']);
  assert.deepEqual(read('בנק לאומי, סניף 123, חשבון 12345/67'), ['10', '123', '1234567']);
  assert.deepEqual(read('בנק -12 הפועלים סניף- 588 אזוה\'ת נתניה חשבון- 123456 ע\'ש מועצה'), ['12', '588', '123456']);
  assert.deepEqual(read('בנק הפועלים (12), סניף עפולה עסקים 222, מספר חשבון 333444'), ['12', '222', '333444']);
  assert.deepEqual(read('לחשבון מספר 55555, סניף 666 בבנק לאומי (בנק מספר 10)'), ['10', '666', '55555']);
  assert.deepEqual(read('הבנק הבינלאומי 31 סניף טופ דן 094 ח-ן 507520'), ['31', '094', '507520']);
  assert.deepEqual(read('מספר בנק: 99 מספר סניף: 1 מספר חשבון: 2468 שם החשבון: משרד'), ['99', '1', '2468']);
  assert.deepEqual(read('חשבון בנק לתשלום: בנק מרכנתיל :17 סניף 123 דבוריה מ"ח: 456789'), ['17', '123', '456789']);
  assert.deepEqual(read('פרטי חשבון בנק 10-902-44660078'), ['10', '902', '44660078']);
  assert.deepEqual(read('מזרחי טפחות בנק 20 מספר סניף 461 מספר חשבון 778899'), ['20', '461', '778899']);
});

test('the bank number is never a branch, and is taken from the name when the text has none', () => {
  // "סניף צפת מס' בנק 10": the 10 is the bank, there is no branch number
  assert.deepEqual(read('בנק לאומי סניף צפת מס\' בנק 10, מס\' חשבון: 123/45'), ['10', null, '12345']);
  assert.equal(parseBank('בנק לאומי, סניף 1, חשבון 2').bankFromName, true);
  assert.equal(parseBank('לפנות לממונה לקבלת שובר לתשלום'), null);
  assert.equal(parseBank(''), null);
});
