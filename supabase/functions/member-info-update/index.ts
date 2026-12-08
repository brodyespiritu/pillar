// Supabase Edge Function — the Information Update form on bethesda.rsvp/update (user, 2026-12-08).
//
// A member types the mobile number on their church record, gets a code by text, and once it checks
// out sees what Pillar has on them and sends changes for staff to approve on Pillar's home page.
// Nothing here writes to church_members: member_update_review (staff) does that.
//
// Deploy:  npx supabase functions deploy member-info-update --no-verify-jwt
//          (the public calls it before anyone knows who they are, so there is no JWT to check)
// Needs:   supabase/member-app-auth.sql, then supabase/member-info-update.sql; secrets MEMBER_AUTH_KEY
//          and TELNYX_API_KEY + TELNYX_CODE_FROM_NUMBER (or TELNYX_FROM_NUMBER), the same ones app
//          sign-in uses. Off switch: app_auth_settings.info_update_enabled.
//
// POST { action: 'request', phone }
//      → 200 { ok, expires_in, resend_after }   whether or not the number is on file
// POST { action: 'verify', phone, code }
//      → 200 { status: 'ready', session, profile }
//      → 200 { status: 'choose', ticket, people: [{ choice, name }] }   a family shares the number
//      → 200 { status: 'no_member' }
// POST { action: 'choose', phone, ticket, choice } → 200 { status: 'ready', session, profile }
// POST { action: 'submit', session, values: { line: value }, photo, note }
//      → 200 { status: 'saved' | 'nothing' | 'withdrawn' }
//      → 400 { error_code: 'invalid', fields: { line: message } }
// Errors: 400 invalid_phone · invalid_code · ticket_expired · session_expired · 429 too_many_requests /
//         too_many_attempts · 503 unavailable / busy.
//
// Built on the app sign-in's code machinery (member-app-auth.sql) — the same rate limits, send caps,
// breaker, contact matching and audit trail — but its codes and tickets are filed under their own key
// (HMAC of "info-update:" + the number), so a code texted for this form never signs anyone in to the
// app, and an app code never opens this form. As with sign-in, the request reply and its timing are
// the same whether or not the number is on file; only someone holding a correct code learns more.

import { parseContact, type Contact } from '../_shared/memberContact.ts';
import { macHex, randomToken, sha256Hex, sixDigitCode } from '../_shared/memberCrypto.ts';
import {
  adminClient, background, breakerOpen, clientIp, env, floor, json, loadConfig, logEvent, memberKeys, preflight,
  rateHit, RESEND_AFTER_SECONDS, sendSms, TICKET_TTL_SECONDS, type Admin, type AuthConfig,
} from '../_shared/memberAuthServer.ts';
import { cleanValues, NOTE_MAX, photoOk } from '../_shared/infoUpdate.ts';
import type { MemberKeys } from '../_shared/memberCrypto.ts';

const REPLY_FLOOR_MS = 600;
const FAIL_FLOOR_MS = 900;
const CODE_TTL_SECONDS = 600;        // ten minutes: long enough to find the phone and read the text
const SESSION_TTL_SECONDS = 3600;    // an hour to look everything over and take a photo

const MSG = {
  off: "Updating your info isn't available right now. Please try again later.",
  busy: 'This is busy right now. Please try again in a few minutes.',
};
const invalidCode = () => json({ error_code: 'invalid_code', error: "That code didn't work. Check the text and try again." }, 400);
const ticketExpired = () => json({ error_code: 'ticket_expired', error: 'That took a little too long. Please start again.' }, 400);
const sessionExpired = () => json({ error_code: 'session_expired', error: 'That took a little too long. Please confirm your number again.' }, 400);
const busy = () => json({ error_code: 'busy', error: MSG.busy }, 503);

const WAIT_MESSAGES: Record<string, { error: string; retry_after: number }> = {
  'info-req-contact-1m': { error: 'Please wait a minute before asking for another code.', retry_after: 60 },
  'info-req-contact-1h': { error: "You've asked for a few codes. Please wait an hour and try again.", retry_after: 3600 },
  'info-req-contact-1d': { error: "You've asked for several codes today. Please try again tomorrow, or call the church office.", retry_after: 86400 },
  'info-req-ip-10m':     { error: 'Too many tries from this network. Please wait a few minutes.', retry_after: 600 },
  'info-req-ip-1d':      { error: 'Too many tries from this network today. Please try again later.', retry_after: 3600 },
};

