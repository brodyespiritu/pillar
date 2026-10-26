/*
 * Care emails at 8 AM and 4 PM (user, 2026-10-26: "Change it to where care
 * emails go out at 8am and 4pm"), as the care texts go, with a reminder before
 * each appointment or surgery.
 *
 * pg_cron calls this every minute (care-emails-schedule.sql). At 8:00 AM and
 * 4:00 PM it emails the care texts' digest (_shared/careEmail.ts → careDigest)
 * to the Care Team email group and no other (never the Prayer List): people
 * added to care, visits and calls logged and records edited since the last one,
 * who is still in hospital, and at 8 AM today's appointments and surgeries. 8 AM
 * covers since 4 PM yesterday, 4 PM since 8 AM (churchClock.windowFor). A slot
 * stays open two hours, so one that couldn't go is tried again; its row in
 * care_email_sends, claimed before it goes, means each goes once. Nothing to
 * say, nothing sent.
 *
 * Earlier the same day these went as changes happened. care_email_settings.
 * sent_through is where that stopped, so the first slot after doesn't repeat
 * what already went; each slot moves it on.
 *
 * And on every run, 30 minutes before each appointment or surgery today, a
 * reminder (user, 2026-10-26: "Make sure that Care emails go out with surgery
 * and appointment reminders"), claimed in care_email_notices so each goes once.
 *
 * EACH PERSON THEIR OWN COPY (user, 2026-10-26: "Do their own copy for the
 * emails"), as the prayer list goes: one email with all 33 on it sat
 * undelivered at every Gmail address, while one each gets through. Nobody sees
 * who else is on Care Team. Sent a hundred at a time with Resend's batch call.
 *
 * Deploy with --no-verify-jwt:
 *   supabase functions deploy care-emails --no-verify-jwt
 * The schedule authenticates with CARES_CRON_SECRET, which is not a JWT; the
 * check below is the real gate. Email goes through Resend from
 * cares@bethesdaupdates.org with CARE_EMAILS_RESEND_KEY, a key that may send
 * from that domain (see FROM below); CARE_EMAILS_FROM overrides the address.
 *
 * Try it without sending (service role only, as it shows care details):
 *   curl -X POST '.../functions/v1/care-emails' -H 'Authorization: Bearer <SERVICE_ROLE>' \
 *        -H 'Content-Type: application/json' -d '{"dryRun":true,"slot":480}'
 * `slot` (480 or 960) and `day` ("2026-10-27") pick a send to preview whatever the time.
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { systemCaller } from '../_shared/callers.ts';
import { wallClock, isoDay, currentSlot, windowFor } from '../_shared/churchClock.ts';
import { wherePlace } from '../_shared/careDigest.ts';
import { upcomingCareEvents } from '../_shared/careEvents.ts';
import { CARE_TEAM, CARE_EMAIL_SLOTS, MORNING, careEmail, careReminderEmail } from '../_shared/careEmail.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const CRON_SECRET  = Deno.env.get('CARES_CRON_SECRET') || '';
/* From bethesdaupdates.org, which Gmail already trusts (user, 2026-10-26: "it came through from
   noreply, switch care emails to .org"): the first send from .app reached every other provider but
   sat undelivered at every Gmail address. The app's RESEND_API_KEY is limited to bethesdaupdates.app,
   so .org needs a key of its own, CARE_EMAILS_RESEND_KEY; until it is set, they stay on .app. */
const CARE_KEY     = Deno.env.get('CARE_EMAILS_RESEND_KEY') || '';
const RESEND_KEY   = CARE_KEY || Deno.env.get('RESEND_API_KEY') || '';
const FROM         = Deno.env.get('CARE_EMAILS_FROM')
  || (CARE_KEY ? 'Bethesda Cares <cares@bethesdaupdates.org>' : 'Bethesda Cares <cares@bethesdaupdates.app>');

const SLOT_RETRY_MIN = 120;           // as the care texts: a slot stays open two hours
const REMIND_MIN = 30;                // a reminder this long before (less, if it was written down later)
const NOTE_FRESH_DAYS = 2;            // as cares-recap: how old a note may be and still say "today"
const PER_BATCH = 100;        // Resend's most emails in one batch call
const GAP_MS = 600;           // and two calls a second

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const validEmail = (e: string) => /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(e);

