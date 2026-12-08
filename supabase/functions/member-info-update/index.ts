// Supabase Edge Function — the Information Update form on bethesda.rsvp/update (user, 2026-12-08).
//
// A member types the mobile number on their church record, then "Before we begin": their first name and one
// question from their own record, as a dropdown (user: "ask them a question about their account but only in
// dropdown box form"; "question only but dont do deacon question"; "Just do one question"). The right answer shows
// what Pillar has on them,
// and they send changes for staff to approve on Pillar's home page. Nothing here texts anyone, and nothing here
// writes to church_members: member_update_review (staff) does that.
//
// Deploy:  npx supabase functions deploy member-info-update --no-verify-jwt
//          (the public calls it before anyone knows who they are, so there is no JWT to check)
// Needs:   supabase/member-app-auth.sql, then supabase/member-info-update.sql; the MEMBER_AUTH_KEY secret app sign-in
//          uses. Off switch: app_auth_settings.info_update_enabled.
//
// POST { action: 'start', phone }              → 200 { names: [5 first names] } · { ask_name: true } (not on file)
// POST { action: 'questions', phone, name }    → 200 { questions: [{ id, label, options }] }
// POST { action: 'answer', phone, name, answers: { id: choice } }
//      → 200 { status: 'ready', session, profile }
//      → 400 { error_code: 'wrong_answer' } · 429 { error_code: 'too_many_attempts' }
// A number the church doesn't have (or "My name isn't here"): their name, then two questions (user, 2026-12-08):
// POST { action: 'find', phone, first, last }  → 200 { questions: [two] }   a name not on file looks the same
// POST { action: 'confirm', phone, first, last, answers } → as 'answer'; the visit is marked 'name'
// POST { action: 'submit', session, values: { line: value }, photo, note }
//      → 200 { status: 'saved' | 'nothing' | 'withdrawn' }
//      → 400 { error_code: 'invalid', fields: { line: message } }
// Errors: 400 invalid_phone · start_over · session_expired · 429 too_many_requests · 503 unavailable / busy.
//
// The choices are built from a seed (an HMAC of the number, and of the name), so they are the same every time and
// retrying teaches nothing. A number not on file, a name that isn't theirs, or a record with too little to ask about
// gets a question that looks the same and can't be passed, so the page never says who is in the directory. Three
// wrong answers in a month pause the number (they're asked to call the church office), so with one question no one
// can work through the choices.
//
// Speed (user, 2026-12-08: "when user hits send or submit, it takes a long time"): each database call from here is
// about 0.15 s, so the calls that don't wait on each other go together (the on/off switch is read alongside each
// step's first call), and the audit trail is written after the reply. Right answer: 5 rounds, not 8; Submit: 3, not 4.

import { parseContact, type Contact } from '../_shared/memberContact.ts';
import { macHex, randomToken, sha256Hex } from '../_shared/memberCrypto.ts';
import {
  adminClient, background, breakerOpen, clientIp, floor, json, loadConfig, logEvent, memberKeys, preflight, rateHit, type Admin,
  type AuthConfig,
} from '../_shared/memberAuthServer.ts';
import { cleanValues, NOTE_MAX, photoOk } from '../_shared/infoUpdate.ts';
import {
  answersMatch, fakeNameQuestions, fakeQuestions, forPage, nameChoices, nameKey, nameLabels, nameQuestionsFor, nameWords,
  questionsFor, sameName, type Facts,
} from '../_shared/infoQuestions.ts';
import type { MemberKeys } from '../_shared/memberCrypto.ts';

const REPLY_FLOOR_MS = 600;
const FAIL_FLOOR_MS = 900;
const SESSION_TTL_SECONDS = 3600;    // an hour to look everything over and take a photo
const DAY = 86400;

