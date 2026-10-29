// No-charge plates at dinner check-in: supabase/dinner-checkin.sql and dinner-edit-check-in.sql. Plates
// given free are still plates served; what is due comes from the rest. Made-up people and money.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { supabaseLikeDb, SUPA } from './_pg.mjs';

let ok = 0;
const t = async (name, fn) => { await fn(); ok++; console.log('  ✓', name); };
const read = f => fs.readFileSync(path.join(SUPA, f), 'utf8').replace(/^\s*--.*$/gm, '');

console.log('\n── no-charge plates ──');

const { db, as } = await supabaseLikeDb({ migrate: false });
const people = {};
async function person(key, role) {
  const { rows: [u] } = await db.query(`insert into auth.users (email) values ($1) returning id`, [`${key}@example.org`]);
  await db.query(`insert into public.staff (id, name, role, active) values ($1, $2, $3, true)`, [u.id, key, role]);
  people[key] = { sub: u.id, role: 'authenticated' };
}

await t('the files apply cleanly, twice over', async () => {
  for (let i = 0; i < 2; i++) {
    await db.exec(read('dinner-checkin.sql'));
    await db.exec(read('dinner-togo-done.sql'));
    await db.exec(read('dinner-unpaid-resolve.sql'));
    await db.exec(read('dinner-edit-check-in.sql'));
  }
  const { rows } = await db.query(`select count(*)::int as n from pg_proc where proname in ('dinner_check_in', 'dinner_edit_check_in')`);
  assert.strictEqual(rows[0].n, 2, 'one of each, never two side by side');
});

await person('admin', 'Admin');
await person('staff', 'Staff');
const ok1 = r => { assert.ok(!r.error, r.error); return r.rows[0]; };
let n = 0;
const checkIn = (plates, payments, noCharge) => as('authenticated', people.staff,
  noCharge === undefined
    ? `select * from public.dinner_check_in('2026-10-29', null, 'Dinner', $1, 'Person', $2, $3, 0, $4, null)`
    : `select * from public.dinner_check_in('2026-10-29', null, 'Dinner', $1, 'Person', $2, $3, 0, $4, null, $5)`,
  [`55502000${String(++n).padStart(2, '0')}`, plates, plates, JSON.stringify(payments), ...(noCharge === undefined ? [] : [noCharge])]);

await t('no-charge plates are kept, and only the rest are charged for', async () => {
  const r = ok1(await checkIn(3, [{ amount: 10, method: 'cash' }], 1));
  assert.deepStrictEqual([r.plates, r.no_charge, Number(r.due), Number(r.credit)], [3, 1, 10, 0]);
});

await t('a family still pays $20 at most, counted on the plates charged for', async () => {
  const r = ok1(await checkIn(6, [{ amount: 20, method: 'card' }], 1));
  assert.strictEqual(Number(r.due), 20, '5 charged plates are still $20');
  const s = ok1(await checkIn(5, [{ amount: 15, method: 'cash' }], 2));
  assert.strictEqual(Number(s.due), 15, '3 charged plates are $15');
});

await t('every plate free: nothing is due, and nothing need be paid', async () => {
  const r = ok1(await checkIn(2, [], 2));
  assert.deepStrictEqual([r.no_charge, Number(r.due)], [2, 0]);
});

await t('no more free plates than plates, and never fewer than none', async () => {
  assert.match((await checkIn(2, [], 3)).error || '', /Check the no-charge plates/);
  assert.match((await checkIn(2, [], -1)).error || '', /Check the no-charge plates/);
});

await t('an iPad still on the version before checks people in as it did', async () => {
  const r = ok1(await checkIn(2, [{ amount: 10, method: 'cash' }]));
  assert.deepStrictEqual([r.no_charge, Number(r.due)], [0, 10]);
});

await t('Financials can fix them, and a fix that leaves them out keeps them', async () => {
  const c = ok1(await checkIn(4, [{ amount: 20, method: 'cash' }]));
  const edit = (args, sql) => as('authenticated', people.admin, sql, args);
  let r = ok1(await edit([c.id, JSON.stringify([{ amount: 15, method: 'cash' }])],
    `select * from public.dinner_edit_check_in($1, 'Person', 4, 0, $2, 1)`));
  assert.deepStrictEqual([r.no_charge, Number(r.due), Number(r.credit)], [1, 15, 0]);
  r = ok1(await edit([c.id, JSON.stringify([{ amount: 15, method: 'cash' }])],
    `select * from public.dinner_edit_check_in($1, 'Person', 4, 0, $2)`));
  assert.deepStrictEqual([r.no_charge, Number(r.due)], [1, 15], 'left out, still 1 free');
  assert.match((await edit([c.id, '[]'], `select * from public.dinner_edit_check_in($1, 'Person', 2, 0, $2, 3)`)).error || '',
    /Check the no-charge plates/);
});

console.log(`\n${ok} checks passed`);