const textFor = (code: string) =>
  `${code} is your Bethesda Baptist Church code to update your info. It expires in 10 minutes. Never share it.`;

/** Codes and tickets for this form live under their own key, apart from app sign-in's. */
const formKey = (keys: MemberKeys, contact: Contact) => macHex(keys.contact, `info-update:${contact.key}`);

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return preflight();
  if (req.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
  const started = Date.now();
  const admin = adminClient();
  const keys = await memberKeys();
  const cfg = await loadConfig(admin);
  const body = await req.json().catch(() => ({}));
  const action = String(body?.action || '');

  /* on only once member-info-update.sql has added the switch (it starts on): before that, no code is sent that
     the rest of the form couldn't finish */
  if (!cfg || !keys || cfg.info_update_enabled !== true || !env.telnyxKey || !env.telnyxFrom) {
    return floor(started, REPLY_FLOOR_MS, json({ error_code: 'unavailable', error: MSG.off }, 503));
  }
  const ipId = await macHex(keys.ip, clientIp(req));

  try {
    if (action === 'submit') return await submit(started, admin, ipId, body);
    const contact = parseContact(body?.phone, 'phone');
    if (action === 'request') return await request(started, admin, keys, cfg, contact, ipId);
    if (!contact) return floor(started, FAIL_FLOOR_MS, action === 'choose' ? ticketExpired() : invalidCode());
    if (action === 'verify') return await verify(started, admin, keys, cfg, contact, ipId, String(body?.code ?? ''));
    if (action === 'choose') return await choose(started, admin, keys, contact, ipId, String(body?.ticket ?? ''), Number(body?.choice));
    return json({ error: 'Unknown action.' }, 400);
  } catch (e) {
    await logEvent(admin, { event: 'info_error', channel: 'sms', ipId, outcome: (e as Error)?.message ?? 'error' });
    return floor(started, FAIL_FLOOR_MS, busy());
  }
});

// ── 1. A code by text ─────────────────────────────────────────────────────────
async function request(started: number, admin: Admin, keys: MemberKeys, cfg: AuthConfig, contact: Contact | null, ipId: string) {
  if (!contact) {
    return floor(started, REPLY_FLOOR_MS, json({ error_code: 'invalid_phone', error: 'Type the 10-digit mobile number the church has for you.' }, 400));
  }
  if (breakerOpen(cfg)) return floor(started, REPLY_FLOOR_MS, busy());
  const contactId = await macHex(keys.contact, contact.key);
  const refused = await rateHit(admin, [
    { bucket: 'info-req-contact-1m', key: contactId, limit: 1,   window_seconds: 60 },
    { bucket: 'info-req-contact-1h', key: contactId, limit: 3,   window_seconds: 3600 },
    { bucket: 'info-req-contact-1d', key: contactId, limit: 5,   window_seconds: 86400 },
    { bucket: 'info-req-ip-10m',     key: ipId,      limit: 30,  window_seconds: 600 },
    { bucket: 'info-req-ip-1d',      key: ipId,      limit: 200, window_seconds: 86400 },
    { bucket: 'info-req-all-1h',     key: 'all',     limit: 600, window_seconds: 3600 },
  ]);
  if (refused) {
    await logEvent(admin, { event: 'info_request_rate_limited', channel: 'sms', contactId, ipId, outcome: refused });
    const wait = WAIT_MESSAGES[refused];
    return floor(started, REPLY_FLOOR_MS, wait ? json({ error_code: 'too_many_requests', ...wait }, 429) : busy());
  }
  background(sendIfMember(admin, keys, cfg, contact, contactId, ipId));
  return floor(started, REPLY_FLOOR_MS, json({ ok: true, expires_in: CODE_TTL_SECONDS, resend_after: RESEND_AFTER_SECONDS }));
}