const MSG = {
  off: "Updating your info isn't available right now. Please try again later.",
  busy: 'This is busy right now. Please try again in a few minutes.',
  wrong: "That doesn't match what we have. Check your answer and try again.",
  wrongTwo: "That doesn't match what we have. Check your answers and try again.",
  name: 'Type your first and last name.',
  locked: "That didn't match a few times, so this number is paused for now. Please call the church office and we'll help.",
  network: 'Too many tries from this network. Please wait a few minutes.',
};
const startOver = () => json({ error_code: 'start_over', error: 'Please start again.' }, 400);
const sessionExpired = () => json({ error_code: 'session_expired', error: 'That took a little too long. Please start again.' }, 400);
const busy = () => json({ error_code: 'busy', error: MSG.busy }, 503);
const locked = () => json({ error_code: 'too_many_attempts', error: MSG.locked }, 429);

/* Wrong answers for a number: three in a month, fewer than any dropdown has wrong choices. */
const wrongBuckets = (contactId: string) => [
  { bucket: 'info-wrong-contact-30d', key: contactId, limit: 3, window_seconds: 30 * DAY },
];

type Ctx = { started: number; admin: Admin; cfgP: Promise<AuthConfig | null>; ipId: string };
const isOn = (cfg: AuthConfig | null) => !!cfg && cfg.info_update_enabled === true;
const unavailable = (started: number) => floor(started, REPLY_FLOOR_MS, json({ error_code: 'unavailable', error: MSG.off }, 503));

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return preflight();
  if (req.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
  const started = Date.now();
  const admin = adminClient();
  /* read alongside each step's first database call rather than before it; every step checks it before answering */
  const cfgP = loadConfig(admin);
  const [keys, body] = await Promise.all([memberKeys(), req.json().catch(() => ({}))]);
  const action = String(body?.action || '');
  /* on only once member-info-update.sql has added the switch (it starts on) */
  if (!keys) { await cfgP; return unavailable(started); }
  const ctx: Ctx = { started, admin, cfgP, ipId: await macHex(keys.ip, clientIp(req)) };

  try {
    if (action === 'submit') return await submit(ctx, body);
    const contact = parseContact(body?.phone, 'phone');
    if (!contact || !['start', 'questions', 'answer', 'find', 'confirm'].includes(action)) {
      if (!isOn(await cfgP)) return unavailable(started);
      return contact ? json({ error: 'Unknown action.' }, 400)
        : floor(started, REPLY_FLOOR_MS, json({ error_code: 'invalid_phone', error: 'Type the 10-digit mobile number the church has for you.' }, 400));
    }
    if (action === 'start') return await start(ctx, keys, contact);
    if (action === 'questions') return await questions(ctx, keys, contact, String(body?.name ?? ''));
    if (action === 'find' || action === 'confirm') {
      const first = String(body?.first ?? '').slice(0, 60), last = String(body?.last ?? '').slice(0, 60);
      if (!nameWords(first).length || !nameWords(last).length) {
        if (!isOn(await cfgP)) return unavailable(started);
        return floor(started, REPLY_FLOOR_MS, json({ error_code: 'name_needed', error: MSG.name }, 400));
      }
      return action === 'find' ? await find(ctx, keys, first, last) : await confirm(ctx, keys, contact, first, last, body?.answers);
    }
    return await answer(ctx, keys, contact, String(body?.name ?? ''), body?.answers);
  } catch (e) {
    if (!isOn(await cfgP)) return unavailable(started);
    background(logEvent(admin, { event: 'info_error', ipId: ctx.ipId, outcome: (e as Error)?.message ?? 'error' }));
    return floor(started, FAIL_FLOOR_MS, busy());
  }
});

// ── Who is on the number ──────────────────────────────────────────────────────
type Person = { memberId: string; facts: Facts | null };
type OnNumber = { contactId: string; names: string[]; byName: Map<string, Person> };