/* Up to a hundred copies, one person each, in one call. Retried once when Resend is busy. */
async function sendBatch(to: string[], mail: { subject: string; text: string; html: string }, key: string) {
  const attempt = () => fetch('https://api.resend.com/emails/batch', {
    method: 'POST',
    headers: { Authorization: `Bearer ${RESEND_KEY}`, 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify(to.map(one => ({
      from: FROM, to: [one], subject: mail.subject, text: mail.text, html: mail.html,
      headers: { 'Auto-Submitted': 'auto-generated', 'X-Auto-Response-Suppress': 'All' },
    }))),
    signal: AbortSignal.timeout(30000),
  });
  for (let i = 0; i < 2; i++) {
    let res: Response;
    try { res = await attempt(); } catch (e) { if (i) return { ok: false, error: `network: ${String(e)}` }; continue; }
    if (res.ok) return { ok: true, error: '' };
    const body = await res.json().catch(() => ({}));
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || i) return { ok: false, error: `resend ${res.status} ${String(body?.name || body?.message || '')}`.trim() };
    await new Promise(r => setTimeout(r, 1500));
  }
  return { ok: false, error: 'resend unknown' };
}

/* Care Team's addresses, each once. */
async function careTeamAddresses(supabase: any) {
  const { data: list, error } = await supabase.from('email_config').select('email').eq('group_name', CARE_TEAM);
  if (error) throw new Error(`email_config: ${error.message}`);
  const seen = new Set<string>();
  return (list || []).map((r: any) => String(r.email || '').trim())
    .filter((a: string) => validEmail(a) && !seen.has(a.toLowerCase()) && seen.add(a.toLowerCase()));
}

/* Everyone in care, with what the digest and the schedule read from them. */
async function careMembers(supabase: any) {
  const { data, error } = await supabase.from('care_members')
    .select('id, full_name, status, category, priority, care_notes, surgery_date, surgery_type, surgeon_name, admission_date, hospital_name, room_number, floor, updated_at, created_at, contact_logs(notes, created_at)')
    .neq('status', 'Inactive');
  if (error) throw new Error(`care_members: ${error.message}`);
  return data || [];
}

/* Today's appointments and surgeries, read as the care texts read them (cares-recap): a note's
   "today" or "tomorrow" is trusted for NOTE_FRESH_DAYS. */
function todaysEvents(members: any[], now: Date) {
  const freshCutoff = Date.now() - NOTE_FRESH_DAYS * 864e5;
  return upcomingCareEvents(members, now, { pastDays: 0, aheadDays: 0 })
    .filter((x: any) => x.date === isoDay(now))
    .filter((x: any) => !x.relative || new Date(x.anchor || x.member.updated_at || 0).getTime() >= freshCutoff);
}

/*
 * Thirty minutes before each appointment or surgery today — or as soon as it's known, if later — a
 * reminder to Care Team. Each is claimed in care_email_notices before it goes, so it goes once, and
 * without that table none goes at all; one nobody received is let go, to be tried again next run.
 */
async function sendReminders(supabase: any, recipients: string[], today: any[], now: Date, dryRun: boolean) {
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const due = today.filter((x: any) => x.time && x.time.minutes - nowMin > 0 && x.time.minutes - nowMin <= REMIND_MIN);
  if (dryRun) return { due: due.map((x: any) => careReminderEmail(x, { minutes: x.time.minutes - nowMin, at: now }).subject) };
  if (!due.length) return { due: 0 };
  if (!recipients.length || !RESEND_KEY) return { due: due.length, skipped: !recipients.length ? 'no addresses' : 'no Resend key' };

  const out: any[] = [];
  for (const x of due) {
    const ref = `${x.member.id}:${x.date}:${x.time.minutes}`;
    const { error: cErr } = await supabase.from('care_email_notices').insert({ kind: 'reminder', ref });
    if (cErr) { if (cErr.code !== '23505') out.push({ error: `care_email_notices: ${cErr.message}` }); continue; }
    const mail = careReminderEmail(x, { minutes: x.time.minutes - nowMin, at: now, group: CARE_TEAM });
    const sent = await deliver(recipients, mail, `care-reminder-${ref}-${Date.now()}`);
    if (!sent.delivered.length) {
      await supabase.from('care_email_notices').delete().eq('kind', 'reminder').eq('ref', ref);
      out.push({ sent: 0, error: sent.errors.join('; ') });
      continue;
    }
    await supabase.from('care_email_notices').update({ recipients: sent.delivered.length, note: sent.errors.join('; ') || null })
      .eq('kind', 'reminder').eq('ref', ref);
    await logSend(supabase, mail.subject, sent.delivered);
    out.push({ sent: sent.delivered.length });
  }
  return { due: due.length, sent: out };
}

