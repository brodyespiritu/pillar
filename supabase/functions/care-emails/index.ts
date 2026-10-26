/*
 * Care emails, as care updates happen (user, 2026-10-25: "Anytime there is a
 * care update, can we send a group email?"; 2026-10-26: "make sure the care
 * emails are sent out as updates actively happen in the care system instead of
 * 8AM and 4PM. Only care TEXTS should be 8AM and 4PM").
 *
 * pg_cron calls this every minute (care-emails-schedule.sql). It emails what
 * changed in the Care List since the last email — people added to care, visits
 * and calls logged, records edited — worded as the staff's care texts word them
 * (_shared/careEmail.ts → careDigest), to the Care Team email group and no other
 * (never the Prayer List). An email goes once the Care List has been quiet for
 * SETTLE_MS, with everything since the last one, so a burst — someone added and
 * visits logged a minute apart, a record saved twice — goes as one email;
 * changes that keep coming go at most MAX_WAIT_MS after the first. Nothing
 * changed, nothing sent.
 *
 * And, like the care texts (user, 2026-10-26: "Make sure that Care emails go out
 * with surgery and appointment reminders" — as it happens, plus 8 AM, and
 * reminders too): at 8 AM, today's appointments and surgeries and who is still
 * in hospital; and 30 minutes before each appointment or surgery, a reminder
 * (sendNotices, care_email_notices).
 *
 * Where the last email stopped is care_email_settings.sent_through. A run
 * claims the next stretch by moving it on, only if it is still where the run
 * found it, so two runs never send the same change; a send nobody received
 * moves it back to be tried again. While the emails are switched off it keeps
 * moving, so switching them on doesn't send a backlog.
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
 *        -H 'Content-Type: application/json' -d '{"dryRun":true}'
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { systemCaller } from '../_shared/callers.ts';
import { wallClock, isoDay } from '../_shared/churchClock.ts';
import { wherePlace } from '../_shared/careDigest.ts';
import { upcomingCareEvents } from '../_shared/careEvents.ts';
import { CARE_TEAM, SETTLE_MS, careEmail, careMorningEmail, careReminderEmail } from '../_shared/careEmail.ts';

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

const COMMIT_MS = 30 * 1000;           // a change this new may not be readable yet
const MAX_WAIT_MS = 30 * 60 * 1000;    // changes that keep coming still go this soon after the first
const MORNING_MIN = 8 * 60;           // the 8 AM email, as the 8 AM text
const MORNING_UNTIL = 11 * 60;        // and not after this: a morning schedule at noon is stale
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

/*
 * The 8 AM email and the reminders, on every run beside the updates. Today's appointments and
 * surgeries are read as the care texts read them (cares-recap): upcomingCareEvents, today's only,
 * a note's "today" or "tomorrow" trusted for NOTE_FRESH_DAYS. Each is claimed in care_email_notices
 * before it goes, so it goes once — and without that table nothing goes at all. One nobody received
 * is let go, to be tried again on the next run.
 */
