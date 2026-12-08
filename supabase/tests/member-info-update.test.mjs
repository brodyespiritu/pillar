// End-to-end: the Information Update form (bethesda.rsvp/update) — the member-info-update Edge Function
// running on Node with the REAL SQL (member-app-auth.sql, then member-info-update.sql) in PGlite, and
// staff approving on Pillar's home page (member_update_review). "Before we begin" asks one question from the record
// (no texted code); Telnyx is a test double that must never be called.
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

for (const name of ['member-info-update']) {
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
const one = async (sql, p = []) => (await db.query(sql, p)).rows[0];
const staffClaims = (id) => ({ sub: id, role: 'authenticated' });
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const clearLimits = () => db.query(`delete from app_rate_events where bucket like 'info-%'`);

/** The right answers, read from their record the way they would know them (not from the function's own code). */
async function rightAnswers(memberId, questions) {
  const m = await one(`select address, birthday::text as born, family_id from church_members where id = $1`, [memberId]);
  const family = m.family_id
    ? (await db.query(`select name from church_members where family_id = $1 and id <> $2`, [m.family_id, memberId])).rows.map((r) => r.name.split(' ')[0])
    : [];
  const out = {};
  for (const q of questions) {
    if (q.id === 'family') out.family = q.options.find((o) => family.includes(o));
    if (q.id === 'street') out.street = q.options.find((o) => (m.address || '').includes(o));
    if (q.id === 'month') out.month = m.born && MONTH_NAMES[Number(m.born.slice(5, 7)) - 1];
    if (q.id === 'year') out.year = m.born && m.born.slice(0, 4);
  }
  return out;
}
/** Number → their name → the right answer: what a member does, with the limits cleared first. */
async function confirmAs(phone, name, memberId) {
  await clearLimits();
  const ip = `198.51.100.${++ipCounter}`;
  const q = await info({ action: 'questions', phone, name }, ip);
  return info({ action: 'answer', phone, name, answers: await rightAnswers(memberId, q.json.questions) }, ip);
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
M.john  = await member({ name: 'John Smith', phone: '706-312-0120', family_id: 'H2', family_position: 'Head', address: '9 Elm St, Augusta, GA' });
M.jane  = await member({ name: 'Jane Smith', phone: '706 312 0120', family_id: 'H2', family_position: 'Spouse', birthday: '1975-07-04' });
// on file with nothing to ask about: no family, address or birthday
M.pat   = await member({ name: 'Pat Thin', phone: '706-312-0160' });
M.tim   = await member({ name: 'Tim Inactive', phone: '706-312-0140', status: 'Inactive' });
const STAFF = (await one(`insert into auth.users (email, email_confirmed_at) values ('pastor@church.test', now()) returning id`)).id;
await db.query(`insert into staff (id, name, active) values ($1, 'Pastor Paul', true)`, [STAFF]);
const OUTSIDER = (await one(`insert into auth.users (email, email_confirmed_at) values ('someone@else.test', now()) returning id`)).id;
await db.query(`update app_auth_settings set sms_enabled = true`);   // so app sign-in by text could be tried below

// ── Switched off ─────────────────────────────────────────────────────────────
section('the off switch');
await db.query(`update app_auth_settings set info_update_enabled = false`);
let r = await info({ action: 'start', phone: '7063120101' });
ok(r.status === 503 && r.json.error_code === 'unavailable', 'switched off: refused', JSON.stringify(r.json));
await db.query(`update app_auth_settings set info_update_enabled = true`);
/* the function can go out before member-info-update.sql has run: with no switch yet, it stays off */
await db.query(`alter table app_auth_settings drop column info_update_enabled`);
r = await info({ action: 'start', phone: '7063120101' });
ok(r.status === 503 && r.json.error_code === 'unavailable', 'before the SQL has run: refused', JSON.stringify(r.json));
await db.exec(SQL);
ok((await one(`select info_update_enabled from app_auth_settings`)).info_update_enabled === true, 'running the SQL turns it on');

// ── Their number ─────────────────────────────────────────────────────────────
section('their number');
r = await info({ action: 'start', phone: '706-312-0101 ext 4' });
ok(r.status === 400 && r.json.error_code === 'invalid_phone' && r.ms >= 590, 'not a mobile number → 400, at the same pace', JSON.stringify(r));
const sMember = await info({ action: 'start', phone: '(706) 312-0101' }, '198.51.100.1');
const sStranger = await info({ action: 'start', phone: '(706) 312-0999' }, '198.51.100.2');
const sInactive = await info({ action: 'start', phone: '(706) 312-0140' }, '198.51.100.3');
const shape = (x) => x.status === 200 && Object.keys(x.json).join() === 'names' && x.json.names.length === 5
  && x.json.names.every((n) => typeof n === 'string' && n) && [...x.json.names].sort((a, b) => a.localeCompare(b)).join() === x.json.names.join();
ok(shape(sMember), 'a member’s number gets five first names, A to Z', JSON.stringify(sMember.json));
ok(sMember.json.names.includes('Alice'), 'the member’s own first name is one of them');
/* a number the church doesn't have asks their name (user, 2026-12-08); an inactive record's number is one of those */
ok(JSON.stringify(sStranger.json) === '{"ask_name":true}' && JSON.stringify(sInactive.json) === '{"ask_name":true}',
  'a number the church doesn’t have (or only an inactive record has) → ask their name', JSON.stringify([sStranger.json, sInactive.json]));
ok(sMember.ms >= 590 && sStranger.ms >= 590, 'every reply takes at least the floor');
r = await info({ action: 'start', phone: '(706) 312-0101' }, '198.51.100.4');
ok(r.json.names.join() === sMember.json.names.join(), 'asking again shows the same names');
await settle();   // the audit trail is written after the reply
const events = JSON.stringify((await db.query(`select * from member_auth_events`)).rows);
ok(/info_start/.test(events), 'each look-up is in the audit trail');
ok(!/7063120|alice|example\.com/i.test(events), 'the audit trail holds no numbers or names');

// ── Before we begin ──────────────────────────────────────────────────────────
section('before we begin');
r = await info({ action: 'questions', phone: '7063120101', name: 'Alice' });
const aliceQs = r.json.questions;
ok(r.status === 200 && aliceQs.length === 1 && Object.keys(aliceQs[0]).join() === 'id,label,options',
  'one question, and the answer is never sent', JSON.stringify(r.json));
const aq = aliceQs[0];
ok(aq.id === 'family' ? aq.options.length === 8 && aq.options.filter((o) => ['Al', 'Kit'].includes(o)).length === 1 && !aq.options.includes('Alice')
  : aq.id === 'street' ? aq.options.length === 8 && aq.options.includes('Oak St')
  : aq.id === 'month' && aq.options.length === 12, 'someone in their family, their street or their birthday month', JSON.stringify(aq));
ok(!JSON.stringify(aliceQs).match(/deacon|Gary/i), 'never their deacon');
r = await info({ action: 'questions', phone: '7063120101', name: 'Alice' });
ok(JSON.stringify(r.json.questions) === JSON.stringify(aliceQs), 'the same choices every time');
r = await info({ action: 'questions', phone: '7063120101', name: 'Mallory' });
ok(r.status === 400 && r.json.error_code === 'start_over', 'a name that isn’t in the list → start again');
const decoy = sMember.json.names.find((n) => n !== 'Alice');
r = await info({ action: 'questions', phone: '7063120101', name: decoy });
ok(r.status === 200 && r.json.questions.length === 1 && r.json.questions[0].options.length >= 8, 'a name that isn’t theirs gets a question that looks the same', JSON.stringify(r.json));
r = await info({ action: 'answer', phone: '7063120101', name: decoy, answers: { [r.json.questions[0].id]: r.json.questions[0].options[0] } });
ok(r.status === 400 && r.json.error_code === 'wrong_answer' && r.ms >= 890, '…and no answer to them opens anything, slowly', JSON.stringify(r.json));
await clearLimits();
const aliceRight = await rightAnswers(M.alice, aliceQs);
const aliceWrong = { [aq.id]: aq.options.find((o) => o !== aliceRight[aq.id]) };
r = await info({ action: 'answer', phone: '7063120101', name: 'Alice', answers: aliceWrong });
ok(r.status === 400 && r.json.error_code === 'wrong_answer', 'a wrong answer → doesn’t match', JSON.stringify(r.json));
r = await info({ action: 'answer', phone: '7063120101', name: 'Alice', answers: {} });
ok(r.status === 400 && r.json.error_code === 'wrong_answer', 'no answer doesn’t match either');
r = await info({ action: 'answer', phone: '7063120101', name: 'Alice', answers: aliceWrong });
ok(r.status === 429 && r.json.error_code === 'too_many_attempts', 'the third wrong answer pauses the number', JSON.stringify(r.json));
r = await info({ action: 'answer', phone: '7063120101', name: 'Alice', answers: aliceRight });
ok(r.status === 429 && r.json.error_code === 'too_many_attempts', '…even for the right answer, for a month', JSON.stringify(r.json));
const wrongEvents = (await db.query(`select count(*)::int n from app_rate_events where bucket = 'info-wrong-contact-30d'`)).rows[0].n;
ok(wrongEvents === 3, '…counting only wrong answers', String(wrongEvents));
await clearLimits();
r = await info({ action: 'answer', phone: '(706) 312-0101', name: 'alice', answers: aliceRight }, '198.51.100.6');
ok(r.status === 200 && r.json.status === 'ready' && typeof r.json.session === 'string' && r.json.session.length >= 40, 'the right answer opens their record', JSON.stringify(r.json).slice(0, 200));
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
ok((await one(`select count(*)::int n from church_members where auth_user_id is not null`)).n === 0, 'no app login is made');
const sess = await one(`select token_hash, expires_at - now() > interval '50 minutes' as long_enough from member_update_sessions`);
ok(sess && /^[0-9a-f]{64}$/.test(sess.token_hash) && sess.token_hash !== alice.session && sess.long_enough, 'only the session’s hash is kept, for an hour');

// ── A family that shares a number ────────────────────────────────────────────
section('a family that shares a number');
r = await info({ action: 'start', phone: '706-312-0120' });
ok(r.json.names.includes('Jane') && r.json.names.includes('John') && r.json.names.length === 5, 'both are in the first dropdown, among lookalikes', JSON.stringify(r.json));
r = await info({ action: 'questions', phone: '706-312-0120', name: 'Jane' });
const jq = r.json.questions;
ok(jq.length === 1 && (jq[0].id === 'family' ? jq[0].options.includes('John') : jq[0].id === 'month'), 'Jane is asked about John or her birthday (she has no address on file)', JSON.stringify(r.json));
r = await confirmAs('706-312-0120', 'Jane', M.jane);
ok(r.status === 200 && r.json.status === 'ready' && r.json.profile.member_id === M.jane, 'her answer opens her record, not John’s');
const jane = r.json;

// ── Records that can't be opened here ────────────────────────────────────────
section('records that can’t be opened here');
r = await info({ action: 'start', phone: '706-312-0160' });
ok(r.json.names.includes('Pat'), 'someone with little on file is still in the first dropdown');
r = await info({ action: 'questions', phone: '706-312-0160', name: 'Pat' });
ok(r.json.questions.length === 1, 'and gets a question like anyone…');
let opened = false;
for (const o of r.json.questions[0].options) {
  await clearLimits();
  const x = await info({ action: 'answer', phone: '706-312-0160', name: 'Pat', answers: { [r.json.questions[0].id]: o } });
  if (x.json?.status === 'ready') opened = true;
}
ok(!opened, '…that no answer passes (they are asked to call the church office)');
await db.query(`update church_members set phone = '706-312-0150' where id = $1`, [M.kid]);
r = await info({ action: 'start', phone: '706-312-0150' });
ok(JSON.stringify(r.json) === '{"ask_name":true}', 'a number only a child has is not offered (it asks a name, and a child is never found by one)', JSON.stringify(r.json));
await clearLimits();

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
r = await confirmAs('7063120101', 'Alice', M.alice);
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
  q = await as(role, claims, `select * from public.app_info_question_facts($1::uuid[])`, [`{${M.alice}}`]);
  ok(q.error, `${label} can’t read what the questions are made from`, JSON.stringify(q));
  q = await as(role, claims, `select public.app_info_rate_check('[]'::jsonb)`);
  ok(q.error, `${label} can’t look at the limits`);
  q = await as(role, claims, `select * from public.app_info_find_by_name('adams')`);
  ok(q.error, `${label} can’t look people up by name`, JSON.stringify(q));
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
r = await confirmAs('706-312-0120', 'John', M.john);
const john = r.json;
r = await info({ action: 'submit', session: john.session, values: { address: '5 Elm St' } });
ok(r.json.status === 'saved', 'John sends a change');
r = await info({ action: 'submit', session: john.session, values: {} });
ok(r.json.status === 'withdrawn', 'sending nothing after that takes it back');
ok((await one(`select count(*)::int n from member_update_requests where member_id = $1 and status = 'pending'`, [M.john])).n === 0, 'nothing of his is waiting');
await db.query(`update member_update_sessions set expires_at = now() - interval '1 second'`);
r = await info({ action: 'submit', session: john.session, values: { address: '5 Elm St' } });
ok(r.status === 400 && r.json.error_code === 'session_expired', 'after an hour the visit is over');

// ── Found by name: a number the church doesn't have ──────────────────────────
section('found by name');
await clearLimits();
const NEW = '(706) 312-0777';
r = await info({ action: 'start', phone: NEW });
ok(r.status === 200 && JSON.stringify(r.json) === '{"ask_name":true}' && r.ms >= 590, 'a number the church doesn’t have → their name', JSON.stringify(r.json));
r = await info({ action: 'find', phone: NEW, first: 'Alice', last: '' });
ok(r.status === 400 && r.json.error_code === 'name_needed', 'both names are needed', JSON.stringify(r.json));
r = await info({ action: 'find', phone: NEW, first: 'alice', last: 'ADAMS' });
const byNameQs = r.json.questions;
ok(r.status === 200 && byNameQs.length === 2 && byNameQs.every((q) => Object.keys(q).join() === 'id,label,options') && r.ms >= 590,
  'two questions, and the answers are never sent', JSON.stringify(r.json));
ok(byNameQs[0].id === 'family' && byNameQs[0].options.length === 8 && byNameQs[0].options.filter((o) => ['Al', 'Kit'].includes(o)).length === 1
  && ['street', 'month'].includes(byNameQs[1].id), 'someone in her family, then her street or birthday month', JSON.stringify(byNameQs));
ok(!JSON.stringify(byNameQs).match(/deacon|Gary/i), 'never her deacon');
r = await info({ action: 'find', phone: '(706) 312-0888', first: 'Alice', last: 'Adams' });
ok(JSON.stringify(r.json.questions) === JSON.stringify(byNameQs), 'the same questions whatever number is typed');
const nameRight = await rightAnswers(M.alice, byNameQs);
const nameWrong = { ...nameRight, [byNameQs[1].id]: byNameQs[1].options.find((o) => o !== nameRight[byNameQs[1].id]) };
r = await info({ action: 'confirm', phone: NEW, first: 'Alice', last: 'Adams', answers: nameWrong });
ok(r.status === 400 && r.json.error_code === 'wrong_answer' && /answers/.test(r.json.error) && r.ms >= 890, 'one wrong → doesn’t match', JSON.stringify(r.json));
r = await info({ action: 'confirm', phone: NEW, first: 'Alice', last: 'Adams', answers: nameRight });
ok(r.status === 200 && r.json.status === 'ready' && r.json.via === 'name' && r.json.profile.member_id === M.alice, 'both right → her record', JSON.stringify(r.json).slice(0, 200));
ok((await one(`select via from member_update_sessions order by created_at desc limit 1`)).via === 'name', 'the visit is marked as found by name');
r = await info({ action: 'submit', session: r.json.session, values: { phone: NEW } });
ok(r.json.status === 'saved', 'she sends the number she typed as her mobile');
q = await as('authenticated', staffClaims(STAFF), `select via, changes from member_update_requests where member_id = $1 and status = 'pending'`, [M.alice]);
ok(!q.error && q.rows[0].via === 'name' && q.rows[0].changes[0].field === 'phone' && q.rows[0].changes[0].after === '(706) 312-0777',
  'staff see the new mobile, marked found by name', JSON.stringify(q));

await clearLimits();
for (const [first, last] of [['Alice', 'Adams'], ['ALICE', 'adams'], ['alice', 'Adams Jr.']]) {
  r = await info({ action: 'confirm', phone: '(706) 312-0999', first, last, answers: nameWrong });
}
ok(r.status === 429 && r.json.error_code === 'too_many_attempts', 'three wrong for her, however her name is typed, pauses it', JSON.stringify(r.json));
r = await info({ action: 'confirm', phone: NEW, first: 'Alice', last: 'Adams', answers: nameRight });
ok(r.status === 429, '…even for the right answers');
await clearLimits();

M.sam1 = await member({ name: 'Sam Lee', birthday: '1970-01-01' });
M.sam2 = await member({ name: 'Sam Lee', birthday: '1980-02-02' });
const neverOpens = async (first, last, ids, label) => {
  const f = await info({ action: 'find', phone: NEW, first, last });
  let opened = false;
  for (const id of ids) {
    await clearLimits();
    const x = await info({ action: 'confirm', phone: NEW, first, last, answers: await rightAnswers(id, f.json.questions) });
    if (x.json?.status === 'ready') opened = true;
  }
  for (const pick of [0, 1]) {
    await clearLimits();
    const x = await info({ action: 'confirm', phone: NEW, first, last, answers: Object.fromEntries(f.json.questions.map((q) => [q.id, q.options[pick]])) });
    if (x.json?.status === 'ready') opened = true;
  }
  ok(f.json.questions.length === 2 && !opened, label);
};
await neverOpens('Nobody', 'Here', [], 'a name nobody has gets two questions that nothing passes');
await neverOpens('Sam', 'Lee', [M.sam1, M.sam2], 'a name two people share opens neither (they call the office)');
await neverOpens('Kit', 'Adams', [M.kid], 'a child is never found by name');
await neverOpens('Tim', 'Inactive', [M.tim], 'nor an inactive record');
await clearLimits();

// ── Before member-info-update.sql is re-run ──────────────────────────────────
section('a new function on the old database');
await db.exec(`
  drop function public.app_info_session_create(text, uuid, timestamptz, int, text);
  create function public.app_info_session_create(p_token_hash text, p_member_id uuid, p_code_created_at timestamptz, p_ttl_seconds int)
  returns boolean language plpgsql volatile security definer set search_path = '' as $$
  begin
    insert into public.member_update_sessions (token_hash, member_id, code_created_at, expires_at)
    select p_token_hash, m.id, p_code_created_at, now() + make_interval(secs => least(greatest(p_ttl_seconds, 60), 7200))
      from public.church_members m
     where m.id = p_member_id and coalesce(m.app_not_before, '-infinity'::timestamptz) < p_code_created_at
       and public.app_member_is_eligible(m);
    return found;
  end $$;
`);
stub.forgetSignatures();
const johnQs = (await info({ action: 'questions', phone: '706-312-0120', name: 'John' })).json.questions;
r = await info({ action: 'answer', phone: '706-312-0120', name: 'John', answers: await rightAnswers(M.john, johnQs) });
ok(r.status === 200 && r.json.status === 'ready' && r.json.profile?.member_id === M.john,
  'a number visit still opens before the SQL is re-run', JSON.stringify(r.json).slice(0, 200));
await clearLimits();

await settle();
const kinds = (await db.query(`select event, count(*)::int n from member_auth_events where event like 'info_%' group by event order by event`)).rows;
ok(['info_answer_wrong', 'info_opened', 'info_saved', 'info_start', 'info_withdrawn'].every((k) => kinds.some((x) => x.event === k)),
  'every step still lands in the audit trail, after its reply', JSON.stringify(kinds));
ok(sent.length === 0, 'nothing was ever texted', JSON.stringify(sent));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
