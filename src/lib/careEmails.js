import { supabase } from './supabase';

/*
 * Care emails (user, 2026-10-25: "Anytime there is a care update, can we send a group email?" …
 * "care emails are different from prayer list email"): as care updates happen (user, 2026-10-26:
 * "make sure the care emails are sent out as updates actively happen"), what changed since
 * the last one — people added to care, visits and calls, records changed — in full, as one email
 * to the whole Care Team email group, from cares@bethesdaupdates.org. Sent by
 * supabase/functions/care-emails; one setting for the whole church, in care_email_settings.
 * Switched from Care emails on the Care List by the same staff who may email care updates
 * (canSendCareUpdates). `missing` until supabase/care-emails.sql has run.
 */

/* From bethesdaupdates.org, which Gmail already trusts (user, 2026-10-26: "switch care emails to .org"). */
export const CARE_EMAILS_FROM = 'cares@bethesdaupdates.org';

/* The only email group they go to — never the Prayer List or any other (user, 2026-10-26: "It
   absolutely CANNOT. It goes to a separate care team"). The database and the function hold to it too. */
export const CARE_TEAM = 'Care Team';

/* `rightAway`: the addresses on Care Team who also get each update as it happens (care-emails.sql). Every
   column is read, so this still works before that column is added. */
export async function fetchCareEmails() {
  const { data, error } = await supabase.from('care_email_settings').select('*').eq('id', 1).maybeSingle();
  if (error) return { on: false, group: '', rightAway: [], missing: /relation|does not exist|schema cache/i.test(error.message || ''), error };
  return { on: !!data?.enabled, group: data?.group_name || '', rightAway: data?.right_away || [], missing: !data };
}

export async function saveCareEmails({ on }, userId) {
  const { data, error } = await supabase.from('care_email_settings')
    .update({ enabled: on, group_name: CARE_TEAM, updated_by: userId || null, updated_at: new Date().toISOString() })
    .eq('id', 1).select('enabled');
  if (error) return { error };
  /* A change the database refused comes back as no rows rather than an error. */
  if (!data?.length) return { error: new Error('only staff who can email care updates can change this') };
  return { error: null };
}