/** The adults on this number (the app sign-in's own rules), what each is called in the first dropdown, and its choices. */
async function onNumber(admin: Admin, keys: MemberKeys, contact: Contact): Promise<OnNumber> {
  const { data: cands, error } = await admin.rpc('app_login_candidates', { p_email: null, p_phone: contact.norm, p_since: null });
  if (error) throw new Error('candidates');
  const people = (cands ?? []) as { member_id: string; name: string }[];
  // asked even for a number nobody has, so the reply takes as long either way
  const { data: rows, error: fErr } = await admin.rpc('app_info_question_facts', { p_member_ids: people.map((p) => p.member_id) });
  if (fErr) throw new Error('facts');
  const facts = new Map(((rows ?? []) as (Facts & { member_id: string })[]).map((f) => [f.member_id, f]));
  const labels = nameLabels(people.map((p) => p.name));
  const byName = new Map<string, Person>();
  people.forEach((p, i) => byName.set(labels[i].toLowerCase(), { memberId: p.member_id, facts: facts.get(p.member_id) ?? null }));
  const contactId = await macHex(keys.contact, contact.key);
  const names = nameChoices(await macHex(keys.contact, `info-names:${contact.key}`), labels);
  return { contactId, names, byName };
}

/** The question for a name on the number: theirs, or a made-up one for a name that isn't anyone's here. */
async function questionsOf(keys: MemberKeys, contact: Contact, n: OnNumber, name: string) {
  const seed = await macHex(keys.contact, `info-q:${contact.key}:${name.toLowerCase()}`);
  const person = n.byName.get(name.toLowerCase());
  return { person, qs: person?.facts ? questionsFor(person.facts, seed) : fakeQuestions(seed) };
}

// ── 1. Their number → the first dropdown ──────────────────────────────────────
async function start({ started, admin, cfgP, ipId }: Ctx, keys: MemberKeys, contact: Contact) {
  const contactId = await macHex(keys.contact, contact.key);
  /* the limits and the lookup go together; a refused lookup is thrown away */
  const [cfg, refused, n] = await Promise.all([cfgP, rateHit(admin, [
    { bucket: 'info-start-contact-1h', key: contactId, limit: 20,  window_seconds: 3600 },
    { bucket: 'info-start-ip-10m',     key: ipId,      limit: 30,  window_seconds: 600 },
    { bucket: 'info-start-ip-1d',      key: ipId,      limit: 200, window_seconds: DAY },
    { bucket: 'info-start-all-1h',     key: 'all',     limit: 2000, window_seconds: 3600 },
  ]), onNumber(admin, keys, contact)]);
  if (!isOn(cfg)) return unavailable(started);
  if (refused) {
    background(logEvent(admin, { event: 'info_start_rate_limited', contactId, ipId, outcome: refused }));
    return floor(started, REPLY_FLOOR_MS, json({ error_code: 'too_many_requests', error: MSG.network, retry_after: 600 }, 429));
  }
  if (Math.random() < 0.05) background(admin.rpc('app_auth_purge').then(() => admin.rpc('app_info_update_purge')));
  background(logEvent(admin, { event: 'info_start', contactId, ipId, outcome: n.byName.size ? 'on_file' : 'ask_name' }));
  /* a number the church doesn't have: ask their name (user: "If someone types in a phone number that we don't have,
     ask them their name") */
  return floor(started, REPLY_FLOOR_MS, json(n.byName.size ? { names: n.names } : { ask_name: true }));
}

