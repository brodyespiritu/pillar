// Scheduled emails — the prayer list, sent later: supabase/scheduled-emails.sql (who may schedule and
// cancel, and the every-minute schedule borrowing the Cares job's secret). Made-up people; nothing is sent.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { supabaseLikeDb, SUPA } from './_pg.mjs';

let ok = 0;
const t = async (name, fn) => { await fn(); ok++; console.log('  ✓', name); };
const SQL = fs.readFileSync(path.join(SUPA, 'scheduled-emails.sql'), 'utf8');
const CARE_EMAILS = fs.readFileSync(path.join(SUPA, 'care-emails.sql'), 'utf8');   // can_send_care_updates()

console.log('\n── scheduled-emails.sql ──');

const { db, as } = await supabaseLikeDb({ migrate: false });
await db.exec(`alter table public.staff add column if not exists permissions jsonb not null default '{}'::jsonb;`);
await db.exec(CARE_EMAILS);

const people = {};
async function person(key, { role = 'Staff', careUpdates, active = true } = {}) {
  const { rows: [u] } = await db.query(`insert into auth.users (email, raw_app_meta_data) values ($1, '{}') returning id`, [`${key}@example.org`]);
  await db.query(`insert into public.staff (id, name, role, permissions, active) values ($1, $2, $3, $4, $5)`,
    [u.id, key, role, JSON.stringify(careUpdates ? { careUpdates: true } : {}), active]);
  people[key] = { sub: u.id, role: 'authenticated' };
}
await person('admin', { role: 'Admin' });
await person('sender', { careUpdates: true });
await person('plain');

/* pg_cron isn't in PGlite: a stand-in with its job table and the two calls the file makes. */
await db.exec(`
  create schema cron;
  create table cron.job (jobid serial primary key, jobname text unique, schedule text, command text, active boolean default true);
  create function cron.schedule(n text, s text, c text) returns bigint language sql as
    $$ insert into cron.job (jobname, schedule, command) values (n, s, c)
       on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command returning jobid $$;
  create function cron.unschedule(n text) returns boolean language sql as
    $$ delete from cron.job where jobname = n returning true $$;
`);

await t('refuses until the Cares schedule exists', async () => {
  await assert.rejects(db.exec(SQL), /cares-recap-schedule\.sql first/);
});

await t('applies cleanly, twice over, with an every-minute job borrowing the Cares call and secret', async () => {
  const cares = `select net.http_post(url := 'https://x.supabase.co/functions/v1/cares-recap',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer s3cret'), body := '{}'::jsonb);`;
  await db.query(`select cron.schedule('cares-alerts', '0,30 * * * *', $1)`, [cares]);
  await db.exec(SQL);
  await db.exec(SQL);
  const { rows: [job] } = await db.query(`select schedule, command from cron.job where jobname = 'scheduled-emails'`);
  assert.strictEqual(job.schedule, '* * * * *');
  assert.match(job.command, /\/functions\/v1\/send-scheduled-emails'/);
  assert.match(job.command, /Bearer s3cret/);
});

const row = (who, at = "now() + interval '1 day'") => as('authenticated', people[who],
  `insert into scheduled_emails (send_at, group_name, subject, text_body, html_body, created_by, status)
   values (${at}, 'Prayer List', 'Prayer list — Tue, Oct 27', 'Please keep these in your prayers:', '<p>x</p>', $1, 'scheduled') returning id`,
  [people[who].sub]);

await t('whoever may email the prayer list can schedule one; other staff can’t', async () => {
  assert.strictEqual((await row('sender')).rows?.length, 1);
  assert.strictEqual((await row('admin')).rows?.length, 1);
  assert.ok((await row('plain')).error);
});

await t('not in the past, and not in someone else’s name', async () => {
  assert.ok((await row('sender', "now() - interval '1 hour'")).error);
  const theirs = await as('authenticated', people.sender,
    `insert into scheduled_emails (send_at, group_name, subject, text_body, html_body, created_by)
     values (now() + interval '1 day', 'Prayer List', 's', 't', 'h', $1) returning id`, [people.admin.sub]);
  assert.ok(theirs.error);
});

await t('staff can see what is waiting; the public can’t', async () => {
  assert.strictEqual((await as('authenticated', people.plain, `select id from scheduled_emails`)).rows.length, 2);
  const anon = await as('anon', {}, `select id from scheduled_emails`);
  assert.ok(anon.error || anon.rows.length === 0);
});

await t('one still waiting can be cancelled — and only cancelled; one already gone can’t', async () => {
  const { rows: [r] } = await db.query(`select id from scheduled_emails order by created_at limit 1`);
  assert.strictEqual((await as('authenticated', people.plain, `update scheduled_emails set status = 'cancelled' where id = $1 returning id`, [r.id])).rows?.length ?? 0, 0);
  assert.ok((await as('authenticated', people.sender, `update scheduled_emails set status = 'sent' where id = $1 returning id`, [r.id])).error);
  assert.strictEqual((await as('authenticated', people.sender, `update scheduled_emails set status = 'cancelled' where id = $1 returning id`, [r.id])).rows.length, 1);
  await db.query(`update scheduled_emails set status = 'sent' where id <> $1`, [r.id]);
  const gone = await as('authenticated', people.admin, `update scheduled_emails set status = 'cancelled' where status = 'sent' returning id`);
  assert.strictEqual(gone.rows?.length ?? 0, 0);
});

console.log(`\n${ok} checks passed`);
