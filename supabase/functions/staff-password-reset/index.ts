// Supabase Edge Function — a staff member resets their own Pillar password, from the
// sign-in screen (user, 2026-10-21: "do self serve password reset. Maybe a unique way of
// confirming?").
//
// Confirming takes two things they have: the email that is their username, and the phone on
// their staff record. A 6-digit code is texted to that phone and entered on the PIN screen's
// keypad; the right code earns a ticket good for ten minutes; the ticket sets the new
// password. Then a text tells them it changed, so a change they did not make is noticed.
//
//   POST { action: 'send',   email }                   → { ok: true } — the same answer whether or
//                                                         not the email is staff with a phone, so it
//                                                         cannot be used to find out who is
//   POST { action: 'verify', email, code }             → { ticket } | { error }
//   POST { action: 'set',    email, ticket, password } → { ok: true } | { error }
//
// Limits: three codes an hour for an email, ten an hour from one address; five wrong tries
// spend a code; codes and tickets last ten minutes; only hashes are stored.
//
// Called before anyone is signed in, so there is no JWT to check:
//   npx supabase functions deploy staff-password-reset --no-verify-jwt
// Needs supabase/staff-password-reset.sql, supabase/member-app-auth.sql (app_rate_hit_many),
// and the Telnyx secrets texting already uses.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { toE164 } from '../_shared/phone.ts';
import { readProviderReply } from '../_shared/sendErrors.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const TELNYX_KEY = Deno.env.get('TELNYX_API_KEY') || '';
const TELNYX_FROM = Deno.env.get('TELNYX_CODE_FROM_NUMBER') || Deno.env.get('TELNYX_FROM_NUMBER') || '';

const CODE_TTL_S = 10 * 60;
const TICKET_TTL_S = 10 * 60;
const MAX_TRIES = 5;
const MIN_PASSWORD = 8;
const SEND_FLOOR_MS = 1200;   // every 'send' answers no sooner than this, found or not

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

