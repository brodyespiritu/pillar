import { supabase } from './supabase';
import { sendMessage } from './email';

/*
 * Emailing about everyone in care to one of the email groups — now the prayer
 * list (lib/prayerList, user, 2026-10-21). Only staff an admin has given
 * "Email the prayer list" see the button (the permission keeps its old key,
 * careUpdates). The list is always shown before anything goes.
 *
 * It goes from the church's own address (user, 2026-10-21: "use the church
 * address"): no account is passed, so /api/send-email uses the church-wide
 * one, noreply@bethesdaupdates.org through Resend, with replies going to the
 * staff member who sent it.
 */

/* An admin, or staff given "Email the prayer list" — the same rule as can_send_care_updates()
   in care-emails.sql. Admins were left out here, so an admin without the box ticked never saw
   the button the database would have let them use (user, 2026-10-26: "barbara doesnt see the
   email prayer list button"). */
export const canSendCareUpdates = profile => profile?.active !== false
  && (/admin/i.test(String(profile?.role || '')) || profile?.permissions?.careUpdates === true);

const SEND_GAP_MS = 500;      // Resend takes at most two a second
const RETRIES = 1;

const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();

/* One message per person, so nobody sees who else is on the list. */
export async function sendCareUpdates({ account = null, recipients, subject, text, html, replyTo, senderName, createdBy, onProgress }) {
  const seen = new Set();
  const list = recipients.map(r => clean(r)).filter(e => e && !seen.has(e.toLowerCase()) && seen.add(e.toLowerCase()));
  if (!list.length) throw new Error('This list has no email addresses.');

  const delivered = [];
  const failed = [];
  for (let i = 0; i < list.length; i++) {
    const to = list[i];
    let lastErr = '';
    for (let attempt = 0; attempt <= RETRIES; attempt++) {
      if (i || attempt) await new Promise(r => setTimeout(r, attempt ? 1200 : SEND_GAP_MS));
      try {
        const info = await sendMessage(account, { to, subject, body: text, htmlBody: html, replyTo });
        if ((info?.rejected || []).length) { lastErr = 'Rejected by the mail server'; continue; }
        delivered.push(to);
        lastErr = '';
        break;
      } catch (e) {
        lastErr = String(e?.message || e);
      }
    }
    if (lastErr) failed.push({ email: to, error: lastErr });
    onProgress?.({ done: i + 1, total: list.length, sent: delivered.length, failed: failed.length });
  }

  if (delivered.length) {
    const { error } = await supabase.from('recap_sends').insert({
      subject, recipients: delivered, recipient_count: delivered.length,
      sender_name: senderName || null, created_by: createdBy || null,
    });
    if (error) console.warn('Sent, but the send log failed:', error.message);
  }
  return { sent: delivered.length, failed };
}
