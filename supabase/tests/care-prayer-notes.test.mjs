// Prayer list notes: supabase/care-prayer-notes.sql. A note runs to 1,000 characters, and running the
// file over a church that already has the 300-character tables lets the longer notes in.
// Made-up people and notes throughout.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { supabaseLikeDb, SUPA } from './_pg.mjs';

let ok = 0;
const t = async (name, fn) => { await fn(); ok++; console.log('  ✓', name); };
const SQL = fs.readFileSync(path.join(SUPA, 'care-prayer-notes.sql'), 'utf8');
/* The file as it was before the longer notes, when git has it: the tables a church already has. */
let OLD = null;
try {
  OLD = execFileSync('git', ['show', '2f2723f:supabase/care-prayer-notes.sql'], { cwd: SUPA, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
} catch { /* not a checkout with that history */ }

console.log('\n── care-prayer-notes.sql ──');

const { db } = await supabaseLikeDb({ migrate: false });
const { rows: [m] } = await db.query(`insert into care_members (name) values ('Martha Greene') returning id`);
const note = n => 'Surgery Thursday, then rest at home. '.repeat(40).slice(0, n);

if (OLD) {
  await t('a church on the 300-character tables keeps its notes when the file runs again', async () => {
    await db.exec(OLD);
    await db.query(`insert into care_prayer_notes (member_id, note) values ($1, $2)`, [m.id, note(300)]);
    await assert.rejects(db.query(`update care_prayer_notes set note = $1`, [note(301)]));
    await db.exec(SQL);
    const { rows } = await db.query(`select length(note) as n from care_prayer_notes`);
    assert.strictEqual(rows[0].n, 300);
  });
} else {
  await db.exec(SQL);
}

await t('runs twice over', async () => {
  await db.exec(SQL);
  await db.exec(SQL);
});

await t('a note on someone in care runs to 1,000 characters, and no further', async () => {
  await db.query(`insert into care_prayer_notes (member_id, note) values ($1, $2)
                  on conflict (member_id) do update set note = excluded.note`, [m.id, note(1000)]);
  await assert.rejects(db.query(`update care_prayer_notes set note = $1`, [note(1001)]));
  await assert.rejects(db.query(`update care_prayer_notes set note = ''`));
});

await t('so does a note on someone added by hand, which may also be left empty', async () => {
  await db.query(`insert into care_prayer_extras (name, note) values ('Sam Roe', $1), ('Ann Poe', null)`, [note(1000)]);
  await assert.rejects(db.query(`insert into care_prayer_extras (name, note) values ('Lee Doe', $1)`, [note(1001)]));
});

await t('one length check each, not the old one beside the new', async () => {
  const { rows } = await db.query(`
    select t.relname as tbl, pg_get_constraintdef(con.oid) as def from pg_constraint con
      join pg_class t on t.oid = con.conrelid
     where t.relname in ('care_prayer_notes', 'care_prayer_extras') and con.contype = 'c'
       and pg_get_constraintdef(con.oid) ilike '%length(note)%' order by 1`);
  assert.strictEqual(rows.length, 2);
  for (const r of rows) assert.match(r.def, /1000/);
});

console.log(`\n${ok} checks passed`);
