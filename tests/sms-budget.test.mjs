// The weekly texting budget (Pillar/src/lib/smsBudget.js): what the week's texts have cost, Sunday
// 7:00 AM to Sunday 7:00 AM, and when a send is asked about twice. Made-up texts and numbers throughout.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PILLAR = path.resolve(import.meta.dirname, '..');
const OUT = path.join(import.meta.dirname, 'build');
fs.mkdirSync(OUT, { recursive: true });

/* The database and the dialog are stand-ins: the dialog records what it was asked and says yes. */
globalThis.__supabase = { rpc: async () => ({ data: null, error: null }) };
globalThis.__asked = [];
const ENCODING = pathToFileURL(path.join(PILLAR, 'supabase/functions/_shared/smsEncoding.ts')).href;
const load = (file, out, replace) => {
  let src = fs.readFileSync(path.join(PILLAR, file), 'utf8');
  for (const [a, b] of replace) { assert.ok(src.includes(a), `${file}: ${a}`); src = src.replace(a, b); }
  fs.writeFileSync(path.join(OUT, out), src);
};
load('src/lib/guests.js', 'guests.mjs', [["import { supabase } from './supabase';", 'const supabase = globalThis.__supabase;']]);
load('src/lib/smsMeter.js', 'smsMeter.mjs', [["'../../supabase/functions/_shared/smsEncoding.ts'", `'${ENCODING}'`]]);
load('src/lib/smsBudget.js', 'smsBudget.mjs', [
  ["import { useEffect, useMemo, useState } from 'react';", 'const useEffect = null, useMemo = null, useState = null;'],
  ["import { supabase } from './supabase';", 'const supabase = globalThis.__supabase;'],
  ["import { confirmDialog } from './dialog';", 'const confirmDialog = async (o) => { globalThis.__asked.push(o); return true; };'],
  ["'../../supabase/functions/_shared/smsEncoding.ts'", `'${ENCODING}'`],
  ["from './smsMeter';", "from './smsMeter.mjs';"],
  ["from './guests';", "from './guests.mjs';"],
]);
const b = await import(pathToFileURL(path.join(OUT, 'smsBudget.mjs')).href);
const { meterText } = await import(pathToFileURL(path.join(OUT, 'smsMeter.mjs')).href);

let ok = 0; const t = async (n, f) => { await f(); ok++; console.log('  ✓', n); };
const near = (a, e) => assert.ok(Math.abs(a - e) < 1e-9, `${a} ≠ ${e}`);

/* A two-segment invitation and a one-segment line, sent from a made-up list. */
const TWO = 'Dinner Wednesday at 5:30 PM in the fellowship hall. '.repeat(5).trim();
const ONE = 'See you Sunday!';
const people = n => Array.from({ length: n }, (_, i) => ({ name: `Person ${i}`, phone: `555${String(1000000 + i).slice(-7)}` }));
const sent = (body, when, n, extra = {}) => Array.from({ length: n }, () => ({ body, created_at: new Date(when).toISOString(), direction: 'out', status: 'MassText', channel: 'sms', ...extra }));
const NOW = new Date(2026, 9, 28, 15, 0);   // Wednesday Oct 28, 3 PM

console.log('\n── the week ──');

await t('the week runs from Sunday 7:00 AM, and texts before it are last week', async () => {
  const w = b.weekCost({ threads: [{ messages: [
    ...sent(TWO, new Date(2026, 9, 25, 6, 59), 100),   // Sunday 6:59 AM: last week
    ...sent(TWO, new Date(2026, 9, 25, 7, 0), 100),    // Sunday 7:00 AM: this week
  ] }] }, NOW);
  assert.strictEqual(w.start.getTime(), new Date(2026, 9, 25, 7, 0).getTime());
  assert.strictEqual(w.end.getTime(), new Date(2026, 10, 1, 7, 0).getTime());
  near(w.spent, 100 * 2 * 0.0082);
});