/* One copy each, a hundred to a call. */
async function deliver(recipients: string[], mail: { subject: string; text: string; html: string }, key: string) {
  const delivered: string[] = [];
  const errors: string[] = [];
  for (let i = 0; i < recipients.length; i += PER_BATCH) {
    if (i) await new Promise(r => setTimeout(r, GAP_MS));
    const part = recipients.slice(i, i + PER_BATCH);
    const r = await sendBatch(part, mail, `${key}-${i / PER_BATCH}`);
    if (r.ok) delivered.push(...part); else errors.push(r.error);
  }
  return { delivered, errors };
}

/* The same log the emails sent by hand write to. */
async function logSend(supabase: any, subject: string, delivered: string[]) {
  await supabase.from('recap_sends').insert({
    subject, recipients: delivered, recipient_count: delivered.length, sender_name: 'Pillar (automatic)', created_by: null,
  });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

  const caller = systemCaller(req, { serviceRole: SERVICE_ROLE, cronSecret: CRON_SECRET });
  if (!caller) return json({ error: 'Not authorised.' }, 401);

  const b = await req.json().catch(() => ({}));
  const dryRun = b?.dryRun === true;
  /* A dry run hands back care details, so only the service role may ask for one. */
  if (dryRun && caller !== 'service') return json({ error: 'Dry runs need the service role.' }, 401);

  try {
    const supabase = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } });

    const { data: settings, error: sErr } = await supabase.from('care_email_settings')
      .select('enabled, group_name, sent_through').eq('id', 1).maybeSingle();
    if (sErr) throw new Error(`settings: ${sErr.message}`);
    if (!dryRun && !settings?.enabled) return json({ skipped: 'switched off' });
    /* Care Team and nothing else, ever — never the Prayer List (user, 2026-10-26: "It absolutely
       CANNOT. It goes to a separate care team"). The database refuses any other group too; this is
       the second lock, and the addresses below are read for Care Team alone. */
    if (settings?.group_name !== CARE_TEAM) return json({ skipped: `care emails go only to ${CARE_TEAM}` });
    const group = CARE_TEAM;
    const recipients = await careTeamAddresses(supabase);

    const now = wallClock();
    const members = await careMembers(supabase);
    const today = todaysEvents(members, now);

    /* The reminders first, on every run: an appointment at 2:15 is no use in the 4 PM email. */
    const reminders = await sendReminders(supabase, recipients, today, now, dryRun);
    const reply = (body: Record<string, unknown>, status = 200) => json({ ...body, reminders }, status);

    /* ── The 8 AM or 4 PM email ── */
    const slot = dryRun && CARE_EMAIL_SLOTS.includes(Number(b?.slot))
      ? Number(b.slot) : currentSlot(now, CARE_EMAIL_SLOTS, SLOT_RETRY_MIN);
    if (slot === null) return reply({ skipped: 'not a send time' });
    const asked = dryRun && /^\d{4}-\d{2}-\d{2}$/.test(String(b?.day || '')) ? String(b.day).split('-').map(Number) : null;
    const day = asked ? new Date(asked[0], asked[1] - 1, asked[2]) : new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const sentOn = isoDay(day);
    if (!dryRun) {
      const { data: done } = await supabase.from('care_email_sends')
        .select('sent_on').eq('sent_on', sentOn).eq('slot', slot).maybeSingle();
      if (done) return reply({ skipped: 'already sent', slot, day: sentOn });
    }

    /* Since the slot before — but not again what already went as it happened, the day the emails
       moved to 8 and 4. */
    const w = windowFor(day, slot, CARE_EMAIL_SLOTS);
    const floor = settings?.sent_through ? new Date(settings.sent_through) : null;
    const s = (floor && floor > w.start && floor < w.end ? floor : w.start).toISOString();
    const e = w.end.toISOString();

    /* ── What changed, found as the staff's care texts find it (cares-recap) ── */

    // 1. Added to care.
    const { data: addedRows, error: addErr } = await supabase.from('care_members')
      .select('id, full_name, category, priority, care_notes, hospital_name, room_number, floor, admission_date, surgery_date, surgery_type, surgeon_name, created_at')
      .gte('created_at', s).lt('created_at', e).order('created_at', { ascending: true });
    if (addErr) throw new Error(`care_members: ${addErr.message}`);
    const added = addedRows || [];
    const addedIds = new Set(added.map(a => a.id));

    // 2. Visits and calls logged.
    const { data: logs, error: logErr } = await supabase.from('contact_logs')
      .select('notes, created_at, member_id, type, logged_by_name, care_members(full_name, category, hospital_name, room_number, floor)')
      .gte('created_at', s).lt('created_at', e).order('created_at', { ascending: true });
    if (logErr) throw new Error(`contact_logs: ${logErr.message}`);
    const updates = (logs || [])
      .filter(l => String(l.notes || '').trim())
      .map(l => {
        const cm = (l as any).care_members || {};
        return { name: cm.full_name || 'Unknown', notes: l.notes, id: l.member_id, where: cm.category === 'Hospitalized' ? wherePlace(cm) : '' };
      });
    const loggedIds = new Set(updates.map(u => u.id));

    /* 3. Records edited, and not already named as added or logged. What each edit was comes from
       change_log's field-level diff, matched by name; a missing row falls back to where the record
       stands now (careDigest.renderEdit). */
    const { data: changedRows, error: chErr } = await supabase.from('care_members')
      .select('id, full_name, status, category, hospital_name, room_number, floor, care_notes, updated_at')
      .neq('status', 'Inactive').gte('updated_at', s).lt('updated_at', e);
    if (chErr) throw new Error(`care_members: ${chErr.message}`);
    const editedRows = (changedRows || []).filter(m => !addedIds.has(m.id) && !loggedIds.has(m.id));
    const detailFor = new Map<string, string[]>();
    if (editedRows.length) {
      const { data: changes } = await supabase.from('change_log')
        .select('member_name, details, created_at').eq('action', 'Updated')
        .gte('created_at', s).lt('created_at', e).order('created_at', { ascending: true });
      for (const c of changes || []) {
        const k = String(c.member_name || '').trim().toLowerCase();
        if (!k || !String(c.details || '').trim()) continue;
        if (!detailFor.has(k)) detailFor.set(k, []);
        detailFor.get(k)!.push(String(c.details).trim());
      }
    }
    const edited = editedRows.map(m => ({
      name: m.full_name,
      details: (detailFor.get(String(m.full_name || '').trim().toLowerCase()) || []).join('; '),
      category: m.category, hospital_name: m.hospital_name, room_number: m.room_number, floor: m.floor, care_notes: m.care_notes,
    }));
    const editedIds = new Set(editedRows.map(m => m.id));

    /* 4. Still in a hospital bed and not named above, as the texts' Ongoing; 5. at 8 AM, today. */
    const ongoing = members.filter((m: any) => m.category === 'Hospitalized' && m.status !== 'Resolved'
      && !addedIds.has(m.id) && !loggedIds.has(m.id) && !editedIds.has(m.id));
    const events = slot === MORNING ? today : [];

    const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), Math.floor(slot / 60), slot % 60);
    const mail = careEmail({ added, updates, edited, ongoing, events, at, group });

    if (dryRun) {
      return reply({ dryRun: true, slot, day: sentOn, window: { start: s, end: e }, group, recipients: recipients.length,
        subject: mail?.subject ?? null, text: mail?.text ?? null, people: mail?.people ?? 0 });
    }
    if (mail && recipients.length && !RESEND_KEY) throw new Error('RESEND_API_KEY is not set.');

    /* Claim the slot first: a second run that gets here finds it taken and stops. */
    const { error: claimErr } = await supabase.from('care_email_sends')
      .insert({ sent_on: sentOn, slot, group_name: group, people: mail?.people ?? 0, recipients: 0 });
    if (claimErr) return reply({ skipped: 'another run has this slot', slot, day: sentOn });
    await supabase.from('care_email_settings').update({ sent_through: e }).eq('id', 1);

    const done = (note: string) => supabase.from('care_email_sends').update({ note }).eq('sent_on', sentOn).eq('slot', slot);
    if (!mail) { await done('nothing to say'); return reply({ skipped: 'nothing to say', slot, day: sentOn }); }
    if (!recipients.length) { await done(`nobody on ${group} has an email address`); return reply({ skipped: 'no addresses', slot }); }

    const sent = await deliver(recipients, mail, `care-emails-${sentOn}-${slot}-${Date.now()}`);
    if (!sent.delivered.length) {
      /* Nobody got it: hand the slot back so the next run tries again. */
      await supabase.from('care_email_sends').delete().eq('sent_on', sentOn).eq('slot', slot);
      return reply({ error: `Nothing was sent: ${sent.errors.join('; ')}` }, 502);
    }
    await supabase.from('care_email_sends').update({ recipients: sent.delivered.length, note: sent.errors.join('; ') || null })
      .eq('sent_on', sentOn).eq('slot', slot);
    await logSend(supabase, mail.subject, sent.delivered);

    return reply({ sent: sent.delivered.length, failed: recipients.length - sent.delivered.length, people: mail.people, group, slot, day: sentOn });
  } catch (err) {
    return json({ error: String((err as Error)?.message || err) }, 500);
  }
});
