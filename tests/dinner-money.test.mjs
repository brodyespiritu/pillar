// Financials > Dinner's nights (Pillar/src/lib/financials.js): what each night took and what is still
// unpaid, where an unpaid balance an admin has resolved no longer counts. Made-up people and money.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PILLAR = path.resolve(import.meta.dirname, '..');
const OUT = path.join(import.meta.dirname, 'build');
fs.mkdirSync(OUT, { recursive: true });
globalThis.__supabase = null;
let src = fs.readFileSync(path.join(PILLAR, 'src/lib/financials.js'), 'utf8');
const STUB = ["import { supabase } from './supabase';", 'const supabase = globalThis.__supabase;'];
assert.ok(src.includes(STUB[0]));
fs.writeFileSync(path.join(OUT, 'financials.mjs'), src.replace(...STUB));
const fin = await import(pathToFileURL(path.join(OUT, 'financials.mjs')).href);

let ok = 0; const t = (n, f) => { f(); ok++; console.log('  ✓', n); };
const checkin = (name, due, payments, extra = {}) => ({ night: '2026-10-28', name, plates: 4, to_go: 0, reserved: 4, due, credit: 0, payments, ...extra });

console.log('\n── dinner nights ──');

t('what is unpaid is what was due less what was paid, never below nothing', () => {
  assert.deepStrictEqual(fin.unpaidOf(checkin('Martha Greene', 20, [{ amount: 5, method: 'cash' }])), { owed: 15, unpaid: 15, resolved: false });
  assert.deepStrictEqual(fin.unpaidOf(checkin('Bob Miller', 5, [{ amount: 10, method: 'cash' }])), { owed: 0, unpaid: 0, resolved: false });
});

t('a resolved balance is no longer unpaid, but what was owed is still known', () => {
  const c = checkin('Martha Greene', 20, [{ amount: 5, method: 'cash' }], { unpaid_resolved_at: '2026-10-29T14:00:00Z', unpaid_resolved_note: 'Paid on Sunday' });
  assert.deepStrictEqual(fin.unpaidOf(c), { owed: 15, unpaid: 0, resolved: true });
});

t('a night counts its money the same, and only what is still unpaid', () => {
  const nights = fin.dinnerNights([
    checkin('Martha Greene', 20, [{ amount: 5, method: 'cash' }], { unpaid_resolved_at: '2026-10-29T14:00:00Z' }),
    checkin('Cora Adams', 10, [], { to_go: 2 }),
    checkin('Zach Adams', 10, [{ amount: 10, method: 'card' }]),
    checkin('Amy Zimmer', 15, [{ amount: 15, method: 'prepaid' }], { reserved: null, no_charge: 1 }),
  ]);
  assert.strictEqual(nights.length, 1);
  const n = nights[0];
  assert.deepStrictEqual([n.people, n.plates, n.toGo, n.walkIns, n.noCharge], [4, 16, 2, 1, 1]);
  assert.deepStrictEqual([n.cash, n.card, n.prepaid, n.taken], [5, 10, 15, 15]);
  assert.strictEqual(n.unpaid, 10, 'Cora still owes $10; Martha’s $15 was resolved');
});

console.log(`\n${ok} checks passed`);
