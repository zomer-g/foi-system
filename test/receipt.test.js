// The authority's receipt confirmation, read from its own words above any quoted mail.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isReceipt } from '../src/data.js';

test('receipt confirmations are recognized', () => {
  for (const t of [
    'שלום רב,\nמאשרת קבלת פנייתך מיום ה22 בנובמבר 2026.\nהבקשה תועבר לבחינה ואשיבך בהתאם.',
    'הריני לאשר את קבלת בקשתך',
    'אנו מאשרים בזאת את קבלת הבקשה',
    'בקשתך התקבלה ותטופל בהקדם',
    'פנייתך מיום 3.11 התקבלה במשרדנו',
    'We acknowledge receipt of your request',
  ]) assert.equal(isReceipt(t), true, t);
});

test('other mail, and a confirmation only in the quoted part, are not', () => {
  for (const t of [
    'מצ"ב החלטה בבקשתך',
    'לקבלת המידע יש לשלם אגרה',
    'הבקשה הועברה לטיפול היחידה',
    'שלום,\nראו להלן.\n\nFrom: someone\nמאשרת קבלת פנייתך',
    'תודה\n\nמאת: הרשות\nבקשתך התקבלה',
    '',
    null,
  ]) assert.equal(isReceipt(t), false, String(t));
});