// After the reply, so neither it nor its timing says who is on file.
async function sendIfMember(admin: Admin, keys: MemberKeys, cfg: AuthConfig, contact: Contact, contactId: string, ipId: string) {
  try {
    if (Math.random() < 0.05) { await admin.rpc('app_auth_purge'); await admin.rpc('app_info_update_purge'); }
    const { data: candidates, error: cErr } = await admin.rpc('app_login_candidates', { p_email: null, p_phone: contact.norm, p_since: null });
    if (cErr) throw new Error('candidates');
    if (!candidates?.length) {
      await logEvent(admin, { event: 'info_request_no_match', channel: 'sms', contactId, ipId });
      return;
    }
    // the church's texting budget for codes, shared with app sign-in
    const capped = await rateHit(admin, [
      { bucket: 'send-sms-1h', key: 'all', limit: cfg.sms_per_hour, window_seconds: 3600 },
      { bucket: 'send-sms-1d', key: 'all', limit: cfg.sms_per_day, window_seconds: 86400 },
    ]);
    if (capped) {
      await logEvent(admin, { event: 'info_send_capped', channel: 'sms', contactId, ipId, outcome: capped });
      return;
    }
    const codeId = await formKey(keys, contact);
    const code = sixDigitCode();
    const { error: iErr } = await admin.rpc('app_code_issue', {
      p_contact_id: codeId, p_channel: 'sms', p_code_mac: await macHex(keys.code, `${codeId}:${code}`), p_ttl_seconds: CODE_TTL_SECONDS,
    });
    if (iErr) throw new Error('issue');
    const result = await sendSms(contact.sendTo, code, textFor(code));
    await logEvent(admin, { event: result.ok ? 'info_send_ok' : 'info_send_failed', channel: 'sms', contactId, ipId, providerCode: result.providerCode });
  } catch (e) {
    await logEvent(admin, { event: 'info_request_error', channel: 'sms', contactId, ipId, outcome: (e as Error)?.message ?? 'error' });
  }
}

// ── 2. The code ───────────────────────────────────────────────────────────────
type Candidate = { member_id: string; name: string; household: string; matched_count: number };
async function candidatesFor(admin: Admin, contact: Contact, since: string): Promise<Candidate[]> {
  const { data, error } = await admin.rpc('app_login_candidates', { p_email: null, p_phone: contact.norm, p_since: since });
  if (error) throw new Error('candidates');
  return (data ?? []) as Candidate[];
}

async function verify(started: number, admin: Admin, keys: MemberKeys, cfg: AuthConfig, contact: Contact, ipId: string, rawCode: string) {
  const code = rawCode.replace(/\D/g, '');
  if (!/^\d{6}$/.test(code)) return floor(started, FAIL_FLOOR_MS, invalidCode());
  const contactId = await macHex(keys.contact, contact.key);
  const refused = await rateHit(admin, [
    { bucket: 'info-verify-contact-1d', key: contactId, limit: 10, window_seconds: 86400 },
    { bucket: 'info-verify-ip-10m',     key: ipId,      limit: 60, window_seconds: 600 },
  ]);
  if (refused) {
    await logEvent(admin, { event: 'info_verify_rate_limited', channel: 'sms', contactId, ipId, outcome: refused });
    return floor(started, FAIL_FLOOR_MS, json({
      error_code: 'too_many_attempts',
      error: refused === 'info-verify-ip-10m'
        ? 'Too many tries from this network. Please wait a few minutes.'
        : 'Too many tries for this number today. Please try again tomorrow, or call the church office.',
    }, 429));
  }

  const codeId = await formKey(keys, contact);
  const { data: rows, error } = await admin.rpc('app_code_consume', { p_contact_id: codeId, p_code_mac: await macHex(keys.code, `${codeId}:${code}`) });
  if (error) throw new Error('consume');
  const row = rows?.[0] as { ok: boolean; code_created_at: string } | undefined;
  if (!row || !row.ok) {
    await logEvent(admin, { event: 'info_verify_invalid', channel: 'sms', contactId, ipId, outcome: row ? 'live' : 'no_live_code' });
    if (row) {
      // wrong guesses at a live code count toward the same breaker as app sign-in
      const tripped = await rateHit(admin, [
        { bucket: 'verify-fail-1h', key: 'all', limit: cfg.breaker_fails_hour, window_seconds: 3600 },
        { bucket: 'verify-fail-1d', key: 'all', limit: cfg.breaker_fails_day, window_seconds: 86400 },
      ]);
      if (tripped) {
        await admin.rpc('app_breaker_open', { p_minutes: 60 });
        await logEvent(admin, { event: 'breaker_open', outcome: tripped });
      }
    }
    return floor(started, FAIL_FLOOR_MS, invalidCode());
  }

  const people = await candidatesFor(admin, contact, row.code_created_at);
  if (!people.length) {
    await logEvent(admin, { event: 'info_verify_no_member', channel: 'sms', contactId, ipId });
    return json({ status: 'no_member' });
  }
  if (people.length === 1) return await open(admin, people[0].member_id, row.code_created_at, contactId, ipId);

  const ticket = randomToken(32);
  const { error: tErr } = await admin.rpc('app_ticket_create', {
    p_ticket_hash: await sha256Hex(ticket), p_contact_id: codeId, p_channel: 'sms',
    p_member_ids: people.map((c) => c.member_id), p_code_created_at: row.code_created_at, p_ttl_seconds: TICKET_TTL_SECONDS,
  });
  if (tErr) throw new Error('ticket');
  await logEvent(admin, { event: 'info_choose_issued', channel: 'sms', contactId, ipId, outcome: String(people.length) });
  return json({ status: 'choose', ticket, people: people.map((c, i) => ({ choice: i + 1, name: c.name })) });
}