await t('refused texts cost nothing, replies cost a reply’s price, and texts are measured as sent', async () => {
  const curly = 'It’s dinner night — see you there';   // plain punctuation on the wire: one GSM segment
  const w = b.weekCost({ threads: [{ messages: [
    ...sent(ONE, NOW, 3, { status: 'Failed' }),
    ...sent(ONE, NOW, 2, { status: 'Blocked' }),
    ...sent('Yes 2', NOW, 4, { direction: 'in', status: 'Received' }),
    ...sent(curly, NOW, 10),
  ] }] }, NOW);
  near(w.spent, 4 * 0.006 + 10 * 0.0082);
});

await t('care texts come from the database once it can say, and are not counted twice', async () => {
  const threads = [{ messages: [...sent(ONE, NOW, 10), ...sent(ONE, NOW, 5, { channel: 'care' })] }];
  const start = new Date(2026, 9, 25, 7, 0).getTime();
  near(b.weekCost({ threads }, NOW).spent, 15 * 0.0082);                                  // no answer: what the page sees
  near(b.weekCost({ threads, care: { since: start, out: 40, in: 3 } }, NOW).spent, 10 * 0.0082 + 40 * 0.0082 + 3 * 0.006);
  near(b.weekCost({ threads, care: { since: start - 7 * 864e5, out: 40, in: 3 } }, NOW).spent, 15 * 0.0082);   // a stale week's answer
});

await t('pending texts on the schedule count toward the week they go out in', async () => {
  const scheduled = [
    { status: 'pending', send_at: new Date(2026, 9, 30, 8, 0).toISOString(), body: TWO, recipients: people(500) },
    { status: 'canceled', send_at: new Date(2026, 9, 30, 9, 0).toISOString(), body: TWO, recipients: people(500) },
    { status: 'pending', send_at: new Date(2026, 10, 1, 8, 0).toISOString(), body: ONE, recipients: people(500) },   // next week
  ];
  const w = b.weekCost({ threads: [], scheduled }, NOW);
  near(w.queued, 500 * 2 * 0.0082);
  near(w.total, w.spent + w.queued);
  near(b.weekCost({ threads: [], scheduled }, new Date(2026, 10, 1, 9, 0)).queued, 500 * 0.0082);
});

console.log('\n── asking twice ──');

const week = total => ({ total });

await t('under budget and within two segments: nothing more is asked', async () => {
  __asked.length = 0;
  assert.strictEqual(await b.confirmBudget({ week: week(10), meter: meterText(TWO, 500), allChurch: true }), true);
  assert.strictEqual(__asked.length, 0);
});

await t('a send that takes the week past $25 is asked about, with the new total', async () => {
  __asked.length = 0;
  await b.confirmBudget({ week: week(20), meter: meterText(TWO, 500) });   // $8.20 more: $28.20
  assert.strictEqual(__asked.length, 1);
  assert.strictEqual(__asked[0].title, 'Over the weekly budget');
  assert.strictEqual(__asked[0].message, 'This brings the week to $28.20, $3.20 past the $25 budget.');
  assert.strictEqual(__asked[0].confirmLabel, 'Send anyway');
});

await t('an all-church text past two segments is asked about, with what trimming saves', async () => {
  __asked.length = 0;
  const long = 'a'.repeat(315);
  await b.confirmBudget({ week: week(0), meter: meterText(long, 500), allChurch: true, verb: 'Schedule' });
  assert.strictEqual(__asked[0].title, 'Longer than two segments');
  assert.strictEqual(__asked[0].message, 'It runs 3 segments, 9 characters past 306. Trimming them saves $4.10.');
  assert.strictEqual(__asked[0].confirmLabel, 'Schedule anyway');
  __asked.length = 0;
  await b.confirmBudget({ week: week(0), meter: meterText(long, 40) });   // a group text: length alone is not asked about
  assert.strictEqual(__asked.length, 0);
});

await t('both at once are one question', async () => {
  __asked.length = 0;
  await b.confirmBudget({ week: week(24), meter: meterText('a'.repeat(315), 500), allChurch: true });
  assert.strictEqual(__asked.length, 1);
  assert.strictEqual(__asked[0].title, 'Over the weekly budget');
  assert.match(__asked[0].message, /^This brings the week to \$36\.30, \$11\.30 past the \$25 budget\. It runs 3 segments/);
});

console.log(`\n${ok} checks passed`);
