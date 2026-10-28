// The weekly texting budget: supabase/sms-weekly-budget.sql counts what the care texts cost, which
// the app cannot read, so it must measure a text exactly as functions/_shared/smsEncoding.ts does
// (smsCost of toGsm), and say nothing but two numbers. Made-up texts throughout; nothing is sent.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { supabaseLikeDb, SUPA } from './_pg.mjs';

let ok = 0;
const t = async (name, fn) => { await fn(); ok++; console.log('  ✓', name); };
const SQL = fs.readFileSync(path.join(SUPA, 'sms-weekly-budget.sql'), 'utf8');
const { smsCost, toGsm } = await import(pathToFileURL(path.join(SUPA, 'functions/_shared/smsEncoding.ts')).href);

console.log('\n── sms-weekly-budget.sql ──');

const { db, as } = await supabaseLikeDb({ migrate: false });
await db.exec(`
  create table public.sms_messages (
    id uuid primary key default gen_random_uuid(), to_number text, body text,
    direction text default 'out', status text, channel text not null default 'sms',
    created_at timestamptz default now());
  alter table public.sms_messages enable row level security;
  create policy "staff read sms" on public.sms_messages for select using ((select public.is_active_staff()) and channel = 'sms');
`);

const people = {};
async function person(key, { active = true, staff = true } = {}) {
  const { rows: [u] } = await db.query(`insert into auth.users (email) values ($1) returning id`, [`${key}@example.org`]);
  if (staff) await db.query(`insert into public.staff (id, name, role, active) values ($1, $2, 'Staff', $3)`, [u.id, key, active]);
  people[key] = { sub: u.id, role: 'authenticated' };
}
await person('office');
await person('gone', { active: false });
await person('member', { staff: false });

await t('applies cleanly, twice over', async () => {
  await db.exec(SQL);
  await db.exec(SQL);
});

const measure = async (text) => {
  const { rows: [r] } = await db.query(
    `select public.sms_segments($1) as raw, public.sms_segments(public.sms_plain($1)) as wire, public.sms_plain($1) as plain`, [text]);
  return r;
};
const agrees = async (text) => {
  const r = await measure(text);
  assert.strictEqual(r.raw, smsCost(text).segments, `as typed: ${JSON.stringify(text.slice(0, 60))}`);
  assert.strictEqual(r.plain, toGsm(text), `plain: ${JSON.stringify(text.slice(0, 60))}`);
  assert.strictEqual(r.wire, smsCost(toGsm(text)).segments, `as sent: ${JSON.stringify(text.slice(0, 60))}`);
};

await t('the segment lines fall where a carrier puts them', async () => {
  for (const n of [0, 1, 160, 161, 306, 307, 459, 460]) await agrees('a'.repeat(n));
  for (const n of [80, 81]) await agrees('{'.repeat(n));                      // extended: two septets each
  for (const n of [70, 71]) await agrees('Zo\u00EB'.padEnd(n, 'x'));         // one letter outside GSM: 70 a segment
  await agrees(`\u{1F389}${'a'.repeat(68)}`);                                 // an emoji is two units: 70
  await agrees(`\u{1F389}${'a'.repeat(69)}`);                                 // 71: two segments
});

await t('typographic punctuation is measured as the plain character it goes out as', async () => {
  await agrees('It’s “great” — see you there…');
  await agrees('• Dinner at 5:30\n  • Bring a friend\nServices 8:30 · 11:00');
  await agrees('no break, soft­hyphen, zero​width, page\fbreak, tab\vstop, ′prime″');
  await agrees('«guillemets» ‹single› `tick´ ʼmodifier −minus ‐‑‒–―');
  await agrees('Bethesda Cares — 4:00 PM\n\n' + 'Sam’s surgery went well; he’s in room 412. '.repeat(30));
});

