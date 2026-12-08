// End-to-end: the Information Update form (bethesda.rsvp/update) — the member-info-update Edge Function
// running on Node with the REAL SQL (member-app-auth.sql, then member-info-update.sql) in PGlite, and
// staff approving on Pillar's home page (member_update_review). Telnyx is a test double: nothing is texted.
//
// Run:   cd supabase/tests && node member-info-update.test.mjs
// Node 23.5+ (module.registerHooks, TypeScript type stripping). Takes ~1 minute: replies have floors.

import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { HERE, SUPA, supabaseLikeDb } from './_pg.mjs';

const STUB = pathToFileURL(path.join(HERE, 'supabase-js-stub.mjs')).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('npm:@supabase/supabase-js')) return { url: STUB, shortCircuit: true };
    return next(specifier, context);
  },
});

let pass = 0, fail = 0;
const ok = (cond, label, extra = '') => {
  if (cond) { pass++; if (process.env.VERBOSE) console.log(`  PASS  ${label}`); }
  else { fail++; console.log(`  FAIL  ${label} ${extra}`); }
};
const section = (t) => console.log(`\n── ${t}`);

// ── World ────────────────────────────────────────────────────────────────────
const { db, as, migrationError } = await supabaseLikeDb();
if (migrationError) { console.log('member-app-auth.sql failed:', migrationError); process.exit(1); }
// the Change Log, as admin-schema.sql makes it
await db.exec(`
  create table change_log (id uuid primary key default gen_random_uuid(), member_name text, action text, details text,
                           changed_by text, created_at timestamptz default now());
  alter table change_log enable row level security;
  create policy "staff read log" on change_log for select using ((select public.is_active_staff()));
`);
const SQL = fs.readFileSync(path.join(SUPA, 'member-info-update.sql'), 'utf8');
let sqlError = null;
try { await db.exec(SQL); await db.exec(SQL); } catch (e) { sqlError = e.message; }
ok(!sqlError, 'member-info-update.sql applies cleanly, twice', sqlError);
if (sqlError) { console.log(`\n${pass} passed, ${fail} failed`); process.exit(1); }

const stub = await import(STUB);
stub.world.db = db; stub.world.as = as;

const ENV = {
  SUPABASE_URL: 'http://pg.test', SUPABASE_SERVICE_ROLE_KEY: 'service-role', SUPABASE_ANON_KEY: 'anon-key',
  MEMBER_AUTH_KEY: Buffer.alloc(32, 7).toString('base64'),
  TELNYX_API_KEY: 'telnyx-key', TELNYX_FROM_NUMBER: '+17065550000',
  RESEND_API_KEY: 're_test', MEMBER_CODE_FROM: 'Bethesda Baptist Church <signin@bethesdaupdates.app>',
};
const handlers = {};
let current = null;
const pending = [];
globalThis.Deno = { env: { get: (k) => ENV[k] }, serve: (h) => { handlers[current] = h; } };
globalThis.EdgeRuntime = { waitUntil: (p) => pending.push(p) };
const settle = async () => { while (pending.length) await pending.shift(); };

