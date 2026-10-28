// Resolving an unpaid dinner balance: supabase/dinner-unpaid-resolve.sql, over the check-ins of
// dinner-checkin.sql. Admins only, a description always, only where something is unpaid, and it can
// be put back. Made-up people and money throughout.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { supabaseLikeDb, SUPA } from './_pg.mjs';

let ok = 0;
const t = async (name, fn) => { await fn(); ok++; console.log('  ✓', name); };
const read = f => fs.readFileSync(path.join(SUPA, f), 'utf8').replace(/^\s*--.*$/gm, '');
const SQL = read('dinner-unpaid-resolve.sql');

console.log('\n── dinner-unpaid-resolve.sql ──');

const { db, as } = await supabaseLikeDb({ migrate: false });
await db.exec(read('dinner-checkin.sql'));

const people = {};
async function person(key, role) {
  const { rows: [u] } = await db.query(`insert into auth.users (email) values ($1) returning id`, [`${key}@example.org`]);
  await db.query(`insert into public.staff (id, name, role, active) values ($1, $2, $3, true)`, [u.id, key === 'admin' ? 'Pat Admin' : 'Sam Staff', role]);
  people[key] = { sub: u.id, role: 'authenticated' };
}
await person('admin', 'Admin');
await person('staff', 'Staff');

const checkin = async (key, due, payments) => (await db.query(
  `insert into dinner_checkins (night, person_key, name, plates, payments, due) values ('2026-10-28', $1, $2, 4, $3, $4) returning id`,
  [key, `Person ${key}`, JSON.stringify(payments), due])).rows[0].id;
const owes = await checkin('5550100001', 20, [{ amount: 5, method: 'cash' }]);
const square = await checkin('5550100002', 10, [{ amount: 10, method: 'card' }]);
const row = async id => (await db.query(`select * from dinner_checkins where id = $1`, [id])).rows[0];

await t('applies cleanly, twice over', async () => {
  await db.exec(SQL);
  await db.exec(SQL);
});

await t('an admin resolves what is unpaid, and it keeps who, when and what happened', async () => {
  const r = await as('authenticated', people.admin, `select public.dinner_resolve_unpaid($1, $2) as at`, [owes, '  Paid the $15 in cash on Sunday  ']);
  assert.ok(!r.error, r.error);
  const c = await row(owes);
  assert.ok(c.unpaid_resolved_at);
  assert.strictEqual(c.unpaid_resolved_by, people.admin.sub);
  assert.strictEqual(c.unpaid_resolved_name, 'Pat Admin');
  assert.strictEqual(c.unpaid_resolved_note, 'Paid the $15 in cash on Sunday');
  assert.strictEqual(Number(c.due), 20, 'the money itself is left as it was');
  assert.strictEqual(c.payments.length, 1);
});

await t('it can be put back as unpaid', async () => {
  const r = await as('authenticated', people.admin, `select public.dinner_reopen_unpaid($1)`, [owes]);
  assert.ok(!r.error, r.error);
  const c = await row(owes);
  assert.deepStrictEqual([c.unpaid_resolved_at, c.unpaid_resolved_by, c.unpaid_resolved_name, c.unpaid_resolved_note], [null, null, null, null]);
});

await t('a description is required', async () => {
  for (const note of ['', '   ', 'ok', null]) {
    const r = await as('authenticated', people.admin, `select public.dinner_resolve_unpaid($1, $2)`, [owes, note]);
    assert.match(r.error || '', /Say what happened/);
  }
  assert.strictEqual((await row(owes)).unpaid_resolved_at, null);
});

await t('only where something is unpaid', async () => {
  const r = await as('authenticated', people.admin, `select public.dinner_resolve_unpaid($1, $2)`, [square, 'Nothing to say']);
  assert.match(r.error || '', /Nothing is unpaid/);
});

await t('staff who are not admins, and anyone signed out, cannot', async () => {
  const r = await as('authenticated', people.staff, `select public.dinner_resolve_unpaid($1, $2)`, [owes, 'Paid later']);
  assert.match(r.error || '', /Only an admin/);
  const back = await as('authenticated', people.staff, `select public.dinner_reopen_unpaid($1)`, [owes]);
  assert.match(back.error || '', /Only an admin/);
  const anon = await as('anon', {}, `select public.dinner_resolve_unpaid($1, $2)`, [owes, 'Paid later']);
  assert.match(anon.error || '', /permission denied/);
  assert.strictEqual((await row(owes)).unpaid_resolved_at, null);
});

console.log(`\n${ok} checks passed`);
