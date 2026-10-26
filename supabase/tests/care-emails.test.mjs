// Care emails, as care updates happen: supabase/care-emails.sql (who may switch them on and pick the group),
// care-emails-schedule.sql (the cron job, borrowing the Cares job's secret),
// functions/_shared/careEmail.ts (what the email says) and churchClock.ts (when it covers).
// Made-up people throughout; nothing is sent.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { supabaseLikeDb, SUPA } from './_pg.mjs';

let ok = 0;
const t = async (name, fn) => { await fn(); ok++; console.log('  ✓', name); };
const SQL = fs.readFileSync(path.join(SUPA, 'care-emails.sql'), 'utf8');
const SCHEDULE = fs.readFileSync(path.join(SUPA, 'care-emails-schedule.sql'), 'utf8');
const mail = await import(pathToFileURL(path.join(SUPA, 'functions/_shared/careEmail.ts')).href);
const clock = await import(pathToFileURL(path.join(SUPA, 'functions/_shared/churchClock.ts')).href);
const digest = await import(pathToFileURL(path.join(SUPA, 'functions/_shared/careDigest.ts')).href);

console.log('\n── care-emails.sql ──');

const { db, as } = await supabaseLikeDb({ migrate: false });
await db.exec(`alter table public.staff add column if not exists permissions jsonb not null default '{}'::jsonb;`);

const people = {};
async function person(key, { role = 'Staff', careUpdates, member = false, active = true } = {}) {
  const meta = member ? { bbc_member_id: 'm-1' } : {};
  const { rows: [u] } = await db.query(`insert into auth.users (email, raw_app_meta_data) values ($1, $2) returning id`,
    [`${key}@example.org`, JSON.stringify(meta)]);
  await db.query(`insert into public.staff (id, name, role, permissions, active) values ($1, $2, $3, $4, $5)`,
    [u.id, key, role, JSON.stringify(careUpdates ? { careUpdates: true } : {}), active]);
  people[key] = { sub: u.id, role: 'authenticated' };
}
await person('admin', { role: 'Admin' });
await person('sender', { careUpdates: true });
await person('plain');
await person('gone', { careUpdates: true, active: false });
await person('memberLogin', { role: 'Admin', member: true });

await t('applies cleanly, twice over, and starts switched off with one row', async () => {
  await db.exec(SQL);
  await db.exec(SQL);
  const { rows } = await db.query(`select enabled, group_name, count(*) over () as n from care_email_settings`);
  assert.deepStrictEqual(rows, [{ enabled: false, group_name: null, n: 1 }]);
});

await t('any active staff member can see whether they are on; the public cannot', async () => {
  for (const k of ['admin', 'sender', 'plain']) {
    assert.strictEqual((await as('authenticated', people[k], `select enabled from care_email_settings`)).rows.length, 1, k);
  }
  assert.strictEqual((await as('authenticated', people.gone, `select enabled from care_email_settings`)).rows.length, 0);
  const anon = await as('anon', {}, `select enabled from care_email_settings`);
  assert.ok(anon.error || anon.rows.length === 0);
});

await t('only admins and staff who may email care updates can switch them or change the group', async () => {
  const flip = (k, on) => as('authenticated', people[k],
    `update care_email_settings set enabled = $1, group_name = 'Care Team' where id = 1 returning enabled`, [on]);
  assert.strictEqual((await flip('sender', true)).rows.length, 1);
  assert.strictEqual((await flip('admin', false)).rows.length, 1);
  for (const k of ['plain', 'gone', 'memberLogin']) assert.strictEqual((await flip(k, true)).rows?.length ?? 0, 0, k);
  const { rows: [s] } = await db.query(`select enabled from care_email_settings`);
  assert.strictEqual(s.enabled, false);
});

await t('Care Team and no other group: the Prayer List is refused, even by the service role', async () => {
  for (const g of ['Prayer List', 'prayer list', 'greeters', 'Deacons', 'Care Team ', 'care team']) {
    const r = await as('service_role', {}, `update care_email_settings set group_name = $1 where id = 1`, [g]);
    assert.match(r.error || '', /care_team_only|check/, g);
  }
  assert.ok(!(await as('service_role', {}, `update care_email_settings set group_name = 'Care Team' where id = 1`)).error);
  assert.ok(!(await as('service_role', {}, `update care_email_settings set group_name = null where id = 1`)).error);
});

