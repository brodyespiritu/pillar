/*
 * Care emails, twice a day (user, 2026-10-25: "Anytime there is a care update,
 * can we send a group email?" … "care emails are different from prayer list
 * email").
 *
 * At 8:00 AM and 4:00 PM Columbus time — the staff texts' times — the care
 * updates since the last email go to the Care Team email group and no other
 * (never the Prayer List), in full: people added to
 * care, visits and calls logged, and records changed (_shared/careEmail.ts).
 * Found the same way the staff texts find them (cares-recap), so the two never
 * disagree about what happened. Nothing changed, nothing sent. Someone taken
 * off the Care List isn't news here (user: added, visits and calls, details
 * changed — not leaving).
 *
 * ONE EMAIL TO THE WHOLE GROUP (user: "One email to the whole group"): everyone
 * on it can see the others, and Reply All reaches all of them. Resend takes 50
 * addresses on one email, so a bigger group gets it in fifties.
 *
 * Off until someone switches it on: care_email_settings, from Care emails on
 * the Care List. pg_cron calls this on the hour and
 * the half hour (care-emails-schedule.sql) and it decides whether it is a send
 * time. A slot stays open two hours, so a send that couldn't go is tried again;
 * the claim in care_email_sends means each slot goes out once.
 *
 * Deploy with --no-verify-jwt:
 *   supabase functions deploy care-emails --no-verify-jwt
 * The schedule authenticates with CARES_CRON_SECRET, which is not a JWT; the
 * check below is the real gate. Email goes through Resend with RESEND_API_KEY
 * (already set for the app's sign-in codes), from CARE_EMAILS_FROM if set,
 * otherwise cares@bethesdaupdates.app (user, 2026-10-25: "I want the
 * cares@bethesdaupdates.app to be the email"), verified in that Resend account.
 *
 * Try it without sending (service role only, as it shows care details):
 *   curl -X POST '.../functions/v1/care-emails' -H 'Authorization: Bearer <SERVICE_ROLE>' \
 *        -H 'Content-Type: application/json' -d '{"dryRun":true,"slot":480}'
 * `slot` (480 or 960) and `day` ("2026-10-25") pick a send to preview whatever the time.
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { systemCaller } from '../_shared/callers.ts';
import { wallClock, isoDay, currentSlot, windowFor } from '../_shared/churchClock.ts';
import { wherePlace } from '../_shared/careDigest.ts';
import { CARE_EMAIL_SLOTS, CARE_TEAM, careEmail } from '../_shared/careEmail.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const CRON_SECRET  = Deno.env.get('CARES_CRON_SECRET') || '';
const RESEND_KEY   = Deno.env.get('RESEND_API_KEY') || '';
const FROM         = Deno.env.get('CARE_EMAILS_FROM') || 'Bethesda Cares <cares@bethesdaupdates.app>';

const SLOT_RETRY_MIN = 120;   // as the Cares texts: a slot stays open two hours
const PER_EMAIL = 50;         // Resend's most addresses on one email
const GAP_MS = 600;           // and two calls a second

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const validEmail = (e: string) => /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(e);
const isActive = (m: { status?: string | null }) => (m.status || 'Active') === 'Active';

/* One email to these addresses together. Retried once when Resend is busy. */
async function sendOne(to: string[], mail: { subject: string; text: string; html: string }, key: string) {
  const attempt = () => fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${RESEND_KEY}`, 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify({
      from: FROM, to, subject: mail.subject, text: mail.text, html: mail.html,
      headers: { 'Auto-Submitted': 'auto-generated', 'X-Auto-Response-Suppress': 'All' },
    }),
    signal: AbortSignal.timeout(15000),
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

    let today = wallClock();
    if (dryRun && /^\d{4}-\d{2}-\d{2}$/.test(String(b?.day || ''))) {
      const [y, m, d] = String(b.day).split('-').map(Number);
      today = new Date(y, m - 1, d, today.getHours(), today.getMinutes());
    }
    const slot = dryRun && CARE_EMAIL_SLOTS.includes(Number(b?.slot))
      ? Number(b.slot) : currentSlot(today, CARE_EMAIL_SLOTS, SLOT_RETRY_MIN);
    if (slot === null) return json({ skipped: 'not a send time' });
    const sentOn = isoDay(today);

    const { data: settings, error: sErr } = await supabase.from('care_email_settings')
      .select('enabled, group_name').eq('id', 1).maybeSingle();
    if (sErr) throw new Error(`settings: ${sErr.message}`);
    if (!settings?.enabled && !dryRun) return json({ skipped: 'switched off' });
    /* Care Team and nothing else, ever — never the Prayer List (user, 2026-10-26: "It absolutely
       CANNOT. It goes to a separate care team"). The database refuses any other group too; this is
       the second lock, and the addresses below are read for Care Team alone. */
    if (settings?.group_name !== CARE_TEAM) return json({ skipped: `care emails go only to ${CARE_TEAM}` });
    const group = CARE_TEAM;

    if (!dryRun) {
      const { data: done } = await supabase.from('care_email_sends')
        .select('sent_on').eq('sent_on', sentOn).eq('slot', slot).maybeSingle();
      if (done) return json({ skipped: 'already sent' });
    }

    /* ── What changed since the last email: the staff texts' three questions (cares-recap) ── */
    const { start, end } = windowFor(today, slot, CARE_EMAIL_SLOTS);
    const s = start.toISOString(), e = end.toISOString();

    // 1. Added to care.
    const { data: addedRows, error: addErr } = await supabase.from('care_members')
      .select('id, full_name, status, category, priority, care_notes, hospital_name, room_number, floor, admission_date, surgery_date, surgery_type, surgeon_name, created_at')
      .gte('created_at', s).lt('created_at', e).order('created_at', { ascending: true });
    if (addErr) throw new Error(`care_members: ${addErr.message}`);
    const added = (addedRows || []).filter(isActive);
    const addedIds = new Set((addedRows || []).map(a => a.id));

    // 2. Visits and calls logged.
    const { data: logs, error: logErr } = await supabase.from('contact_logs')
      .select('notes, created_at, member_id, type, logged_by_name, care_members(full_name, category, hospital_name, room_number, floor)')
      .gte('created_at', s).lt('created_at', e).order('created_at', { ascending: true });
    if (logErr) throw new Error(`contact_logs: ${logErr.message}`);
    const updates = (logs || [])
      .filter(l => String(l.notes || '').trim())
      .map(l => {
        const cm = (l as any).care_members || {};
        return { id: l.member_id, name: cm.full_name || 'Unknown', category: cm.category, where: wherePlace(cm),
          type: l.type, by: l.logged_by_name, notes: l.notes };
      });
    const loggedIds = new Set(updates.map(u => u.id));

    // 3. Records changed — and not already named as added or logged, so nobody is listed twice.
    const { data: changedRows, error: chErr } = await supabase.from('care_members')
      .select('id, full_name, status, category, hospital_name, room_number, floor, care_notes, updated_at')
      .gte('updated_at', s).lt('updated_at', e);
    if (chErr) throw new Error(`care_members: ${chErr.message}`);
    const editedRows = (changedRows || []).filter(m => isActive(m) && !addedIds.has(m.id) && !loggedIds.has(m.id));
    /* What each edit was: change_log's field-level diff, matched by name as the texts do. A missing
       row falls back to where the record stands now (careDigest.renderEdit). */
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

    const mail = careEmail({ added, updates, edited, day: today, slot, group });
    if (!mail) return json({ skipped: 'nothing new', window: { start: s, end: e } });

    /* ── Who gets it ── */
    const { data: list, error: gErr } = await supabase.from('email_config').select('email').eq('group_name', group);
    if (gErr) throw new Error(`email_config: ${gErr.message}`);
    const seen = new Set<string>();
    const recipients = (list || []).map(r => String(r.email || '').trim())
      .filter(a => validEmail(a) && !seen.has(a.toLowerCase()) && seen.add(a.toLowerCase()));
    if (!recipients.length) return json({ skipped: `nobody on ${group} has an email address` });

    if (dryRun) {
      return json({ dryRun: true, slot, day: sentOn, window: { start: s, end: e }, group, recipients: recipients.length,
        subject: mail.subject, text: mail.text, people: mail.people });
    }
    if (!RESEND_KEY) throw new Error('RESEND_API_KEY is not set.');

    /* Claim the slot first: a second firing that gets here finds it taken and stops. */
    const { error: claimErr } = await supabase.from('care_email_sends')
      .insert({ sent_on: sentOn, slot, group_name: group, people: mail.people });
    if (claimErr) return json({ skipped: /duplicate|unique/i.test(claimErr.message) ? 'already sent' : `claim: ${claimErr.message}` });

    const delivered: string[] = [];
    const errors: string[] = [];
    for (let i = 0; i < recipients.length; i += PER_EMAIL) {
      if (i) await new Promise(r => setTimeout(r, GAP_MS));
      const part = recipients.slice(i, i + PER_EMAIL);
      const r = await sendOne(part, mail, `care-emails-${sentOn}-${slot}-${i / PER_EMAIL}`);
      if (r.ok) delivered.push(...part); else errors.push(r.error);
    }

    if (!delivered.length) {
      /* Nobody got it: hand the slot back so the next firing tries again. */
      await supabase.from('care_email_sends').delete().eq('sent_on', sentOn).eq('slot', slot);
      return json({ error: `Nothing was sent: ${errors.join('; ')}` }, 502);
    }

    await supabase.from('care_email_sends').update({ recipients: delivered.length, note: errors.join('; ') || null })
      .eq('sent_on', sentOn).eq('slot', slot);
    /* The same log the emails sent by hand write to. */
    await supabase.from('recap_sends').insert({
      subject: mail.subject, recipients: delivered, recipient_count: delivered.length, sender_name: 'Pillar (automatic)', created_by: null,
    });

    return json({ sent: delivered.length, failed: recipients.length - delivered.length, people: mail.people, group, slot, day: sentOn });
  } catch (err) {
    return json({ error: String((err as Error)?.message || err) }, 500);
  }
});