async function sendNotices(supabase: any, recipients: string[], dryRun: boolean) {
  const now = wallClock();
  const day = isoDay(now);
  const nowMin = now.getHours() * 60 + now.getMinutes();

  const { data: members, error } = await supabase.from('care_members')
    .select('id, full_name, status, category, priority, care_notes, surgery_date, surgery_type, surgeon_name, admission_date, hospital_name, room_number, floor, updated_at, created_at, contact_logs(notes, created_at)')
    .neq('status', 'Inactive');
  if (error) return { error: `care_members: ${error.message}` };
  const freshCutoff = Date.now() - NOTE_FRESH_DAYS * 864e5;
  const today = upcomingCareEvents(members || [], now, { pastDays: 0, aheadDays: 0 })
    .filter((x: any) => x.date === day)
    .filter((x: any) => !x.relative || new Date(x.anchor || x.member.updated_at || 0).getTime() >= freshCutoff);
  const ongoing = (members || []).filter((m: any) => m.category === 'Hospitalized' && m.status !== 'Resolved');
  const morning = careMorningEmail({ events: today, ongoing, at: now, group: CARE_TEAM });
  const due = today.filter((x: any) => x.time && x.time.minutes - nowMin > 0 && x.time.minutes - nowMin <= REMIND_MIN);

  if (dryRun) {
    return { morning: morning ? { subject: morning.subject, text: morning.text } : null, today: today.length,
      remindersDue: due.map((x: any) => careReminderEmail(x, { minutes: x.time.minutes - nowMin, at: now }).subject) };
  }
  if (!recipients.length) return { skipped: `nobody on ${CARE_TEAM} has an email address` };
  if (!RESEND_KEY) return { error: 'RESEND_API_KEY is not set.' };

  const out: Record<string, unknown> = {};
  /* A notice is claimed before it goes; false when it has gone already, or can't be claimed. */
  const claim = async (kind: string, ref: string) => {
    const { error: cErr } = await supabase.from('care_email_notices').insert({ kind, ref });
    if (!cErr) return true;
    if (cErr.code !== '23505') out.error = `care_email_notices: ${cErr.message}`;
    return false;
  };
  const deliver = async (kind: string, ref: string, mail: { subject: string; text: string; html: string }) => {
    const delivered: string[] = [];
    const errors: string[] = [];
    const stamp = Date.now();
    for (let i = 0; i < recipients.length; i += PER_BATCH) {
      if (i) await new Promise(r => setTimeout(r, GAP_MS));
      const part = recipients.slice(i, i + PER_BATCH);
      const r = await sendBatch(part, mail, `care-${kind}-${ref}-${stamp}-${i / PER_BATCH}`);
      if (r.ok) delivered.push(...part); else errors.push(r.error);
    }
    if (!delivered.length) {
      await supabase.from('care_email_notices').delete().eq('kind', kind).eq('ref', ref);
      return { sent: 0, error: errors.join('; ') };
    }
    await supabase.from('care_email_notices').update({ recipients: delivered.length, note: errors.join('; ') || null })
      .eq('kind', kind).eq('ref', ref);
    await supabase.from('recap_sends').insert({
      subject: mail.subject, recipients: delivered, recipient_count: delivered.length, sender_name: 'Pillar (automatic)', created_by: null,
    });
    return { sent: delivered.length };
  };

  /* At 8 AM, once — or on the first run after, until 11. A morning with nothing on it is marked
     done without an email. */
  if (nowMin >= MORNING_MIN && nowMin < MORNING_UNTIL && await claim('morning', day)) {
    if (morning) out.morning = await deliver('morning', day, morning);
    else {
      await supabase.from('care_email_notices').update({ recipients: 0, note: 'nothing today' }).eq('kind', 'morning').eq('ref', day);
      out.morning = { skipped: 'nothing today' };
    }
  }

  /* Thirty minutes before each appointment or surgery today — or as soon as it's known, if later. */
  const reminders = [];
  for (const x of due) {
    const ref = `${x.member.id}:${x.date}:${x.time.minutes}`;
    if (!(await claim('reminder', ref))) continue;
    reminders.push(await deliver('reminder', ref, careReminderEmail(x, { minutes: x.time.minutes - nowMin, at: now, group: CARE_TEAM })));
  }
  if (reminders.length) out.reminders = reminders;
  return out;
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

    /* This run's stretch: from where the last email stopped to half a minute ago (a change saved
       right now may not be readable yet). */
    const s: string | null = settings?.sent_through ?? null;
    const e = new Date(Date.now() - COMMIT_MS).toISOString();
    /* Moves sent_through on to `to`, only if it is still `from` — the claim two runs can't both win. */
    const advance = async (from: string | null, to: string) => {
      let q = supabase.from('care_email_settings').update({ sent_through: to }).eq('id', 1);
      q = from === null ? q.is('sent_through', null) : q.eq('sent_through', from);
      const { data } = await q.select('id');
      return !!data?.length;
    };

    if (!dryRun && !settings?.enabled) {
      /* Switched off: keep starting from now, so switching on doesn't send a backlog. */
      await advance(s, e);
      return json({ skipped: 'switched off' });
    }
    /* Care Team and nothing else, ever — never the Prayer List (user, 2026-10-26: "It absolutely
       CANNOT. It goes to a separate care team"). The database refuses any other group too; this is
       the second lock, and the addresses below are read for Care Team alone. */
    if (settings?.group_name !== CARE_TEAM) return json({ skipped: `care emails go only to ${CARE_TEAM}` });
    const group = CARE_TEAM;
    const recipients = await careTeamAddresses(supabase);

    /* The 8 AM email and the reminders first: they don't wait on the Care List going quiet. */
    const notices = await sendNotices(supabase, recipients, dryRun);
    const reply = (body: Record<string, unknown>, status = 200) => json({ ...body, notices }, status);

    if (!dryRun && !s) {
      /* Never started: start from now. */
      await advance(s, e);
      return reply({ skipped: 'starting from now' });
    }
    const start = s || new Date(Date.now() - 864e5).toISOString();   // a dry run before the first send: the last day
    if (new Date(e) <= new Date(start)) return reply({ skipped: 'nothing yet' });

    /* ── What changed in that stretch, found as the staff's care texts find it (cares-recap) ── */

    // 1. Added to care.
    const { data: addedRows, error: addErr } = await supabase.from('care_members')
      .select('id, full_name, category, priority, care_notes, hospital_name, room_number, floor, admission_date, surgery_date, surgery_type, surgeon_name, created_at')
      .gte('created_at', start).lt('created_at', e).order('created_at', { ascending: true });
    if (addErr) throw new Error(`care_members: ${addErr.message}`);
    const added = addedRows || [];
    const addedIds = new Set(added.map(a => a.id));

    // 2. Visits and calls logged.
    const { data: logs, error: logErr } = await supabase.from('contact_logs')
      .select('notes, created_at, member_id, type, logged_by_name, care_members(full_name, category, hospital_name, room_number, floor)')
      .gte('created_at', start).lt('created_at', e).order('created_at', { ascending: true });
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
      .neq('status', 'Inactive').gte('updated_at', start).lt('updated_at', e);
    if (chErr) throw new Error(`care_members: ${chErr.message}`);
    const editedRows = (changedRows || []).filter(m => !addedIds.has(m.id) && !loggedIds.has(m.id));
    const detailFor = new Map<string, string[]>();
    if (editedRows.length) {
      const { data: changes } = await supabase.from('change_log')
        .select('member_name, details, created_at').eq('action', 'Updated')
        .gte('created_at', start).lt('created_at', e).order('created_at', { ascending: true });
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

    const at = wallClock();
    const mail = careEmail({ added, updates, edited, at, group });
    if (!mail) {
      if (!dryRun) await advance(start, e);
      return reply({ skipped: 'nothing new' });
    }

    /* Wait for the Care List to go quiet: while changes are still coming — the last under SETTLE_MS
       ago — the email waits, so a run of them goes as one (three visits logged a minute apart went
       as three emails before this); but never more than MAX_WAIT_MS after the first. */
    if (!dryRun) {
      const times = [
        ...added.map(a => a.created_at),
        ...(logs || []).filter(l => String(l.notes || '').trim()).map(l => l.created_at),
        ...editedRows.map(m => m.updated_at),
      ].map(x => new Date(x).getTime()).filter(Number.isFinite);
      const now = Date.now();
      if (times.length && now - Math.max(...times) < SETTLE_MS && now - Math.min(...times) < MAX_WAIT_MS) {
        return reply({ skipped: 'waiting for the Care List to go quiet' });
      }
    }

    if (dryRun) {
      return reply({ dryRun: true, window: { start, end: e }, group, recipients: recipients.length,
        subject: mail.subject, text: mail.text, people: mail.people });
    }
    if (!recipients.length) {
      await advance(start, e);
      return reply({ skipped: `nobody on ${group} has an email address` });
    }
    if (!RESEND_KEY) throw new Error('RESEND_API_KEY is not set.');

    /* Claim the stretch first: a run that finds it moved on stops. */
    if (!(await advance(start, e))) return reply({ skipped: 'another run sent it' });

    const delivered: string[] = [];
    const errors: string[] = [];
    for (let i = 0; i < recipients.length; i += PER_BATCH) {
      if (i) await new Promise(r => setTimeout(r, GAP_MS));
      const part = recipients.slice(i, i + PER_BATCH);
      const r = await sendBatch(part, mail, `care-emails-${e}-${i / PER_BATCH}`);
      if (r.ok) delivered.push(...part); else errors.push(r.error);
    }

    if (!delivered.length) {
      /* Nobody got it: hand the stretch back so the next run tries again. */
      await advance(e, start);
      return reply({ error: `Nothing was sent: ${errors.join('; ')}` }, 502);
    }

    /* What went out, by the minute it covered up to (local), and the same log the emails sent by
       hand write to. */
    const through = wallClock('America/New_York', new Date(e));
    await supabase.from('care_email_sends').insert({
      sent_on: isoDay(through), slot: through.getHours() * 60 + through.getMinutes(), group_name: group,
      recipients: delivered.length, people: mail.people, note: errors.join('; ') || null,
    });
    await supabase.from('recap_sends').insert({
      subject: mail.subject, recipients: delivered, recipient_count: delivered.length, sender_name: 'Pillar (automatic)', created_by: null,
    });

    return reply({ sent: delivered.length, failed: recipients.length - delivered.length, people: mail.people, group, through: e });
  } catch (err) {
    return json({ error: String((err as Error)?.message || err) }, 500);
  }
});
