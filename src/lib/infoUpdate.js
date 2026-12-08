import { supabase } from './supabase';
import { fileToAvatarDataUrl } from './members';
import { PHOTO_MAX, labelOf, showValue } from '../../supabase/functions/_shared/infoUpdate.ts';

/*
 * The Information Update campaign (user, 2026-12-08): members check and correct what Pillar has on them
 * at bethesda.rsvp/update, and staff approve each set of changes on Pillar's home page.
 *
 *   the public page → the member-info-update function (their number, or their name when the church doesn't
 *                     have it, a question or two, then their record, then Submit)
 *   Pillar's home   → member_update_requests (read) and member_update_review (Approve / Decline)
 *
 * supabase/member-info-update.sql and supabase/functions/member-info-update hold the rest.
 */

/* ── The public page ── */

/** One call to the function. Its plain-words error comes back as the Error's message, with its code, the lines it
    found fault with, and how long to wait. */
export async function infoCall(body) {
  const { data, error } = await supabase.functions.invoke('member-info-update', { body });
  if (!error) return data;
  let d = null;
  try { d = await error.context?.json?.(); } catch { /* not JSON */ }
  const offline = error.name === 'FunctionsFetchError' || error instanceof TypeError;
  const e = new Error(d?.error || (offline
    ? "This page couldn't reach the church. Check your connection and try again."
    : 'Something went wrong. Please try again.'));
  e.code = d?.error_code || null;
  e.fields = d?.fields || null;
  e.retryAfter = d?.retry_after || null;
  throw e;
}

/** A picture from the phone → a square JPEG data URL small enough to send (Pillar's own 400px avatar). */
export async function photoFromFile(file) {
  for (const q of [0.82, 0.7, 0.55]) {
    const url = await fileToAvatarDataUrl(file, 400, q);
    if (url.length <= PHOTO_MAX) return url;
  }
  throw new Error('That photo is too large. Please choose another.');
}

/* ── Pillar's home page ── */

const COLUMNS = 'id,changes,photo,note,submitted_at,via,member:church_members(id,name,photo_url)';
/* before member-info-update.sql has added "via" (found by name), the same list without it */
const COLUMNS_BEFORE_VIA = COLUMNS.replace(',via', '');

/** What's waiting, oldest first. null when member-info-update.sql hasn't been run yet. */
export async function fetchInfoUpdates({ limit = 100 } = {}) {
  const read = (columns) => supabase
    .from('member_update_requests')
    .select(columns)
    .eq('status', 'pending')
    .order('submitted_at', { ascending: true })
    .limit(limit);
  let { data, error } = await read(COLUMNS);
  if (error && (error.code === '42703' || /\bvia\b/.test(error.message || ''))) ({ data, error } = await read(COLUMNS_BEFORE_VIA));
  if (error) {
    if (error.code === '42P01' || error.code === 'PGRST205' || /member_update_requests/.test(error.message || '')) return null;
    throw error;
  }
  return data || [];
}

/** Each changed line as it reads: [{ field, label, before, after }] ('' when a side is empty). */
export function changeLines(req) {
  return (Array.isArray(req?.changes) ? req.changes : []).map((c) => ({
    field: c.field, label: labelOf(c.field), before: showValue(c.field, c.before), after: showValue(c.field, c.after),
  }));
}

/** Approve puts every line and the photo on their record (and in the Change Log); Decline only marks it. */
export async function reviewInfoUpdate(id, approve) {
  const { data, error } = await supabase.rpc('member_update_review', { p_id: id, p_approve: !!approve });
  if (error) throw new Error(error.message || 'That didn’t save.');
  return data;
}
