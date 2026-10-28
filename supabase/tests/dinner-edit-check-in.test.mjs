// Fixing a check-in from a computer: supabase/dinner-edit-check-in.sql, over dinner-checkin.sql's check-ins
// and prepaid money. Admins only; what is due, prepaid spent, credit and the person's balance all follow,
// as at the iPad. Made-up people and money throughout.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { supabaseLikeDb, SUPA } from './_pg.mjs';

let ok = 0;
const t = async (name, fn) => { await fn(); ok++; console.log('  ✓', name); };
const read = f => fs.readFileSync(path.join(SUPA, f), 'utf8').replace(/^\s*--.*$/gm, '');
const SQL = read('dinner-edit-check-in.sql');

console.log('\n── dinner-edit-check-in.sql ──');

const { db, as } = await supabaseLikeDb({ migrate: false });
await db.exec(read('dinner-checkin.sql'));
await db.exec(read('dinner-togo-done.sql'));
await db.exec(read('dinner-unpaid-resolve.sql'));

const people = {};
async function person(key, role) {
  const { rows: [u] } = await db.query(`insert into auth.users (email) values ($1) returning id`, [`${key}@example.org`]);
  await db.query(`insert into public.staff (id, name, role, active) values ($1, $2, $3, true)`, [u.id, key === 'admin' ? 'Pat Admin' : 'Sam Staff', role]);
  people[key] = { sub: u.id, role: 'authenticated' };
}
await person('admin', 'Admin');
await person('staff', 'Staff');

const ok1 = r => { assert.ok(!r.error, r.error); return r.rows[0]; };
const member = async (name, prepaid = 0) => {
  const { rows: [m] } = await db.query(`insert into church_members (name) values ($1) returning id`, [name]);
  if (prepaid) ok1(await as('authenticated', people.admin, `select public.dinner_prepaid_change($1, $2, 'Check')`, [m.id, prepaid]));
  return m.id;
};
const balance = async id => Number((await db.query(`select dinner_prepaid from church_members where id = $1`, [id])).rows[0].dinner_prepaid);
const lines = async id => (await db.query(`select amount, note from dinner_prepaid_log where checkin_id = $1 order by amount`, [id])).rows
  .map(l => [Number(l.amount), l.note]);
let n = 0;
const checkIn = async (plates, payments, memberId = null, toGo = 0) => ok1(await as('authenticated', people.staff,
  `select * from public.dinner_check_in('2026-10-28', null, 'Dinner', $1, 'Person', $2, $3, $4, $5, $6)`,
  [`55501000${String(++n).padStart(2, '0')}`, plates, plates, toGo, JSON.stringify(payments), memberId]));
const edit = (who, id, { name = 'Person', plates, toGo = 0, payments }) => as('authenticated', people[who],
  `select * from public.dinner_edit_check_in($1, $2, $3, $4, $5)`, [id, name, plates, toGo, JSON.stringify(payments)]);

await t('applies cleanly, twice over', async () => {
  await db.exec(SQL);
  await db.exec(SQL);
});

await t('plates, plates to go, the name and what was paid change; what is due follows, and who changed it is kept', async () => {
  const c = await checkIn(4, [{ amount: 20, method: 'cash' }], null, 1);
  const r = ok1(await edit('admin', c.id, { name: 'Martha Greene', plates: 2, toGo: 2, payments: [{ amount: 5, method: 'cash' }, { amount: 5, method: 'card' }] }));
  assert.deepStrictEqual([r.name, r.plates, r.to_go, Number(r.due), Number(r.credit)], ['Martha Greene', 2, 2, 10, 0]);
  assert.deepStrictEqual(r.payments, [{ amount: 5, method: 'cash' }, { amount: 5, method: 'card' }]);
  assert.strictEqual(r.edited_by, people.admin.sub);
  assert.strictEqual(r.edited_by_name, 'Pat Admin');
  assert.ok(r.edited_at);
});

await t('prepaid money spent moves their balance by the difference, and the night’s history line is written again', async () => {
  const m = await member('Ann Bell', 30);
  const c = await checkIn(4, [{ amount: 20, method: 'prepaid' }], m);
  assert.strictEqual(await balance(m), 10);
  ok1(await edit('admin', c.id, { plates: 4, payments: [{ amount: 5, method: 'prepaid' }, { amount: 15, method: 'cash' }] }));
  assert.strictEqual(await balance(m), 25);
  assert.deepStrictEqual(await lines(c.id), [[-5, 'Dinner Oct 28']]);
  const r = (await db.query(`select prepaid_used from dinner_checkins where id = $1`, [c.id])).rows[0];
  assert.strictEqual(Number(r.prepaid_used), 5);
});

