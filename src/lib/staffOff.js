import { supabase } from './supabase';
import { iso, parseISO, addDays, startOfWeek } from './calendar';

/*
 * Staff off, on the calendar.
 *
 * An entry is a row in time_off_requests, the table Admin → Time Off keeps —
 * written from the calendar already approved, so it shows there too and is
 * never waiting on anyone. The calendar reads only approved rows: a pending
 * request is a question, not a day off, and a denied one is nobody's.
 *
 * Whole days run start_date..end_date; part of a day is one date with a start
 * and end time (staff-off-times.sql adds those two columns).
 */

export async function fetchStaffOff() {
  const { data, error } = await supabase.from('time_off_requests')
    .select('*').eq('status', 'Approved').order('start_date');
  if (error) { console.warn('time off unavailable:', error.message); return []; }
  return data || [];
}

export async function saveStaffOff(row) {
  const payload = { ...row };
  ['start_time', 'end_time', 'reason'].forEach(k => { if (payload[k] === '') payload[k] = null; });
  if (payload.id) {
    const { id, ...rest } = payload;
    return supabase.from('time_off_requests').update(rest).eq('id', id).select().single();
  }
  delete payload.id;
  return supabase.from('time_off_requests').insert({ status: 'Approved', ...payload }).select().single();
}

export async function deleteStaffOff(id) {
  return supabase.from('time_off_requests').delete().eq('id', id);
}

/* The database says which column it is missing; the office needs to know which file to run. */
export function staffOffSaveError(error) {
  if (!error) return '';
  if (/column .*(start_time|end_time).* does not exist|could not find the '(start_time|end_time)' column/i.test(error.message || '')) {
    return 'Part of a day needs supabase/staff-off-times.sql run in Supabase first.';
  }
  return error.message || 'Could not save.';
}

/* ── Reading an entry ── */

export const isPartOfDay = r => !!(r?.start_time && r?.end_time);

export function offCoversDay(r, day) {
  const d = iso(day);
  return !!r?.start_date && r.start_date <= d && d <= (r.end_date || r.start_date);
}

/* Everyone off on a day, in the order they were entered. */
export const offOnDay = (offs, day) => (offs || []).filter(r => offCoversDay(r, day));

/* "1 PM", "9:30 AM": the minutes only when they are not :00. */
export function shortTime(t) {
  if (!t) return '';
  const [h, m] = String(t).split(':').map(Number);
  const hh = h % 12 || 12;
  return `${hh}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h >= 12 ? 'PM' : 'AM'}`;
}

/* "1–5 PM" when both ends share a suffix, otherwise "9:30 AM–1 PM". */
export function offTimes(r) {
  if (!isPartOfDay(r)) return '';
  const a = shortTime(r.start_time), b = shortTime(r.end_time);
  const [, aSuffix] = a.split(' '), [, bSuffix] = b.split(' ');
  return aSuffix === bSuffix ? `${a.replace(` ${aSuffix}`, '')}–${b}` : `${a}–${b}`;
}

const firstName = n => String(n || '').trim().split(/\s+/)[0] || '';

/*
 * "Brody off", or "Brody off 1–5 PM" for part of a day. The first name, unless
 * someone else on staff shares it, in which case the whole name — two Sarahs
 * both "off" says nothing.
 */
export function offLabel(r, staff = []) {
  const name = String(r?.staff_name || '').trim();
  const first = firstName(name);
  const shared = staff.some(s => s.name && String(s.name).trim() !== name && firstName(s.name).toLowerCase() === first.toLowerCase());
  const who = shared || !first ? name || 'Someone' : first;
  const times = offTimes(r);
  return `${who} off${times ? ` ${times}` : ''}`;
}

/* ── The two-week view ── */

/* The fourteen days the week view shows: the week holding `cursor`, then the next. */
export function twoWeeks(cursor) {
  const start = startOfWeek(cursor);
  return [0, 1].map(w => Array.from({ length: 7 }, (_, i) => addDays(start, w * 7 + i)));
}

/* "Oct 4 – 17, 2026", "Sep 27 – Oct 10, 2026", "Dec 27, 2026 – Jan 9, 2027". */
export function twoWeekLabel(cursor) {
  const [[first], second] = twoWeeks(cursor);
  const last = second[6];
  const md = d => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  if (first.getFullYear() !== last.getFullYear()) {
    return `${md(first)}, ${first.getFullYear()} – ${md(last)}, ${last.getFullYear()}`;
  }
  const same = first.getMonth() === last.getMonth();
  return `${md(first)} – ${same ? last.getDate() : md(last)}, ${last.getFullYear()}`;
}

export { parseISO };