// "Which one is you?" — a family that shares one number.
async function choose(started: number, admin: Admin, keys: MemberKeys, contact: Contact, ipId: string, ticket: string, choice: number) {
  const refused = await rateHit(admin, [{ bucket: 'info-choose-ip-10m', key: ipId, limit: 30, window_seconds: 600 }]);
  if (refused) return floor(started, FAIL_FLOOR_MS, json({ error_code: 'too_many_attempts', error: 'Too many tries from this network. Please wait a few minutes.' }, 429));
  if (ticket.length < 32 || ticket.length > 64) return floor(started, FAIL_FLOOR_MS, ticketExpired());
  const codeId = await formKey(keys, contact);
  const contactId = await macHex(keys.contact, contact.key);
  const { data: rows, error } = await admin.rpc('app_ticket_use', { p_ticket_hash: await sha256Hex(ticket), p_contact_id: codeId });
  if (error) throw new Error('ticket_use');
  const t = rows?.[0] as { member_ids: string[]; code_created_at: string } | undefined;
  if (!t || !Number.isInteger(choice) || choice < 1 || choice > t.member_ids.length) {
    await logEvent(admin, { event: 'info_ticket_invalid', channel: 'sms', contactId, ipId });
    return floor(started, FAIL_FLOOR_MS, ticketExpired());
  }
  const memberId = t.member_ids[choice - 1];
  if (!(await candidatesFor(admin, contact, t.code_created_at)).some((c) => c.member_id === memberId)) {
    await logEvent(admin, { event: 'info_ticket_stale', channel: 'sms', contactId, ipId });
    return floor(started, FAIL_FLOOR_MS, ticketExpired());
  }
  return await open(admin, memberId, t.code_created_at, contactId, ipId);
}

/** A verified visit: the page keeps the token for an hour; only its hash is stored. */
async function open(admin: Admin, memberId: string, codeCreatedAt: string, contactId: string, ipId: string) {
  const session = randomToken(32);
  const hash = await sha256Hex(session);
  const { data: made, error } = await admin.rpc('app_info_session_create', {
    p_token_hash: hash, p_member_id: memberId, p_code_created_at: codeCreatedAt, p_ttl_seconds: SESSION_TTL_SECONDS,
  });
  if (error || made !== true) throw new Error('session');
  const { data: profile, error: pErr } = await admin.rpc('app_info_profile', { p_token_hash: hash });
  if (pErr || !profile) throw new Error('profile');
  await logEvent(admin, { event: 'info_opened', channel: 'sms', contactId, ipId, memberId });
  return json({ status: 'ready', session, profile, expires_in: SESSION_TTL_SECONDS });
}

// ── 3. Their changes ──────────────────────────────────────────────────────────
async function submit(started: number, admin: Admin, ipId: string, body: Record<string, unknown>) {
  const session = String(body?.session ?? '');
  if (session.length < 32 || session.length > 64) return floor(started, FAIL_FLOOR_MS, sessionExpired());
  const hash = await sha256Hex(session);
  const refused = await rateHit(admin, [
    { bucket: 'info-submit-ip-10m',     key: ipId, limit: 30, window_seconds: 600 },
    { bucket: 'info-submit-session-1h', key: hash, limit: 10, window_seconds: 3600 },
  ]);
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
  await logEvent(admin, { event: `info_${status}`, channel: 'sms', ipId });
  return json({ status });
}