await t('there is only ever the one setting: no second row, none removed', async () => {
  assert.ok((await as('authenticated', people.admin, `insert into care_email_settings (id, enabled) values (2, true)`)).error);
  assert.match((await as('service_role', {}, `insert into care_email_settings (id) values (2)`)).error || '', /check/);
  await as('authenticated', people.admin, `delete from care_email_settings`);
  assert.strictEqual((await db.query(`select 1 from care_email_settings`)).rows.length, 1);
});

await t('the send log is written by the function alone, once per slot, and read by staff', async () => {
  assert.ok(!(await as('service_role', {}, `insert into care_email_sends (sent_on, slot) values ('2026-10-25', 480)`)).error);
  assert.match((await as('service_role', {}, `insert into care_email_sends (sent_on, slot) values ('2026-10-25', 480)`)).error || '', /duplicate|unique/);
  assert.ok((await as('authenticated', people.admin, `insert into care_email_sends (sent_on, slot) values ('2026-10-25', 960)`)).error);
  assert.strictEqual((await as('authenticated', people.plain, `select * from care_email_sends`)).rows.length, 1);
});

await t('sent_through starts where the last 8:00 / 4:00 email stopped, and running it again leaves it', async () => {
  await db.query(`update care_email_settings set sent_through = null`);
  await db.exec(SQL);
  const read = async () => new Date((await db.query(`select sent_through from care_email_settings`)).rows[0].sent_through).toISOString();
  assert.strictEqual(await read(), '2026-10-25T12:00:00.000Z');   // the 8:00 AM send logged above, Columbus time
  await db.query(`update care_email_settings set sent_through = '2026-10-26T13:05:00Z'`);
  await db.exec(SQL);
  assert.strictEqual(await read(), '2026-10-26T13:05:00.000Z');
});

console.log('\n── care-emails-schedule.sql ──');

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
  await assert.rejects(db.exec(SCHEDULE), /cares-recap-schedule\.sql first/);
});