// ── 2. The question for the name they picked ──────────────────────────────────
async function questions({ started, admin, cfgP, ipId }: Ctx, keys: MemberKeys, contact: Contact, name: string) {
  const [cfg, refused, n] = await Promise.all([cfgP, rateHit(admin, [
    { bucket: 'info-questions-ip-10m', key: ipId, limit: 60, window_seconds: 600 },
    { bucket: 'info-questions-ip-1d',  key: ipId, limit: 400, window_seconds: DAY },
  ]), onNumber(admin, keys, contact)]);
  if (!isOn(cfg)) return unavailable(started);
  if (refused) return floor(started, REPLY_FLOOR_MS, json({ error_code: 'too_many_requests', error: MSG.network, retry_after: 600 }, 429));
  if (!n.names.some((x) => x.toLowerCase() === name.toLowerCase())) return floor(started, REPLY_FLOOR_MS, startOver());
  const { qs } = await questionsOf(keys, contact, n, name);
  return floor(started, REPLY_FLOOR_MS, json({ questions: forPage(qs) }));
}

// ── 3. Their answer ───────────────────────────────────────────────────────────
async function answer({ started, admin, cfgP, ipId }: Ctx, keys: MemberKeys, contact: Contact, name: string, answers: unknown) {
  const contactId = await macHex(keys.contact, contact.key);
  const wrong = wrongBuckets(contactId);
  /* the switch, this network's limit, the number's wrong answers so far and who is on it, all at once */
  const [cfg, refused, full, n] = await Promise.all([
    cfgP,
    rateHit(admin, [
      { bucket: 'info-answer-ip-10m', key: ipId, limit: 30,  window_seconds: 600 },
      { bucket: 'info-answer-ip-1d',  key: ipId, limit: 100, window_seconds: DAY },
    ]),
    admin.rpc('app_info_rate_check', { p_hits: wrong }).then(({ data, error }) => { if (error) throw new Error('rate check'); return data; }),
    onNumber(admin, keys, contact),
  ]);
  if (!isOn(cfg)) return unavailable(started);
  if (breakerOpen(cfg!)) return floor(started, FAIL_FLOOR_MS, busy());
  if (refused) return floor(started, FAIL_FLOOR_MS, json({ error_code: 'too_many_attempts', error: MSG.network }, 429));
  if (full) {
    background(logEvent(admin, { event: 'info_answer_locked', contactId, ipId, outcome: String(full) }));
    return floor(started, FAIL_FLOOR_MS, locked());
  }
  if (!n.names.some((x) => x.toLowerCase() === name.toLowerCase())) return floor(started, FAIL_FLOOR_MS, startOver());

  const { person, qs } = await questionsOf(keys, contact, n, name);
  if (person && answersMatch(qs, answers)) return await open(admin, person.memberId, contactId, ipId, 'phone');

  // wrong: counted for this number, and toward the breaker app sign-in shares
  const [, tripped] = await Promise.all([
    rateHit(admin, wrong),
    rateHit(admin, [
      { bucket: 'verify-fail-1h', key: 'all', limit: cfg!.breaker_fails_hour, window_seconds: 3600 },
      { bucket: 'verify-fail-1d', key: 'all', limit: cfg!.breaker_fails_day, window_seconds: DAY },
    ]),
  ]);
  if (tripped) {
    await admin.rpc('app_breaker_open', { p_minutes: 60 });
    background(logEvent(admin, { event: 'breaker_open', outcome: tripped }));
  }
  background(logEvent(admin, { event: 'info_answer_wrong', contactId, ipId }));
  const { data: nowFull } = await admin.rpc('app_info_rate_check', { p_hits: wrong });
  return floor(started, FAIL_FLOOR_MS, nowFull ? locked() : json({ error_code: 'wrong_answer', error: MSG.wrong }, 400));
}

// ── By name: a number the church doesn't have ──────────────────────────────────
type Found = { memberId: string | null; facts: Facts | null; seed: string; key: string };

/** The one adult whose name is the one typed, and what their questions are made from. A name nobody has, or that two
    people share, finds no one (and gets questions nothing passes). */
