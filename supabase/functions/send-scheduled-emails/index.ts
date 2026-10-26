/*
 * Scheduled emails — the prayer list, sent at the date and time it was
 * scheduled for (user, 2026-10-26: "Allow option for user to schedule the
 * email ... User should be able to schedule a date and time for the email to go
 * out").
 *
 * pg_cron calls this every minute (scheduled-emails.sql). It picks up
 * scheduled_emails rows that are due, claims each one (status 'sending') so two
 * runs can't both send it, and sends the email exactly as it was shown when it
 * was scheduled — one email to each person on its group, so nobody sees the
 * rest of the list, as the prayer list sent by hand does. The group is read now,
 * not when it was scheduled. Then the row is marked sent (with how many got it)
 * or failed (with why), and the send is logged where emails sent by hand are.
 *
 * From noreply@bethesdaupdates.org, the church's address the prayer list
 * already goes from, through the Resend account where that domain is verified
 * (CARE_EMAILS_RESEND_KEY — the care emails' key, limited to that domain).
 * Replies go to whoever scheduled it.
 *
 * Deploy with --no-verify-jwt:
 *   supabase functions deploy send-scheduled-emails --no-verify-jwt
 * The schedule authenticates with CARES_CRON_SECRET, which is not a JWT; the
 * check below is the real gate.
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { systemCaller } from '../_shared/callers.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const CRON_SECRET  = Deno.env.get('CARES_CRON_SECRET') || '';
const RESEND_KEY   = Deno.env.get('CARE_EMAILS_RESEND_KEY') || '';
const FROM         = Deno.env.get('CHURCH_EMAIL_FROM') || 'Bethesda Baptist Church <noreply@bethesdaupdates.org>';

const PER_BATCH = 100;        // Resend's most emails in one batch call
const GAP_MS = 600;           // and two calls a second
const DUE_AT_ONCE = 5;        // emails picked up in one run; the rest wait a minute

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const validEmail = (e: string) => /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(e);

/* Up to a hundred emails, one person each, in one call. Retried once when Resend is busy. */
async function sendBatch(emails: unknown[], key: string) {
  const attempt = () => fetch('https://api.resend.com/emails/batch', {
    method: 'POST',
    headers: { Authorization: `Bearer ${RESEND_KEY}`, 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify(emails),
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

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const caller = systemCaller(req, { serviceRole: SERVICE_ROLE, cronSecret: CRON_SECRET });
  if (!caller) return json({ error: 'Not authorised.' }, 401);

  try {
    const supabase = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } });
    const { data: due, error: dueErr } = await supabase.from('scheduled_emails')
      .select('id').eq('status', 'scheduled').lte('send_at', new Date().toISOString())
      .order('send_at', { ascending: true }).limit(DUE_AT_ONCE);
    if (dueErr) throw new Error(`scheduled_emails: ${dueErr.message}`);
    if (!due?.length) return json({ dispatched: 0 });
    if (!RESEND_KEY) throw new Error('CARE_EMAILS_RESEND_KEY is not set.');

    const results = [];
    for (const { id } of due) {
      /* Claim it: a run that finds it already claimed leaves it alone. */
      const { data: claimed } = await supabase.from('scheduled_emails')
        .update({ status: 'sending' }).eq('id', id).eq('status', 'scheduled').select('*');
      const row = claimed?.[0];
      if (!row) continue;

      const { data: list, error: gErr } = await supabase.from('email_config').select('email').eq('group_name', row.group_name);
      if (gErr) throw new Error(`email_config: ${gErr.message}`);
      const seen = new Set<string>();
      const recipients = (list || []).map(r => String(r.email || '').trim())
        .filter(a => validEmail(a) && !seen.has(a.toLowerCase()) && seen.add(a.toLowerCase()));
      if (!recipients.length) {
        await supabase.from('scheduled_emails').update({ status: 'failed', sent_count: 0, failed_count: 0,
          note: `Nobody on ${row.group_name} has an email address.`, sent_at: new Date().toISOString() }).eq('id', id);
        results.push({ id, sent: 0 });
        continue;
      }

      const replyTo = validEmail(String(row.reply_to || '')) ? row.reply_to : undefined;
      const delivered: string[] = [];
      const errors: string[] = [];
      for (let i = 0; i < recipients.length; i += PER_BATCH) {
        if (i) await new Promise(r => setTimeout(r, GAP_MS));
        const part = recipients.slice(i, i + PER_BATCH);
        const r = await sendBatch(part.map(to => ({
          from: FROM, to: [to], subject: row.subject, text: row.text_body, html: row.html_body,
          ...(replyTo ? { reply_to: replyTo } : {}),
        })), `scheduled-email-${id}-${i / PER_BATCH}`);
        if (r.ok) delivered.push(...part); else errors.push(r.error);
      }

      await supabase.from('scheduled_emails').update({
        status: delivered.length ? 'sent' : 'failed',
        sent_count: delivered.length, failed_count: recipients.length - delivered.length,
        note: errors.length ? [...new Set(errors)].join('; ') : null, sent_at: new Date().toISOString(),
      }).eq('id', id);
      if (delivered.length) {
        /* The same log the emails sent by hand write to. */
        await supabase.from('recap_sends').insert({
          subject: row.subject, recipients: delivered, recipient_count: delivered.length,
          sender_name: row.sender_name || null, created_by: row.created_by || null,
        });
      }
      results.push({ id, sent: delivered.length, failed: recipients.length - delivered.length });
    }
    return json({ dispatched: results.length, results });
  } catch (err) {
    return json({ error: String((err as Error)?.message || err) }, 500);
  }
});