const enc = new TextEncoder();
async function sha(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
/* Keyed with the service key, so a leaked row cannot be tried offline. */
const hashOf = (kind: string, staffId: string, secret: string) => sha(`${SERVICE_ROLE}:${kind}:${staffId}:${secret}`);
function sameHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}
const sixDigits = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, '0');
const ticketOf = () => [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');

function clientIp(req: Request): string {
  const cf = req.headers.get('cf-connecting-ip');
  if (cf) return cf.trim();
  const xff = (req.headers.get('x-forwarded-for') || '').split(',').map((s) => s.trim()).filter(Boolean);
  return xff.length ? xff[xff.length - 1] : 'unknown';
}

/* Keeps the text going after the reply. */
function background(p: Promise<unknown>) {
  const rt = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(p);
  else p.catch(() => {});
}

async function text(to: string, body: string): Promise<boolean> {
  if (!TELNYX_KEY || !TELNYX_FROM || !to) return false;
  try {
    const res = await fetch('https://api.telnyx.com/v2/messages', {
      method: 'POST',
      headers: { Authorization: `Bearer ${TELNYX_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: TELNYX_FROM, to, text: body }),
      signal: AbortSignal.timeout(8000),
    });
    const { error } = await readProviderReply(res);
    if (error) console.warn('staff-password-reset: text not sent:', error);
    return !error;
  } catch (e) {
    console.warn('staff-password-reset: text not sent:', (e as Error)?.message || e);
    return false;
  }
}

type Admin = ReturnType<typeof createClient>;
type Staff = { id: string; name: string | null; email: string | null; phone: string | null; phone10: string | null; active: boolean | null };

/* The active staff member with exactly this email (any case), or null. */
async function staffByEmail(admin: Admin, email: string): Promise<Staff | null> {
  const like = email.replace(/[\\%_]/g, (c) => `\\${c}`);
  const { data } = await admin.from('staff').select('id, name, email, phone, phone10, active').ilike('email', like).limit(5);
  const s = ((data as Staff[] | null) || []).find((r) => String(r.email || '').trim().toLowerCase() === email);
  return s && s.active !== false ? s : null;
}
const phoneOf = (s: Staff) => toE164(s.phone10 || s.phone || '');

/* null = allowed; otherwise the bucket that refused. */
async function limited(admin: Admin, hits: { bucket: string; key: string; limit: number; window_seconds: number }[]) {
  const { data, error } = await admin.rpc('app_rate_hit_many', { p_hits: hits });
  if (error) throw new Error('rate limit check failed');
  return (data as string | null) ?? null;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return reply({ error: 'POST only.' }, 405);
  const started = Date.now();
  try {
    const b = await req.json().catch(() => ({}));
    const action = String(b?.action || '');
    const email = String(b?.email || '').trim().toLowerCase().slice(0, 254);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply({ error: 'Enter the email you sign in with.' }, 400);
    const admin = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } });
    const emailKey = await sha(`staff-reset:email:${email}`);

    if (action === 'send') {
      const refused = await limited(admin, [
        { bucket: 'staff_reset_send_email', key: emailKey, limit: 3, window_seconds: 3600 },
        { bucket: 'staff_reset_send_ip', key: await sha(`staff-reset:ip:${clientIp(req)}`), limit: 10, window_seconds: 3600 },
      ]);
      if (refused) return reply({ error: 'Too many codes asked for. Try again in an hour.' }, 429);

      const s = await staffByEmail(admin, email);
      const to = s ? phoneOf(s) : '';
      if (s && to) {
        const code = sixDigits();
        /* A new code replaces any still open. */
        await admin.from('staff_reset_codes').update({ used_at: new Date().toISOString() }).eq('staff_id', s.id).is('used_at', null);
        const { error } = await admin.from('staff_reset_codes').insert({
          staff_id: s.id, code_hash: await hashOf('code', s.id, code),
          expires_at: new Date(Date.now() + CODE_TTL_S * 1000).toISOString(),
        });
        if (error) throw new Error(error.message);
        background(text(to, `${code} is your Pillar password reset code. It expires in 10 minutes. If you didn't ask for it, ignore this text.`));
      }
      /* The same answer, at the same pace, whoever asked. */
      const wait = SEND_FLOOR_MS - (Date.now() - started);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      return reply({ ok: true });
    }

    if (action === 'verify') {
      const code = String(b?.code || '').replace(/\D/g, '');
      const refused = await limited(admin, [
        { bucket: 'staff_reset_verify_email', key: emailKey, limit: 15, window_seconds: 3600 },
      ]);
      if (refused) return reply({ error: 'Too many tries. Ask for a new code in an hour.' }, 429);
      const s = await staffByEmail(admin, email);
      if (!s || code.length !== 6) return reply({ error: 'That code isn’t right.' }, 400);
      const { data: row } = await admin.from('staff_reset_codes')
        .select('id, code_hash, expires_at, attempts, ticket_hash')
        .eq('staff_id', s.id).is('used_at', null).is('ticket_hash', null)
        .order('created_at', { ascending: false }).limit(1).maybeSingle();
      if (!row || new Date(row.expires_at as string).getTime() < Date.now()) {
        return reply({ error: 'That code has expired. Ask for a new one.' }, 400);
      }
      if ((row.attempts as number) >= MAX_TRIES) return reply({ error: 'Too many wrong tries. Ask for a new code.' }, 400);
      if (!sameHex(await hashOf('code', s.id, code), row.code_hash as string)) {
        const tries = (row.attempts as number) + 1;
        await admin.from('staff_reset_codes').update({ attempts: tries }).eq('id', row.id);
        return reply({ error: tries >= MAX_TRIES ? 'Too many wrong tries. Ask for a new code.' : 'That code isn’t right.' }, 400);
      }
      const ticket = ticketOf();
      await admin.from('staff_reset_codes').update({
        ticket_hash: await hashOf('ticket', s.id, ticket),
        ticket_expires_at: new Date(Date.now() + TICKET_TTL_S * 1000).toISOString(),
      }).eq('id', row.id);
      return reply({ ticket });
    }

    if (action === 'set') {
      const ticket = String(b?.ticket || '');
      const password = String(b?.password || '');
      if (password.length < MIN_PASSWORD) return reply({ error: `Use at least ${MIN_PASSWORD} characters.` }, 400);
      if (password.length > 72) return reply({ error: 'That password is too long.' }, 400);
      const s = await staffByEmail(admin, email);
      if (!s || !/^[0-9a-f]{64}$/.test(ticket)) return reply({ error: 'That took too long. Start again.' }, 400);
      const { data: row } = await admin.from('staff_reset_codes')
        .select('id, ticket_expires_at')
        .eq('staff_id', s.id).eq('ticket_hash', await hashOf('ticket', s.id, ticket)).is('used_at', null)
        .maybeSingle();
      if (!row || new Date(row.ticket_expires_at as string).getTime() < Date.now()) {
        return reply({ error: 'That took too long. Start again.' }, 400);
      }
      /* Spent before the change, so the ticket can never be used twice. */
      await admin.from('staff_reset_codes').update({ used_at: new Date().toISOString() }).eq('id', row.id);
      const { error } = await admin.auth.admin.updateUserById(s.id, { password });
      if (error) return reply({ error: /weak|short|pwned|leaked/i.test(error.message) ? 'Choose a stronger password.' : 'That didn’t work. Start again.' }, 400);
      const to = phoneOf(s);
      if (to) background(text(to, 'Your Pillar password was just changed. If that wasn\'t you, tell an admin right away.'));
      return reply({ ok: true });
    }

    return reply({ error: 'Unknown action.' }, 400);
  } catch (e) {
    console.error('staff-password-reset:', (e as Error)?.message || e);
    return reply({ error: 'Something went wrong. Try again in a moment.' }, 500);
  }
});