async function findByName(admin: Admin, keys: MemberKeys, first: string, last: string): Promise<Found> {
  const words = nameWords(last);
  const { data: rows, error } = await admin.rpc('app_info_find_by_name', { p_last: words[words.length - 1] });
  if (error) throw new Error('find');
  const matches = ((rows ?? []) as { member_id: string; name: string }[]).filter((m) => sameName(first, last, m.name));
  const memberId = matches.length === 1 ? matches[0].member_id : null;
  // asked even when no one matched, so the reply takes as long either way
  const { data: facts, error: fErr } = await admin.rpc('app_info_question_facts', { p_member_ids: memberId ? [memberId] : [] });
  if (fErr) throw new Error('facts');
  const key = nameKey(first, last);
  return {
    memberId,
    facts: memberId ? ((facts ?? []) as Facts[])[0] ?? null : null,
    seed: await macHex(keys.contact, `info-name-q:${key}`),
    /* wrong answers count against the person (however their name is typed), or the name when it is no one's */
    key: await macHex(keys.contact, memberId ? `info-name-member:${memberId}` : `info-name:${key}`),
  };
}
const nameQuestionsOf = (f: Found) => (f.memberId && f.facts ? nameQuestionsFor(f.facts, f.seed) : fakeNameQuestions(f.seed));
const nameWrongBuckets = (key: string) => [{ bucket: 'info-name-wrong-30d', key, limit: 3, window_seconds: 30 * DAY }];

async function find({ started, admin, cfgP, ipId }: Ctx, keys: MemberKeys, first: string, last: string) {
  const [cfg, refused, f] = await Promise.all([cfgP, rateHit(admin, [
    { bucket: 'info-find-ip-10m', key: ipId,  limit: 30,   window_seconds: 600 },
    { bucket: 'info-find-ip-1d',  key: ipId,  limit: 150,  window_seconds: DAY },
    { bucket: 'info-find-all-1h', key: 'all', limit: 1000, window_seconds: 3600 },
  ]), findByName(admin, keys, first, last)]);
  if (!isOn(cfg)) return unavailable(started);
  if (refused) return floor(started, REPLY_FLOOR_MS, json({ error_code: 'too_many_requests', error: MSG.network, retry_after: 600 }, 429));
  background(logEvent(admin, { event: 'info_find', ipId, outcome: f.memberId ? 'found' : 'none' }));
  return floor(started, REPLY_FLOOR_MS, json({ questions: forPage(nameQuestionsOf(f)) }));
}

async function confirm({ started, admin, cfgP, ipId }: Ctx, keys: MemberKeys, contact: Contact, first: string, last: string,
  answers: unknown) {
  const contactId = await macHex(keys.contact, contact.key);
  const [cfg, refused, f] = await Promise.all([cfgP, rateHit(admin, [
    { bucket: 'info-confirm-ip-10m', key: ipId, limit: 20, window_seconds: 600 },
    { bucket: 'info-confirm-ip-1d',  key: ipId, limit: 60, window_seconds: DAY },
  ]), findByName(admin, keys, first, last)]);
  if (!isOn(cfg)) return unavailable(started);
  if (breakerOpen(cfg!)) return floor(started, FAIL_FLOOR_MS, busy());
  if (refused) return floor(started, FAIL_FLOOR_MS, json({ error_code: 'too_many_attempts', error: MSG.network }, 429));
  const wrong = nameWrongBuckets(f.key);
  const { data: full, error: lErr } = await admin.rpc('app_info_rate_check', { p_hits: wrong });
  if (lErr) throw new Error('rate check');
  if (full) {
    background(logEvent(admin, { event: 'info_name_locked', contactId, ipId, outcome: String(full) }));
    return floor(started, FAIL_FLOOR_MS, locked());
  }
  if (f.memberId && answersMatch(nameQuestionsOf(f), answers)) return await open(admin, f.memberId, contactId, ipId, 'name');

  const [, tripped] = await Promise.all([
    rateHit(admin, wrong),
    rateHit(admin, [
      { bucket: 'verify-fail-1h', key: 'all', limit: cfg!.breaker_fails_hour, window_seconds: 3600 },
      { bucket: 'verify-fail-1d', key: 'all', limit: cfg!.breaker_fails_day, window_seconds: DAY },
    ]),
  ]);
  if (tripped) {
    await admin.rpc('app_breaker_open', { p_minutes: 60 });
    background(logEvent(admin, { event: 'breaker_open', outcome: tripped }));
  }
  background(logEvent(admin, { event: 'info_name_wrong', contactId, ipId }));
  const { data: nowFull } = await admin.rpc('app_info_rate_check', { p_hits: wrong });
  return floor(started, FAIL_FLOOR_MS, nowFull ? locked() : json({ error_code: 'wrong_answer', error: MSG.wrongTwo }, 400));
}