await t('joiners go only when that makes the text plain, and nothing costs more than typed', async () => {
  await agrees('hello‍world');                                 // a stray joiner in plain words
  await agrees('\u{1F468}‍\u{1F469}‍\u{1F467} family night');   // holding an emoji together
  await agrees(`\u{1F389}${'…'.repeat(40)}`);                   // ellipses that would only add length
  await agrees('€5 £ ¥ [brackets] ~tilde| \\ ^caret\r\nline');
});

await t('a thousand random texts measure the same in SQL as in the app', async () => {
  const pool = [...'abcXYZ019 .,!?\'"-\n', '{', '}', '[', ']', '~', '|', '\\', '^', '€', 'é', 'ë', '’', '“',
    '—', '…', '•', '·', ' ', '​', '‍', '\u{1F389}', '\u{1F64F}', '\r', '\t', '@', '£'];
  let seed = 7;
  const rand = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let i = 0; i < 1000; i++) {
    const len = rand(i % 10 === 0 ? 700 : 340);
    let s = '';
    for (let k = 0; k < len; k++) s += pool[rand(pool.length)];
    await agrees(s);
  }
});

/* ── what the week's care texts cost ── */
const at = (iso) => new Date(iso).toISOString();
await db.query(`insert into public.sms_messages (to_number, body, direction, status, channel, created_at) values
  ('5550000001', $1, 'out', 'MassText', 'care', $3),   -- the staff digest, dash and apostrophes as typed
  ('5550000002', $2, 'out', 'MassText', 'care', $3),
  ('5550000003', $2, 'out', 'Failed',   'care', $3),   -- refused: never billed
  ('5550000004', $2, 'out', 'Blocked',  'care', $3),
  ('5550000005', 'Update: Sam is home', 'in', 'Received', 'care', $3),
  ('5550000006', $2, 'out', 'MassText', 'care', $4),   -- last week
  ('5550000007', $2, 'out', 'MassText', 'sms',  $3)    -- the congregation's: the app counts those itself
`, [
  'Bethesda Cares — 8:00 AM\n' + 'Sam’s surgery went well. '.repeat(12),
  'Deacon alert: a family needs a call today.',
  at('2026-10-27T13:00:00Z'), at('2026-10-20T13:00:00Z'),
]);
const SINCE = at('2026-10-25T11:00:00Z');   // Sunday 7:00 AM, Columbus time
const careDigest = 'Bethesda Cares — 8:00 AM\n' + 'Sam’s surgery went well. '.repeat(12);

await t('staff get the week’s care texts as two numbers, out and in, and nothing else', async () => {
  const r = await as('authenticated', people.office, `select public.sms_care_segments($1) as c`, [SINCE]);
  assert.ok(!r.error, r.error);
  const c = r.rows[0].c;
  assert.deepStrictEqual(Object.keys(c).sort(), ['in', 'out']);
  const expectOut = smsCost(toGsm(careDigest)).segments + smsCost(toGsm('Deacon alert: a family needs a call today.')).segments;
  assert.strictEqual(Number(c.out), expectOut);   // refused texts, last week and the congregation's left out
  assert.strictEqual(Number(c.in), 1);
});

await t('the staff digest’s words stay hidden from the same person', async () => {
  const r = await as('authenticated', people.office, `select count(*)::int as n from public.sms_messages where channel = 'care'`);
  assert.strictEqual(r.rows[0].n, 0);
});

await t('nobody but active staff learns anything', async () => {
  for (const who of ['gone', 'member']) {
    const r = await as('authenticated', people[who], `select public.sms_care_segments($1) as c`, [SINCE]);
    assert.ok(!r.error, r.error);
    assert.deepStrictEqual(r.rows[0].c, { out: 0, in: 0 });
  }
  const anon = await as('anon', {}, `select public.sms_care_segments($1) as c`, [SINCE]);
  assert.match(anon.error || '', /permission denied/);
});

console.log(`\n${ok} checks passed`);