await t('every minute, borrowing the Cares job’s call, secret and all, pointed at care-emails; safe to run twice', async () => {
  const cares = `select net.http_post(url := 'https://x.supabase.co/functions/v1/cares-recap',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer s3cret'), body := '{}'::jsonb);`;
  await db.query(`select cron.schedule('cares-alerts', '0,30 * * * *', $1)`, [cares]);
  await db.exec(SCHEDULE);
  await db.exec(SCHEDULE);
  const { rows } = await db.query(`select jobname, schedule, command from cron.job order by jobname`);
  assert.strictEqual(rows.length, 2);
  const job = rows.find(r => r.jobname === 'care-emails');
  assert.strictEqual(job.schedule, '* * * * *');
  assert.match(job.command, /\/functions\/v1\/care-emails'/);
  assert.match(job.command, /Bearer s3cret/);
  assert.match(rows.find(r => r.jobname === 'cares-alerts').command, /\/functions\/v1\/cares-recap'/);
});

console.log('\n── careEmail.ts ──');

const day = new Date(2026, 9, 25, 8, 0);   // Sunday, October 25, 2026, 8:00 AM (wall clock)
const at = new Date(2026, 9, 26, 9, 14);   // Monday, October 26, 2026, 9:14 AM (wall clock), when one goes

/* A care text's line for someone, as the email lists it: without the "- " it starts with. */
const said = line => line.trim().replace(/^-\s*/, '');
const sample = {
  added: [{ full_name: 'Mary Smith', category: 'Hospitalized', priority: 'High', hospital_name: 'Piedmont Columbus',
    room_number: '412', admission_date: '2026-10-24', care_notes: 'Fell at home' }],
  updates: [{ name: 'Carl Ott', where: '', notes: 'Doing better, asked for prayer.' }],
  edited: [{ name: 'Ann Reed', details: 'Room: 210' }],
};

await t('nothing changed, nothing to send', async () => {
  assert.strictEqual(mail.careEmail({ at }), null);
});

await t('what just changed, in the words the care texts use: added, updates, edited; confidential to the group', async () => {
  const m = mail.careEmail({ ...sample, at, group: 'Care Team' });
  assert.strictEqual(m.text, [
    'Care update — Monday, October 26, 9:14 AM',
    `ADDED\n• ${said(digest.renderAdded(sample.added[0]))}`,
    `UPDATES\n• ${said(digest.renderUpdate(sample.updates[0]))}`,
    `EDITED\n• ${said(digest.renderEdit(sample.edited[0]))}`,
    "Confidential pastoral care information for Care Team. Please don't forward it.\n\nBethesda Baptist Church",
  ].join('\n\n'));
  assert.ok(m.text.includes('ADDED\n• Mary Smith - Hospitalized (High priority). Piedmont Columbus, Rm 412'));
  assert.strictEqual(m.people, 3);
  assert.strictEqual(m.subject, 'Care update — Mary Smith, Carl Ott and 1 more');
});

await t('the subject names who it is about', async () => {
  assert.strictEqual(mail.careEmail({ updates: sample.updates, at }).subject, 'Care update — Carl Ott');
  assert.strictEqual(mail.careEmail({ added: sample.added, updates: sample.updates, at }).subject, 'Care update — Mary Smith and Carl Ott');
});

await t('the daily summary stays with the 8 AM and 4 PM texts: no Ongoing, no Today', async () => {
  const hospital = [{ full_name: 'Bob Hale', category: 'Hospitalized' }];
  assert.strictEqual(mail.careEmail({ ongoing: hospital, events: [{ member: { full_name: 'Bob Hale' } }], at }), null);
  const m = mail.careEmail({ edited: sample.edited, ongoing: hospital, at });
  assert.ok(!/ONGOING|TODAY|Bob Hale/.test(m.text));
});

await t('an email waits for ten quiet minutes, so a burst goes as one', async () => {
  assert.strictEqual(mail.SETTLE_MS, 10 * 60 * 1000);
});

await t('the HTML can’t be bent by what someone typed', async () => {
  const m = mail.careEmail({ updates: [{ name: '<b>Eve</b>', notes: '"surgery" & <script>x</script>' }], at });
  assert.ok(m.html.includes('&lt;b&gt;Eve&lt;/b&gt;'));
  assert.ok(m.html.includes('&quot;surgery&quot; &amp; &lt;script&gt;x&lt;/script&gt;'));
  assert.ok(!/<script>|<b>Eve/.test(m.html));
});

console.log('\n── churchClock.ts ──');

await t('8 AM covers since 4 PM yesterday, 4 PM since 8 AM, in Columbus time', async () => {
  const am = clock.windowFor(day, 480, [480, 960]);
  assert.strictEqual(am.start.toISOString(), '2026-10-24T20:00:00.000Z');
  assert.strictEqual(am.end.toISOString(), '2026-10-25T12:00:00.000Z');
  const pm = clock.windowFor(day, 960, [480, 960]);
  assert.strictEqual(pm.start.toISOString(), '2026-10-25T12:00:00.000Z');
  assert.strictEqual(pm.end.toISOString(), '2026-10-25T20:00:00.000Z');
});

await t('the morning after the clocks go back still starts at 4 PM the day before', async () => {
  const w = clock.windowFor(new Date(2026, 10, 2, 8, 0), 480, [480, 960]);   // clocks went back Nov 1
  assert.strictEqual(w.start.toISOString(), '2026-11-01T21:00:00.000Z');   // 4 PM EST
  assert.strictEqual(w.end.toISOString(), '2026-11-02T13:00:00.000Z');     // 8 AM EST
});

await t('a send time stays open two hours, and nothing else is one', async () => {
  const at = (h, m) => clock.currentSlot(new Date(2026, 9, 25, h, m), [480, 960], 120);
  assert.strictEqual(at(8, 0), 480);
  assert.strictEqual(at(9, 30), 480);
  assert.strictEqual(at(10, 0), null);
  assert.strictEqual(at(16, 30), 960);
  assert.strictEqual(at(7, 30), null);
  assert.strictEqual(at(13, 0), null);
});

await t('the wall clock reads Columbus time whatever the server’s own zone', async () => {
  const w = clock.wallClock('America/New_York', new Date('2026-10-25T12:00:00Z'));
  assert.deepStrictEqual([w.getFullYear(), w.getMonth(), w.getDate(), w.getHours(), w.getMinutes()], [2026, 9, 25, 8, 0]);
});

console.log(`\n${ok} checks passed`);
