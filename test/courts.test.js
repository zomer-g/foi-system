import { test } from 'node:test';
import assert from 'node:assert/strict';
import { courtFor, placeIn, norm, COURTS } from '../src/courts.js';

// real mailing addresses from the commissioners list (Account.BillingStreet)
const CASES = [
  ["רח' הנביאים 37, ת.ד. 1114, ירושלים 9101001", 'jerusalem'],
  ['רח\' הפטמן 3, ת.ד. 7019 תל אביב, 61070', 'telaviv'],
  ['קרית האוניברסיטה, רמת-אביב, ת.ד. 39040, תל-אביב 6139001', 'telaviv'],
  ["רח' רבנו ירוחם 2, ת.ד. 8401, יפו 6818211", 'telaviv'],
  ['אוניברסיטת בר אילן, רמת-גן 5290002', 'telaviv'],
  ['ת.ד 767, רמלה', 'center'],
  ["רח' עליה השניה 1ת.ד 1022 פתח תקווה 49110", 'center'],
  ['ת.ד. 26, רחובות 7610001', 'center'],
  ['קרית המועצה, ת.ד 500 נווה ירק, מיקוד 49945.', 'center'],
  ['ת.ד 25367,\nחיפה 3125301.', 'haifa'],
  ["רח' מושלי יעקב 7, מפרץ חיפה", 'haifa'],
  ['המסגר 3 א.ת חדרה', 'haifa'],
  ['בניין העירייה, ת.ד. 1090, אום אל פאחם 3001012', 'haifa'],
  ["רח' הרב משה מרדכי 2, טירת הכרמל 3020002", 'haifa'],
  ['דרך המכללות, עכו, 24121', 'north'],
  ["סח'נין 30810 ת\"ד 138", 'north'],
  ["רח' טרומפלדור 3, ת.ד. 280, קריית שמונה 1153241", 'north'],
  ['ד.נ. גליל עליון 12208', 'north'],
  ["רח' ביאליק 56, ת.ד. 950, באר שבע 8410802", 'south'],
  ["רח' עליית הנוער 2 אשקלון", 'south'],
  ['רחוב יאיר 2 אשדוד', 'south'],
  ['המכללה האקדמית ספיר ד.נ. חוף אשקלון - 7915600', 'south'],
  ['רחוב הזרחן 13 קריית גת', 'south'],
  ['רחוב שער המלך 4, מודיעין עלית', 'jerusalem'],
  ['מכללת אורות ישראל . אלקנה . ד.נ. אפרים 4481400', 'jerusalem'],
];

test('the district court of real authority addresses', () => {
  for (const [address, key] of CASES) assert.equal(courtFor({ BillingStreet: address }).key, key, address);
});

test('a street named after another city does not win over the city at the end', () => {
  assert.equal(placeIn('רחוב יפו 97, ירושלים 9434101').key, 'jerusalem');
  assert.equal(placeIn('דרך חיפה 10, תל אביב').key, 'telaviv');
});

test('the longer name wins at the same place (חוף אשקלון, ערערה בנגב, מודיעין עילית)', () => {
  assert.equal(placeIn('ד.נ. חוף אשקלון').place, 'חוף אשקלון');
  assert.equal(placeIn('ערערה בנגב 8470000').key, 'south');
  assert.equal(placeIn('ערערה 3002600').key, 'haifa');
  assert.equal(placeIn('מודיעין עילית').key, 'jerusalem');
  assert.equal(placeIn('מודיעין מכבים רעות').key, 'center');
});

test('names match as whole words only, with a one-letter prefix allowed', () => {
  assert.equal(placeIn('יהודה הלוי 5'), null); // יהוד is not inside יהודה
  assert.equal(placeIn('נמצאת בחיפה').key, 'haifa');
  assert.equal(placeIn('אזור תעשייה צפוני'), null); // "אזור" alone is a word, not the local council
});

test('spelling variants normalize alike', () => {
  assert.equal(norm('קריית ביאליק'), norm('קרית ביאליק'));
  assert.equal(norm('דליית אל-כרמל'), norm('דלית אל כרמל'));
  assert.equal(norm('ת"א-יפו'), 'תא יפו');
});

test('falls back to the name, then the parent', () => {
  const byName = courtFor({ Name: 'עיריית נתניה', BillingStreet: 'ת.ד. 1' });
  assert.deepEqual([byName.key, byName.source, byName.sure], ['center', 'name', false]);
  const byParent = courtFor({ Name: 'ועד מקומי כלשהו', Parent: { Name: 'מועצה אזורית מטה אשר' } });
  assert.deepEqual([byParent.key, byParent.source], ['north', 'parentName']);
});

test('a national body without an address defaults to Jerusalem, marked unsure', () => {
  const r = courtFor({ Name: 'משרד הבריאות', Type: 'משרד ממשלתי' });
  assert.equal(r.key, 'jerusalem');
  assert.equal(r.sure, false);
});

test('nothing found: no court, and the user is asked to choose', () => {
  const r = courtFor({ Name: 'עמותת תמרית', Type: 'חברה עירונית' });
  assert.equal(r.key, null);
  assert.match(r.sourceLabel, /ידנית/);
});

test('Judea and Samaria go to Jerusalem (noted, not flagged); border towns are flagged for checking', () => {
  const js = courtFor({ BillingStreet: 'ת.ד. 1, אריאל 4070000' });
  assert.equal(js.key, 'jerusalem');
  assert.equal(js.sure, true);
  assert.match(js.note, /יהודה ושומרון/);
  const border = courtFor({ BillingStreet: 'ת.ד. 1 יקנעם עילית' });
  assert.equal(border.sure, false);
  assert.ok(border.note);
});

test('every court name is a district court sitting for administrative matters', () => {
  for (const c of Object.values(COURTS)) assert.match(c.court, /^בית המשפט המחוזי .+ בשבתו כבית משפט לעניינים מנהליים$/);
});
