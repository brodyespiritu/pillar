// Check-in's copy of the message log (Pillar/src/lib/dinnerCheckin.js, keptDinners): read whole once,
// then only the newest end and the corrections made in Responses, and always the same as reading it
// all again. The database is a list in memory here; made-up numbers and texts throughout.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PILLAR = path.resolve(import.meta.dirname, '..');
const OUT = path.join(import.meta.dirname, 'build');
fs.mkdirSync(OUT, { recursive: true });

/* The log as the database holds it, and what each read asked for. */
const db = { rows: [], library: [{ body: 'Dinner Wednesday? Reply with plates', last_sent_at: '2026-10-25T19:00:00.000000+00:00' }], fail: false, reads: [] };
const byTime = (a, b) => (Date.parse(a.created_at) - Date.parse(b.created_at)) || String(a.id).localeCompare(String(b.id));
const copy = rows => rows.map(r => ({ ...r })).sort(byTime);
globalThis.__log = {
  async fetchAllMessages() { db.reads.push('all'); return { rows: copy(db.rows), error: null }; },
  async fetchMessagesSince(since) {
    db.reads.push('since');
    if (db.fail) return { rows: [], error: { message: 'offline' } };
    return { rows: copy(db.rows.filter(r => Date.parse(r.created_at) >= Date.parse(since))), error: null };
  },
  async fetchRsvpMarks(since) {
    db.reads.push('marks');
    return { rows: copy(db.rows.filter(r => r.direction === 'in' && Date.parse(r.created_at) >= Date.parse(since)))
      .map(({ id, rsvp_count, rsvp_excluded }) => ({ id, rsvp_count, rsvp_excluded })), error: null };
  },
  threadsFrom: rows => [{ messages: rows }],
  /* The history, reduced to what proves the copy right: every message and its headcount, in order. */
  buildHistory: (threads, library) => [{ type: 'Dinner', sentAt: library[0].last_sent_at,
    log: threads[0].messages.map(m => `${m.id}:${m.body}:${m.rsvp_count ?? ''}`) }],
};
const stub = names => `const { ${names} } = globalThis.__log;`;
let src = fs.readFileSync(path.join(PILLAR, 'src/lib/dinnerCheckin.js'), 'utf8');
for (const [a, b] of [
  ["import { supabase } from './supabase';", 'const supabase = null;'],
  ["import { fetchThreads, fetchAllMessages, fetchMessagesSince, fetchRsvpMarks, threadsFrom } from './conversations';",
    `${stub('fetchAllMessages, fetchMessagesSince, fetchRsvpMarks, threadsFrom')} const fetchThreads = null;`],
  ["import { fetchLibrary, fetchContacts } from './broadcast';",
    'const fetchLibrary = async () => ({ rows: globalThis.__db.library.map(r => ({ ...r })), missing: false }); const fetchContacts = async () => ({ rows: [], missing: false });'],
  ["import { buildHistory } from './smsHistory';", stub('buildHistory')],
  ["import { dinnerPeople, splitName } from './dinnerSheet';", 'const dinnerPeople = null, splitName = null;'],
  ["import { fetchChurchMembers } from './members';", 'const fetchChurchMembers = null;'],
]) { assert.ok(src.includes(a), a); src = src.replace(a, b); }
globalThis.__db = db;
fs.writeFileSync(path.join(OUT, 'dinnerCheckin-log.mjs'), src);
const lib = await import(pathToFileURL(path.join(OUT, 'dinnerCheckin-log.mjs')).href);

let ok = 0; const t = async (n, f) => { await f(); ok++; console.log('  ✓', n); };
let n = 0;
const ts = mins => new Date(Date.UTC(2026, 9, 28, 20, 0) + mins * 60000).toISOString().replace('Z', '123+00:00');   // as Postgres writes it: microseconds and an offset
const add = (mins, body, extra = {}) => { const r = { id: `m${String(++n).padStart(5, '0')}`, created_at: ts(mins), body, direction: 'out', rsvp_count: null, rsvp_excluded: false, ...extra }; db.rows.push(r); return r; };
/* What reading the whole log again would make of it. */
const truth = () => copy(db.rows).map(m => `${m.id}:${m.body}:${m.rsvp_count ?? ''}`);
const kept = async () => { const r = await lib.fetchDinners({ keep: true }); assert.strictEqual(r.error, false); return r.dinners; };

/* A season of texts before tonight, the dinner text, and its replies. */
for (let i = 0; i < 300; i++) add(-60 * 24 * 60 + i * 60, `Old news ${i}`);
add(-3 * 24 * 60, 'Dinner Wednesday? Reply with plates');
const early = add(-2 * 24 * 60, '2', { direction: 'in' });
for (let i = 0; i < 20; i++) add(-60 + i, `${i % 4 + 1}`, { direction: 'in' });

console.log('\n── check-in’s copy of the log ──');

await t('the first read is the whole log, once, however many ask at the same moment', async () => {
  const [d, also] = await Promise.all([kept(), kept()]);
  assert.deepStrictEqual(db.reads, ['all']);
  assert.strictEqual(also, d);
  assert.deepStrictEqual(d[0].log, truth());
});

await t('after that, only the newest end and the corrections are read, and nothing new gives back the same dinners', async () => {
  const before = await kept();
  db.reads.length = 0;
  const again = await kept();
  assert.deepStrictEqual(db.reads, ['since', 'marks']);
  assert.strictEqual(again, before, 'the very same dinners, so check-in leaves its list alone');
});

await t('a reply that comes in is added', async () => {
  add(0, '3 please', { direction: 'in' });
  assert.deepStrictEqual((await kept())[0].log, truth());
});

await t('a broadcast whose log lands late, a few minutes before the newest text, is added too', async () => {
  add(5, 'See you tonight', { direction: 'in' });
  await kept();
  for (let i = 0; i < 40; i++) add(-8, 'Reminder: dinner at 5:30');
  assert.deepStrictEqual((await kept())[0].log, truth());
});

await t('a headcount set in Responses on an older reply to tonight’s dinner is picked up', async () => {
  early.rsvp_count = 4;
  assert.deepStrictEqual((await kept())[0].log, truth());
  early.rsvp_count = null;
  early.rsvp_excluded = true;
  const d = await kept();
  assert.deepStrictEqual(d[0].log, truth());
});

await t('a text removed in the last few minutes goes from the copy', async () => {
  db.rows.splice(db.rows.findIndex(r => r.body === 'See you tonight'), 1);
  assert.deepStrictEqual((await kept())[0].log, truth());
});

await t('a new dinner text is noticed through the library', async () => {
  const before = await kept();
  add(10, 'Dinner Sunday? Reply with plates');
  db.library = [{ body: 'Dinner Sunday? Reply with plates', last_sent_at: ts(10) }];
  const d = await kept();
  assert.notStrictEqual(d, before);
  assert.strictEqual(d[0].sentAt, ts(10));
  assert.deepStrictEqual(d[0].log, truth());
});

await t('a read that fails keeps what check-in has, and the next one catches up', async () => {
  const before = await kept();
  db.fail = true;
  const r = await lib.fetchDinners({ keep: true });
  assert.strictEqual(r.error, true);
  assert.strictEqual(r.dinners, before);
  db.fail = false;
  add(12, '1', { direction: 'in' });
  assert.deepStrictEqual((await kept())[0].log, truth());
});

console.log(`\n${ok} checks passed`);