/** A confirmed visit: the page keeps the token for an hour; only its hash is stored. */
async function open(admin: Admin, memberId: string, contactId: string, ipId: string, via: 'phone' | 'name') {
  const session = randomToken(32);
  const hash = await sha256Hex(session);
  const args = { p_token_hash: hash, p_member_id: memberId, p_code_created_at: new Date().toISOString(), p_ttl_seconds: SESSION_TTL_SECONDS };
  let { data: made, error } = await admin.rpc('app_info_session_create', { ...args, p_via: via });
  // Before member-info-update.sql is re-run the database has the old four-argument version: a number
  // visit still opens. (The name path can't get here then: app_info_find_by_name isn't there either.)
  if (error?.code === 'PGRST202' && via === 'phone') ({ data: made, error } = await admin.rpc('app_info_session_create', args));
  if (error || made !== true) throw new Error('session');
  const { data: profile, error: pErr } = await admin.rpc('app_info_profile', { p_token_hash: hash });
  if (pErr || !profile) throw new Error('profile');
  background(logEvent(admin, { event: 'info_opened', contactId, ipId, memberId, outcome: via }));
  return json({ status: 'ready', session, profile, via, expires_in: SESSION_TTL_SECONDS });
}

// ── 4. Their changes ──────────────────────────────────────────────────────────
async function submit({ started, admin, cfgP, ipId }: Ctx, body: Record<string, unknown>) {
  const session = String(body?.session ?? '');
  if (session.length < 32 || session.length > 64) {
    if (!isOn(await cfgP)) return unavailable(started);
    return floor(started, FAIL_FLOOR_MS, sessionExpired());
  }
  const hash = await sha256Hex(session);
  const [cfg, refused] = await Promise.all([cfgP, rateHit(admin, [
    { bucket: 'info-submit-ip-10m',     key: ipId, limit: 30, window_seconds: 600 },
    { bucket: 'info-submit-session-1h', key: hash, limit: 10, window_seconds: 3600 },
  ])]);
  if (!isOn(cfg)) return unavailable(started);
  if (refused) return floor(started, FAIL_FLOOR_MS, json({ error_code: 'too_many_attempts', error: 'Too many tries. Please wait a few minutes.' }, 429));

  const { values, errors } = cleanValues(body?.values);
  const photo = body?.photo == null || body.photo === '' ? null : body.photo;
  if (photo != null && !photoOk(photo)) errors.photo = 'That photo could not be used. Please choose another.';
  const note = String(body?.note ?? '').trim();
  if (note.length > NOTE_MAX) errors.note = 'That note is too long.';
  if (Object.keys(errors).length) {
    return json({ error_code: 'invalid', error: 'Please fix the lines marked in red.', fields: errors }, 400);
  }

  const { data, error } = await admin.rpc('app_info_submit', { p_token_hash: hash, p_values: values, p_photo: photo, p_note: note || null });
  if (error) throw new Error('submit');
  const status = (data as { status?: string } | null)?.status;
  if (status === 'session' || !status) return floor(started, FAIL_FLOOR_MS, sessionExpired());
  background(logEvent(admin, { event: `info_${status}`, ipId }));
  return json({ status });
}