await t('credit for paying over follows too, and credit already spent cannot be taken back', async () => {
  const m = await member('Carl Dean');
  const c = await checkIn(4, [{ amount: 30, method: 'cash' }], m);
  assert.strictEqual(await balance(m), 10, '$10 over is credit');
  ok1(await edit('admin', c.id, { plates: 4, payments: [{ amount: 25, method: 'cash' }] }));
  assert.strictEqual(await balance(m), 5);
  assert.deepStrictEqual(await lines(c.id), [[5, 'Credit from dinner Oct 28']]);
  ok1(await as('authenticated', people.admin, `select public.dinner_prepaid_change($1, -5, 'Spent')`, [m]));
  const r = await edit('admin', c.id, { plates: 4, payments: [{ amount: 20, method: 'cash' }] });
  assert.match(r.error || '', /already used the \$5\.00 credit/);
  assert.strictEqual(await balance(m), 0);
});

await t('the iPad’s rules still hold: prepaid only up to what is due, and only as much as they have', async () => {
  const m = await member('June Akers', 10);
  const c = await checkIn(2, [{ amount: 10, method: 'cash' }], m);
  assert.match((await edit('admin', c.id, { plates: 2, payments: [{ amount: 15, method: 'prepaid' }] })).error || '', /only pay what is due \(\$10\.00\)/);
  ok1(await as('authenticated', people.admin, `select public.dinner_prepaid_change($1, -6, 'Moved')`, [m]));
  assert.match((await edit('admin', c.id, { plates: 2, payments: [{ amount: 10, method: 'prepaid' }] })).error || '', /only have \$4\.00 prepaid/);
  assert.strictEqual(await balance(m), 4, 'nothing moved');
});

await t('someone not in the Directory has no account for prepaid money or credit', async () => {
  const c = await checkIn(1, [{ amount: 5, method: 'cash' }]);
  assert.match((await edit('admin', c.id, { plates: 1, payments: [{ amount: 5, method: 'prepaid' }] })).error || '', /no prepaid money/);
  assert.match((await edit('admin', c.id, { plates: 1, payments: [{ amount: 10, method: 'cash' }] })).error || '', /no account for the \$5\.00 extra/);
});

await t('paid in full, a resolved balance is no longer resolved; still short, it stays resolved', async () => {
  const c = await checkIn(4, [{ amount: 5, method: 'cash' }]);
  ok1(await as('authenticated', people.admin, `select public.dinner_resolve_unpaid($1, 'Pays on Sunday')`, [c.id]));
  let r = ok1(await edit('admin', c.id, { plates: 4, payments: [{ amount: 10, method: 'cash' }] }));
  assert.strictEqual(r.unpaid_resolved_note, 'Pays on Sunday');
  r = ok1(await edit('admin', c.id, { plates: 4, payments: [{ amount: 20, method: 'cash' }] }));
  assert.deepStrictEqual([r.unpaid_resolved_at, r.unpaid_resolved_note], [null, null]);
});

await t('a plate no longer to go is no longer marked ready', async () => {
  const c = await checkIn(2, [{ amount: 10, method: 'cash' }], null, 1);
  ok1(await as('authenticated', people.staff, `select public.dinner_to_go_done($1, true)`, [c.id]));
  const r = ok1(await edit('admin', c.id, { plates: 2, toGo: 0, payments: [{ amount: 10, method: 'cash' }] }));
  assert.strictEqual(r.to_go_done_at, null);
});

await t('plates and amounts are checked', async () => {
  const c = await checkIn(2, [{ amount: 10, method: 'cash' }]);
  assert.match((await edit('admin', c.id, { plates: 0, payments: [] })).error || '', /Check the plates/);
  assert.match((await edit('admin', c.id, { plates: 2, toGo: 3, payments: [] })).error || '', /plates to go/);
  assert.match((await edit('admin', c.id, { plates: 2, payments: [{ amount: -5, method: 'cash' }] })).error || '', /Check the amount/);
  assert.match((await edit('admin', c.id, { plates: 2, payments: [{ amount: 5, method: 'venmo' }] })).error || '', /Unknown way to pay/);
});

await t('only admins', async () => {
  const c = await checkIn(2, [{ amount: 10, method: 'cash' }]);
  assert.match((await edit('staff', c.id, { plates: 1, payments: [] })).error || '', /Only an admin/);
  const anon = await as('anon', {}, `select public.dinner_edit_check_in($1, 'x', 1, 0, '[]')`, [c.id]);
  assert.match(anon.error || '', /permission denied/);
  assert.strictEqual((await db.query(`select plates from dinner_checkins where id = $1`, [c.id])).rows[0].plates, 2);
});

console.log(`\n${ok} checks passed`);
