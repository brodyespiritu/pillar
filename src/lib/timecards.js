import { supabase } from './supabase';

/*
 * Timecards: part-time staff clock in and out in Pillar (supabase/timecards.sql).
 *
 * Clocking goes through two database functions that stamp the database's own
 * clock for the person signed in, so a phone set to the wrong time can't
 * change a shift. Reading is plain: everyone sees their own shifts, an admin
 * sees everybody's and can correct one.
 */

const missing = e => /time_entries|timecard_clock|part_time/.test(e?.message || '') && /does not exist|could not find|schema cache/i.test(e?.message || '');

/* Shifts that began in [from, to). */
export async function fetchEntries(from, to) {
  const { data, error } = await supabase.from('time_entries').select('*')
    .gte('clock_in', from.toISOString()).lt('clock_in', to.toISOString())
    .order('clock_in', { ascending: true });
  if (error) return { rows: [], missing: missing(error), error: error.message };
  return { rows: data || [], missing: false };
}

/* Anyone on the clock now, whenever they started. */
export async function fetchOpen() {
  const { data, error } = await supabase.from('time_entries').select('*').is('clock_out', null);
  if (error) return [];
  return data || [];
}

export async function clockIn() {
  const { data, error } = await supabase.rpc('timecard_clock_in');
  return { entry: Array.isArray(data) ? data[0] : data, error };
}
export async function clockOut() {
  const { data, error } = await supabase.rpc('timecard_clock_out');
  return { entry: Array.isArray(data) ? data[0] : data, error };
}

/* An admin's correction, or a shift added by hand. */
export async function saveEntry(row, editorId) {
  const payload = { ...row, edited_by: editorId || null, updated_at: new Date().toISOString() };
  if (payload.id) {
    const { id, ...rest } = payload;
    return supabase.from('time_entries').update(rest).eq('id', id).select().single();
  }
  delete payload.id;
  return supabase.from('time_entries').insert(payload).select().single();
}
export async function deleteEntry(id) {
  return supabase.from('time_entries').delete().eq('id', id);
}

export async function setPartTime(staffId, on) {
  return supabase.from('staff').update({ part_time: !!on }).eq('id', staffId);
}

/* Minutes in a shift; an open one counts up to `now`. */
export function minutesOf(e, now = new Date()) {
  const a = new Date(e.clock_in), b = e.clock_out ? new Date(e.clock_out) : now;
  return Math.max(0, Math.round((b - a) / 60000));
}

/* "7h 30m", "45m", "8h"; "—" for nothing. */
export function fmtMinutes(m) {
  if (!m) return '—';
  const h = Math.floor(m / 60), mm = m % 60;
  if (!h) return `${mm}m`;
  return mm ? `${h}h ${mm}m` : `${h}h`;
}

/* "2:05" — hours and minutes on the clock, for the running figure. */
export function fmtClock(m) {
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
}
