import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.SESSION_KEY ||= 'test-session-key-0123456789abcdef0123456789';
const { migrate } = await import('../src/db.js');
const push = await import('../src/push.js');
await migrate();

const keys = { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) };

test('push: only the browsers\' push services are accepted as endpoints', async () => {
  for (const endpoint of ['https://evil.example/push/abcdefgh', 'https://fcm.googleapis.com.evil.example/x/abcdefgh', 'http://fcm.googleapis.com/fcm/send/abcdefgh']) {
    await assert.rejects(push.subscribe('005000000000001AAA', { endpoint, keys }), endpoint);
  }
  for (const endpoint of ['https://fcm.googleapis.com/fcm/send/abcdefgh', 'https://updates.push.services.mozilla.com/wpush/v2/abcdefgh',
    'https://wns2-par02p.notify.windows.com/w/?token=abcdefgh', 'https://web.push.apple.com/abcdefgh']) {
    await push.subscribe('005000000000001AAA', { endpoint, keys });
  }
});
