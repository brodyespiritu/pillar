// A check-in card's payments (Pillar/src/lib/dinnerCheckin.js, splitPay): Use Prepay pays first, what
// they hand over pays the rest, and anything over goes on their account or back as change. Made-up money.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PILLAR = path.resolve(import.meta.dirname, '..');
const OUT = path.join(import.meta.dirname, 'build');
fs.mkdirSync(OUT, { recursive: true });
let src = fs.readFileSync(path.join(PILLAR, 'src/lib/dinnerCheckin.js'), 'utf8');
for (const [a, b] of [
  ["import { supabase } from './supabase';", 'const supabase = null;'],
  ["import { fetchThreads, fetchAllMessages, fetchMessagesSince, fetchRsvpMarks, threadsFrom } from './conversations';",
    'const fetchThreads = null, fetchAllMessages = null, fetchMessagesSince = null, fetchRsvpMarks = null, threadsFrom = null;'],
  ["import { fetchLibrary, fetchContacts } from './broadcast';", 'const fetchLibrary = null, fetchContacts = null;'],
  ["import { buildHistory } from './smsHistory';", 'const buildHistory = null;'],
  ["import { dinnerPeople, splitName } from './dinnerSheet';", 'const dinnerPeople = null, splitName = null;'],
  ["import { fetchChurchMembers } from './members';", 'const fetchChurchMembers = null;'],
]) { assert.ok(src.includes(a), a); src = src.replace(a, b); }
fs.writeFileSync(path.join(OUT, 'dinnerCheckin-pay.mjs'), src);
const { splitPay, dueFor } = await import(pathToFileURL(path.join(OUT, 'dinnerCheckin-pay.mjs')).href);

let ok = 0; const t = (n, f) => { f(); ok++; console.log('  ✓', n); };
const pick = r => ({ left: r.left, extra: r.extra, change: r.change, payments: r.payments });

console.log('\n── paying at check-in ──');

t('prepay for one plate and a $50 check for the other: the check pays that plate, $45 is credit', () => {
  const r = splitPay({ due: dueFor(2), balance: 5, amounts: { check: 50 }, usePrepaid: true });
  assert.deepStrictEqual(pick(r), {
    left: 0, extra: 45, change: 0,
    payments: [{ method: 'prepaid', amount: 5 }, { method: 'check', amount: 50 }],
  });
});

t('prepay alone leaves the second plate due, and cash over it is credit the same way', () => {
  assert.strictEqual(splitPay({ due: 10, balance: 5, usePrepaid: true }).left, 5);
  assert.strictEqual(splitPay({ due: 10, balance: 5, amounts: { cash: 20 }, usePrepaid: true }).extra, 15);
});

t('prepaid covering the whole dinner puts all of the check on their account', () => {
  const r = splitPay({ due: 10, balance: 30, amounts: { check: 50 }, usePrepaid: true });
  assert.deepStrictEqual([r.prepaid, r.left, r.extra], [10, 0, 50]);
});

t('their account ends at what they had, less the prepaid plate, plus the rest of the check', () => {
  const r = splitPay({ due: 10, balance: 5, amounts: { check: 50 }, usePrepaid: true });
  assert.strictEqual(5 - r.prepaid + r.extra, 45);
});

t('the × on the credit gives it back as change, out of the hand money, never the prepaid', () => {
  const r = splitPay({ due: 10, balance: 5, amounts: { cash: 20 }, usePrepaid: true, changeFor: 15 });
  assert.deepStrictEqual(pick(r), { left: 0, extra: 0, change: 15, payments: [{ method: 'prepaid', amount: 5 }, { method: 'cash', amount: 5 }] });
  assert.deepStrictEqual(r.handed, [{ method: 'prepaid', amount: 5 }, { method: 'cash', amount: 20 }]);
});

t('without Use Prepay nothing changes: over is credit, short is still due', () => {
  assert.deepStrictEqual(pick(splitPay({ due: 10, balance: 5, amounts: { check: 50 } })),
    { left: 0, extra: 40, change: 0, payments: [{ method: 'check', amount: 50 }] });
  assert.deepStrictEqual(pick(splitPay({ due: 20, amounts: { cash: 5, card: 10 } })),
    { left: 5, extra: 0, change: 0, payments: [{ method: 'cash', amount: 5 }, { method: 'card', amount: 10 }] });
});

t('prepaid never pays more than is due, and nothing due takes nothing', () => {
  assert.strictEqual(splitPay({ due: 0, balance: 30, usePrepaid: true }).payments.length, 0);
  assert.strictEqual(splitPay({ due: 15, balance: 7.5, usePrepaid: true }).left, 7.5);
});

console.log(`\n${ok} checks passed`);