const sent = [];
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body);
  if (String(url).startsWith('https://api.telnyx.com/')) {
    sent.push({ to: body.to, text: body.text, from: body.from });
    return new Response(JSON.stringify({ data: { id: 'msg_1' } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  throw new Error(`unexpected fetch ${url}`);
};

for (const name of ['member-info-update', 'member-verify-code']) {
  current = name;
  await import(pathToFileURL(path.join(SUPA, 'functions', name, 'index.ts')).href);
}

let ipCounter = 1;
async function call(fn, body, ip) {
  const req = new Request(`http://fn/${fn}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip || `203.0.113.${ipCounter}` },
    body: JSON.stringify(body ?? {}),
  });
  const t0 = Date.now();
  const res = await handlers[fn](req);
  const json = await res.json().catch(() => null);
  return { status: res.status, json, ms: Date.now() - t0 };
}
const info = (body, ip) => call('member-info-update', body, ip);
const lastCode = () => { const m = /\b(\d{6})\b/.exec(sent[sent.length - 1]?.text || ''); return m && m[1]; };
const one = async (sql, p = []) => (await db.query(sql, p)).rows[0];
const staffClaims = (id) => ({ sub: id, role: 'authenticated' });
/** A code for this number, straight from a fresh request (limits cleared between steps). */
async function codeFor(phone) {
  await db.query(`delete from app_rate_events where bucket like 'info-%'`);
  const before = sent.length;
  const r = await info({ action: 'request', phone }, `198.51.100.${++ipCounter}`);
  await settle();
  return r.status === 200 && sent.length > before ? lastCode() : null;
}
async function openFor(phone) {
  const code = await codeFor(phone);
  return info({ action: 'verify', phone, code }, `198.51.100.${++ipCounter}`);
}

// ── Seed ─────────────────────────────────────────────────────────────────────
async function member(fields) {
  const cols = Object.keys(fields);
  return (await one(`insert into church_members (${cols.join(',')}) values (${cols.map((_, i) => `$${i + 1}`).join(',')}) returning id`, Object.values(fields))).id;
}
const OLD_PHOTO = `data:image/jpeg;base64,${Buffer.from('old photo').toString('base64')}`;
const NEW_PHOTO = `data:image/jpeg;base64,${Buffer.from('a brand new photo').toString('base64')}`;
const M = {};
M.gary  = await member({ name: 'Gary Deacon', phone: '706-312-0130', family_id: 'H9', family_position: 'Head' });
M.alice = await member({ name: 'Alice Adams', email: 'alice@example.com', phone: '(706) 312-0101', family_id: 'H1', family_position: 'Head',
  birthday: '1960-03-15', gender: 'Female', marital_status: 'Married', address: '1 Oak St, Augusta, GA', tags: 'Choir, Deacons ,choir',
  date_joined: '1999-06-01', deacon_id: M.gary, photo_url: OLD_PHOTO, notes: 'PASTORAL-SECRET visit notes' });
// a photo put on before this form existed has no date
await db.query(`update church_members set photo_updated_at = null where id = $1`, [M.alice]);
M.al    = await member({ name: 'Al Adams', email: 'al@example.com', family_id: 'H1', family_position: 'Spouse' });
M.kid   = await member({ name: 'Kit Adams', family_id: 'H1', family_position: 'Child', birthday: '2015-01-01' });
M.john  = await member({ name: 'John Smith', phone: '706-312-0120', family_id: 'H2', family_position: 'Head' });
M.jane  = await member({ name: 'Jane Smith', phone: '706 312 0120', family_id: 'H2', family_position: 'Spouse' });
M.tim   = await member({ name: 'Tim Inactive', phone: '706-312-0140', status: 'Inactive' });
const STAFF = (await one(`insert into auth.users (email, email_confirmed_at) values ('pastor@church.test', now()) returning id`)).id;
await db.query(`insert into staff (id, name, active) values ($1, 'Pastor Paul', true)`, [STAFF]);
const OUTSIDER = (await one(`insert into auth.users (email, email_confirmed_at) values ('someone@else.test', now()) returning id`)).id;
await db.query(`update app_auth_settings set sms_enabled = true`);   // so app sign-in by text could be tried below

// ── Switched off ─────────────────────────────────────────────────────────────
section('the off switch');
await db.query(`update app_auth_settings set info_update_enabled = false`);
let r = await info({ action: 'request', phone: '7063120101' });
ok(r.status === 503 && r.json.error_code === 'unavailable' && sent.length === 0, 'switched off: refused, and nothing is texted', JSON.stringify(r.json));
await db.query(`update app_auth_settings set info_update_enabled = true`);
/* the function can go out before member-info-update.sql has run: with no switch yet, it stays off */
await db.query(`alter table app_auth_settings drop column info_update_enabled`);
r = await info({ action: 'request', phone: '7063120101' });
ok(r.status === 503 && r.json.error_code === 'unavailable' && sent.length === 0, 'before the SQL has run: refused, and nothing is texted', JSON.stringify(r.json));
await db.exec(SQL);
ok((await one(`select info_update_enabled from app_auth_settings`)).info_update_enabled === true, 'running the SQL turns it on');

// ── Asking for a code ────────────────────────────────────────────────────────
section('asking for a code');
r = await info({ action: 'request', phone: '706-312-0101 ext 4' });
ok(r.status === 400 && r.json.error_code === 'invalid_phone' && r.ms >= 590, 'not a mobile number → 400, at the same pace', JSON.stringify(r));
const rMember = await info({ action: 'request', phone: '(706) 312-0101' }, '198.51.100.1');
const rStranger = await info({ action: 'request', phone: '(706) 312-0999' }, '198.51.100.2');
const rInactive = await info({ action: 'request', phone: '(706) 312-0140' }, '198.51.100.3');
await settle();
ok(rMember.status === 200 && JSON.stringify(rMember.json) === JSON.stringify(rStranger.json) && JSON.stringify(rMember.json) === JSON.stringify(rInactive.json),
  'a member, a stranger and an inactive record get the same reply', JSON.stringify([rMember.json, rStranger.json]));
ok(rMember.ms >= 590 && rStranger.ms >= 590, 'every reply takes at least the floor');
ok(sent.length === 1 && sent[0].to === '+17063120101', 'only the member on file is texted', JSON.stringify(sent));
ok(/^\d{6} is your Bethesda Baptist Church code to update your info\. It expires in 10 minutes\. Never share it\.$/.test(sent[0].text), 'the text says what the code is for', sent[0].text);
ok(rMember.json.expires_in === 600 && rMember.json.resend_after === 60, 'codes last 10 minutes; another after a minute');
const aliceCode = lastCode();
const events = JSON.stringify((await db.query(`select * from member_auth_events`)).rows);
ok(!/7063120|alice|example\.com/i.test(events) && !events.includes(aliceCode), 'the audit trail holds no numbers or codes');
r = await info({ action: 'request', phone: '706.312.0101' }, '198.51.100.4');
ok(r.status === 429 && r.json.error_code === 'too_many_requests' && r.json.retry_after === 60, 'again within a minute → wait', JSON.stringify(r.json));

// ── Its codes are its own ────────────────────────────────────────────────────
section('a code for this form never signs anyone in to the app');
r = await call('member-verify-code', { identifier: '7063120101', mode: 'phone', code: aliceCode }, '198.51.100.5');
ok(r.status === 400 && r.json.error_code === 'invalid_code', 'the form’s code is refused by app sign-in', JSON.stringify(r.json));
ok((await one(`select count(*)::int n from church_members where auth_user_id is not null`)).n === 0, 'no app login was made');

// ── The code ─────────────────────────────────────────────────────────────────
section('checking the code');
const wrong = aliceCode === '000000' ? '111111' : '000000';
r = await info({ action: 'verify', phone: '7063120101', code: wrong }, '198.51.100.6');
ok(r.status === 400 && r.json.error_code === 'invalid_code' && r.ms >= 890, 'a wrong code → invalid_code, slowly');
r = await info({ action: 'verify', phone: '7063120999', code: '123456' }, '198.51.100.6');
ok(r.status === 400 && r.json.error_code === 'invalid_code', 'a number that never got a code looks the same');
r = await info({ action: 'verify', phone: '(706) 312-0101', code: aliceCode }, '198.51.100.6');
ok(r.status === 200 && r.json.status === 'ready' && typeof r.json.session === 'string' && r.json.session.length >= 40, 'the right code opens their record', JSON.stringify(r.json).slice(0, 200));
const alice = r.json;
const p = alice.profile;
ok(p.member_id === M.alice && p.name === 'Alice Adams' && p.phone === '(706) 312-0101' && p.email === 'alice@example.com'
  && p.address === '1 Oak St, Augusta, GA' && p.birthday === '1960-03-15' && p.gender === 'Female' && p.marital_status === 'Married'
  && p.photo_url === OLD_PHOTO && p.member_since === '1999-06-01', 'everything on their record, photo included', JSON.stringify(p).slice(0, 400));
ok(JSON.stringify(p.groups) === JSON.stringify(['Choir', 'Deacons']), 'their groups, each once', JSON.stringify(p.groups));
ok(p.deacon === 'Gary Deacon', 'their deacon by name');
ok(p.family.length === 2 && p.family[0].name === 'Al Adams' && p.family[0].position === 'Spouse' && p.family[1].name === 'Kit Adams'
  && Object.keys(p.family[0]).sort().join() === 'name,position', 'their family: names and places only', JSON.stringify(p.family));
ok(p.photo_updated_at === null, 'a photo already on file has no known date (so the form asks if it is recent)');
const flat = JSON.stringify(alice);
ok(!flat.includes('PASTORAL-SECRET') && !('notes' in p) && !('tags' in p) && !('status' in p) && !('app_login_email' in p),
  'never notes, raw tags, status or sign-in details');
ok(!('grant' in alice) && !('token_hash' in alice), 'no app sign-in token in the reply');
r = await info({ action: 'verify', phone: '7063120101', code: aliceCode }, '198.51.100.6');
ok(r.status === 400 && r.json.error_code === 'invalid_code', 'a code works once');
const sess = await one(`select token_hash, expires_at - now() > interval '50 minutes' as long_enough from member_update_sessions`);
ok(sess && /^[0-9a-f]{64}$/.test(sess.token_hash) && sess.token_hash !== alice.session && sess.long_enough, 'only the session’s hash is kept, for an hour');

// ── A family that shares a number ────────────────────────────────────────────
section('which one is you?');
r = await openFor('706-312-0120');
ok(r.status === 200 && r.json.status === 'choose' && r.json.people.length === 2 && r.json.people.map((x) => x.name).join() === 'Jane Smith,John Smith',
  'two adults on one number are asked which one', JSON.stringify(r.json));
const ticket = r.json.ticket;
r = await info({ action: 'choose', phone: '706-312-0120', ticket, choice: 1 });
ok(r.status === 200 && r.json.status === 'ready' && r.json.profile.member_id === M.jane, 'choosing opens that record');
const jane = r.json;
r = await info({ action: 'choose', phone: '706-312-0120', ticket, choice: 2 });
ok(r.status === 400 && r.json.error_code === 'ticket_expired', 'a choice is made once');
r = await call('member-verify-code', { identifier: '7063120120', mode: 'phone', ticket, choice: 2 });
ok(r.status === 400, 'and its ticket is no use to app sign-in');

// ── Sending changes ──────────────────────────────────────────────────────────
section('submitting');
r = await info({ action: 'submit', session: alice.session, values: { email: 'not an email', shoe_size: '9' } });
ok(r.status === 400 && r.json.error_code === 'invalid' && r.json.fields.email && r.json.fields.shoe_size, 'a bad line or one that isn’t the form’s → 400 with each named', JSON.stringify(r.json));
r = await info({ action: 'submit', session: alice.session, values: {}, photo: 'data:image/png;base64,AAAA' });
ok(r.status === 400 && r.json.fields.photo, 'a photo that isn’t a JPEG data URL → 400');
r = await info({ action: 'submit', session: alice.session, values: { phone: '706.312.0101', name: 'Alice  Adams' } });
ok(r.status === 200 && r.json.status === 'nothing', 'the same thing written another way is no change');
r = await info({ action: 'submit', session: alice.session, values: { phone: '706-312-0199', email: 'Alice.New@Example.com', birthday: '03/16/1960', address: '' }, photo: NEW_PHOTO, note: '  We have a new grandson.  ' });
ok(r.status === 200 && r.json.status === 'saved', 'changes are saved', JSON.stringify(r.json));
let req = await one(`select * from member_update_requests where member_id = $1 and status = 'pending'`, [M.alice]);
const byField = Object.fromEntries(req.changes.map((c) => [c.field, c]));
ok(req.changes.length === 4 && byField.phone.before === '(706) 312-0101' && byField.phone.after === '(706) 312-0199'
  && byField.email.after === 'alice.new@example.com' && byField.birthday.before === '1960-03-15' && byField.birthday.after === '1960-03-16'
  && byField.address.before === '1 Oak St, Augusta, GA' && byField.address.after === null, 'before and after of each changed line, tidied', JSON.stringify(req.changes));
ok(req.photo === NEW_PHOTO && req.note === 'We have a new grandson.' && req.reviewed_by === null, 'the photo and note are kept with it');
let rec = await one(`select phone, email, address, photo_url from church_members where id = $1`, [M.alice]);
ok(rec.phone === '(706) 312-0101' && rec.email === 'alice@example.com' && rec.photo_url === OLD_PHOTO, 'nothing reaches their record before staff approve');

r = await info({ action: 'submit', session: alice.session, values: { phone: '706-312-0199', marital_status: 'Widowed' }, photo: NEW_PHOTO });
ok(r.status === 200 && r.json.status === 'saved', 'sending again is fine');
const counts = await one(`select count(*) filter (where status = 'pending')::int pending, count(*) filter (where status = 'replaced')::int replaced
                            from member_update_requests where member_id = $1`, [M.alice]);
ok(counts.pending === 1 && counts.replaced === 1, 'the newer set replaces the one waiting', JSON.stringify(counts));
r = await openFor('7063120101');
ok(r.json.status === 'ready' && r.json.profile.pending && r.json.profile.pending.changes.length === 2 && r.json.profile.pending.photo === NEW_PHOTO,
  'coming back, they see what is still waiting', JSON.stringify(r.json.profile?.pending).slice(0, 200));

r = await info({ action: 'submit', session: jane.session, values: { gender: 'Female' } });
ok(r.status === 200 && r.json.status === 'saved', 'Jane sends hers');
r = await info({ action: 'submit', session: 'x'.repeat(43), values: { name: 'Mallory' } });
ok(r.status === 400 && r.json.error_code === 'session_expired', 'a made-up session gets nowhere');

// ── Who can see it ───────────────────────────────────────────────────────────
section('only staff see it, only the function writes it');
for (const [role, claims, label] of [['anon', {}, 'the public'], ['authenticated', staffClaims(OUTSIDER), 'a signed-in non-staff account']]) {
  let q = await as(role, claims, `select count(*)::int n from member_update_requests`);
  ok(q.error || q.rows[0].n === 0, `${label} reads no requests`, JSON.stringify(q));
  q = await as(role, claims, `select count(*)::int n from member_update_sessions`);
  ok(q.error, `${label} can’t touch sessions`, JSON.stringify(q));
  q = await as(role, claims, `insert into member_update_requests (member_id, note) values ($1, 'hi')`, [M.alice]);
  ok(q.error, `${label} can’t add a request`);
  q = await as(role, claims, `select public.app_info_profile($1)`, ['0'.repeat(64)]);
  ok(q.error, `${label} can’t call the function’s SQL`);
  q = await as(role, claims, `select public.member_update_review($1, true)`, [req.id]);
  ok(q.error, `${label} can’t approve`, JSON.stringify(q));
}
let q = await as('authenticated', staffClaims(STAFF), `select count(*)::int n from member_update_requests where status = 'pending'`);
ok(!q.error && q.rows[0].n === 2, 'staff read what is waiting', JSON.stringify(q));
q = await as('authenticated', staffClaims(STAFF), `update member_update_requests set status = 'approved'`);
ok(q.error || (await one(`select count(*)::int n from member_update_requests where status = 'approved'`)).n === 0, 'staff can’t mark one approved without approving it');

// ── Approve and Decline ──────────────────────────────────────────────────────
section('approve and decline');
req = await one(`select * from member_update_requests where member_id = $1 and status = 'pending'`, [M.alice]);
q = await as('authenticated', staffClaims(STAFF), `select public.member_update_review($1, true) v`, [req.id]);
ok(!q.error && q.rows[0].v.status === 'approved', 'staff approve', JSON.stringify(q));
rec = await one(`select phone, marital_status, photo_url, photo_updated_at, email, app_not_before from church_members where id = $1`, [M.alice]);
ok(rec.phone === '(706) 312-0199' && rec.marital_status === 'Widowed' && rec.photo_url === NEW_PHOTO && rec.email === 'alice@example.com',
  'the lines and the photo are on their record (and only those)', JSON.stringify(rec).slice(0, 200));
ok(rec.photo_updated_at !== null, 'the new photo is dated');
ok(rec.app_not_before !== null, 'a new mobile ends app sessions made with the old one (as any number change does)');
const log = (await db.query(`select * from change_log`)).rows;
ok(log.length === 1 && log[0].action === 'Info update approved' && log[0].member_name === 'Alice Adams' && log[0].changed_by === 'Pastor Paul'
  && /Mobile: \(706\) 312-0101 → \(706\) 312-0199/.test(log[0].details) && /Marital status: Married → Widowed/.test(log[0].details) && /a new photo/.test(log[0].details),
  'it is in the Change Log, with who approved it', JSON.stringify(log));
ok(!log.some((l) => l.action === 'Updated'), 'never as "Updated", so the care summaries leave it out');
req = await one(`select status, reviewed_by, reviewed_at from member_update_requests where id = $1`, [req.id]);
ok(req.status === 'approved' && req.reviewed_by === STAFF && req.reviewed_at, 'marked approved, by whom and when');
q = await as('authenticated', staffClaims(STAFF), `select public.member_update_review(id, true) from member_update_requests where member_id = $1 and status = 'approved'`, [M.alice]);
ok(q.error && /already/.test(q.error), 'approving twice is refused', JSON.stringify(q));

r = await info({ action: 'submit', session: alice.session, values: { name: 'Alicia' } });
ok(r.status === 400 && r.json.error_code === 'session_expired', 'a changed number on the record ends the visit it was opened with');

const janeReq = await one(`select id from member_update_requests where member_id = $1 and status = 'pending'`, [M.jane]);
q = await as('authenticated', staffClaims(STAFF), `select public.member_update_review($1, false) v`, [janeReq.id]);
ok(!q.error && q.rows[0].v.status === 'declined', 'staff decline');
ok((await one(`select gender from church_members where id = $1`, [M.jane])).gender === null, 'a declined change never reaches the record');
ok((await db.query(`select * from change_log`)).rows.length === 1, 'and leaves nothing in the Change Log');

// ── Ends of a visit ──────────────────────────────────────────────────────────
section('ends of a visit');
r = await openFor('706-312-0120');
r = await info({ action: 'choose', phone: '706-312-0120', ticket: r.json.ticket, choice: 2 });
const john = r.json;
r = await info({ action: 'submit', session: john.session, values: { address: '5 Elm St' } });
ok(r.json.status === 'saved', 'John sends a change');
r = await info({ action: 'submit', session: john.session, values: {} });
ok(r.json.status === 'withdrawn', 'sending nothing after that takes it back');
ok((await one(`select count(*)::int n from member_update_requests where member_id = $1 and status = 'pending'`, [M.john])).n === 0, 'nothing of his is waiting');
await db.query(`update member_update_sessions set expires_at = now() - interval '1 second'`);
r = await info({ action: 'submit', session: john.session, values: { address: '5 Elm St' } });
ok(r.status === 400 && r.json.error_code === 'session_expired', 'after an hour the visit is over');

// a child on a shared number is never offered, and an inactive record never opens
await db.query(`update church_members set phone = '706-312-0150' where id = $1`, [M.kid]);
ok(await codeFor('706-312-0150') === null, 'no code goes to a number only a child has');
ok(await codeFor('706-312-0140') === null, 'or one only an inactive record has');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
