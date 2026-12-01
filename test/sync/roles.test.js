// A replaced commissioner is kept as a former one, never deleted; the new one gets the commissioner role.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { newContactFields, retireFields, ROLE_COMMISSIONER, ROLE_FORMER } = await import('../../src/sync/plan.js');

test('a new commissioner contact carries the commissioner role', () => {
  const f = newContactFields('001000000000001AAA', { name: 'דנה בדיקה', email: 'foi@city.example.org', phone: '08-1234567' });
  assert.equal(f.HTL_Contact_Role__c, ROLE_COMMISSIONER);
  assert.equal(f.Email, 'foi@city.example.org');
});

test('the replaced one becomes former: not a recipient, end date in Israel time, linked to the new one', () => {
  // 22:30 UTC on 27.11 is already 28.11 in Israel
  const f = retireFields('003000000000001AAA', '003000000000002AAA', new Date('2026-11-27T22:30:00Z'));
  assert.deepEqual(f, { Id: '003000000000001AAA', FoiCommissioner__c: true, HTL_Contact_Role__c: ROLE_FORMER,
    HTL_Commissioner_Until__c: '2026-11-28', HTL_Replaced_By__c: '003000000000002AAA' });
  assert.equal(retireFields('003000000000001AAA', null).HTL_Replaced_By__c, null);
});
