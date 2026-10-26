import { supabase } from './supabase';

/*
 * Care emails (user, 2026-10-25: "Anytime there is a care update, can we send a group email?" …
 * "care emails are different from prayer list email"): at 8 AM and 4 PM, the care updates since
 * the last one — people added to care, visits and calls, records changed — in full, as one email
 * to the whole of an email group, from cares@bethesdaupdates.app. Sent by
 * supabase/functions/care-emails; one setting for the whole church, in care_email_settings.
 * Switched from Care emails on the Care List by the same staff who may email care updates
 * (canSendCareUpdates). `missing` until supabase/care-emails.sql has run.
 */

export const CARE_EMAILS_FROM = 'cares@bethesdaupdates.app';

export async function fetchCareEmails() {
  const { data, error } = await supabase.from('care_email_settings').select('enabled, group_name').eq('id', 1).maybeSingle();
  if (error) return { on: false, group: '', missing: /relation|does not exist|schema cache/i.test(error.message || ''), error };
  return { on: !!data?.enabled, group: data?.group_name || '', missing: !data };
}

export async function saveCareEmails({ on, group }, userId) {
  const { data, error } = await supabase.from('care_email_settings')
    .update({ enabled: on, group_name: group || null, updated_by: userId || null, updated_at: new Date().toISOString() })
    .eq('id', 1).select('enabled');
  if (error) return { error };
  /* A change the database refused comes back as no rows rather than an error. */
  if (!data?.length) return { error: new Error('only staff who can email care updates can change this') };
  return { error: null };
}
