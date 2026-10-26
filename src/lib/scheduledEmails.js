import { supabase } from './supabase';

/*
 * Scheduled emails — the prayer list, sent later (user, 2026-10-26: "User
 * should be able to schedule a date and time for the email to go out").
 *
 * A row in scheduled_emails holds the email as it was shown when scheduled;
 * supabase/functions/send-scheduled-emails sends it when it is due, one email
 * to each person on its group. Scheduling and cancelling are for whoever may
 * email the prayer list. `missing` until supabase/scheduled-emails.sql has run.
 */

const missingTable = error => /relation|does not exist|schema cache/i.test(error?.message || '');

/* The prayer lists still waiting to go, soonest first. */
export async function fetchScheduledPrayer() {
  const { data, error } = await supabase.from('scheduled_emails')
    .select('id, send_at, group_name, status, created_by, sender_name')
    .eq('kind', 'prayer_list').eq('status', 'scheduled')
    .order('send_at', { ascending: true });
  if (error) return { rows: [], missing: missingTable(error), error };
  return { rows: data || [], missing: false };
}

export async function schedulePrayerEmail({ sendAt, group, subject, text, html, replyTo, senderName, createdBy }) {
  return supabase.from('scheduled_emails').insert({
    kind: 'prayer_list', status: 'scheduled', send_at: new Date(sendAt).toISOString(), group_name: group,
    subject, text_body: text, html_body: html, reply_to: replyTo || null,
    sender_name: senderName || null, created_by: createdBy || null,
  }).select('id').single();
}

/* Only one still waiting can be cancelled; one already on its way can't. */
export async function cancelScheduledEmail(id) {
  const { data, error } = await supabase.from('scheduled_emails')
    .update({ status: 'cancelled' }).eq('id', id).eq('status', 'scheduled').select('id');
  if (error) return { error };
  if (!data?.length) return { error: new Error('It has already gone, or someone else cancelled it.') };
  return { error: null };
}

/* "Tue, Oct 27, 8:00 AM" */
export const whenLabel = at => new Date(at).toLocaleString('en-US', {
  weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
});
