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

/* ── PTO ── */

/*
 * What a stretch of time off costs in PTO days (user, 2026-10-21: "have number
 * of PTO days remaining … the system should immediately calculate that").
 * Whole days count every day from the first to the last, as Admin's own count
 * does; part of a day counts its hours against an 8-hour day, to the nearest
 * quarter day (9 AM–1 PM is half a day). Shared by the calendar's Staff off
 * and the profile's Request time off.
 */
const WORKDAY_HOURS = 8;
const minutesOfDay = t => { if (!t) return null; const [h, m] = String(t).split(':').map(Number); return h * 60 + (m || 0); };
export function ptoCost({ part, start_date, end_date, start_time, end_time }) {
  if (part) {
    const mins = (minutesOfDay(end_time) ?? 0) - (minutesOfDay(start_time) ?? 0);
    if (mins <= 0) return 0;
    return Math.min(1, Math.max(0.25, Math.round((mins / 60 / WORKDAY_HOURS) * 4) / 4));
  }
  if (!start_date) return 0;
  const a = new Date(`${start_date}T12:00:00`), b = new Date(`${end_date || start_date}T12:00:00`);
  return Math.max(1, Math.round((b - a) / 864e5) + 1);
}
export const fmtDays = n => String(Math.round(n * 4) / 4 || 0);   // quarter days; never "-0"
export const daysWord = n => `${fmtDays(n)} ${Math.round(n * 4) / 4 === 1 ? 'day' : 'days'}`;

/* ── Your own time off (the profile page) ── */

/*
 * A staff member's own requests, newest first. Matched by their id, or — for
 * an entry from before staff were linked — by their name.
 */
export async function fetchMyTimeOff(me) {
  if (!me?.id) return { rows: [], missing: false };
  const { data, error } = await supabase.from('time_off_requests').select('*').order('start_date', { ascending: false });
  if (error) return { rows: [], missing: /relation|does not exist/i.test(error.message || '') };
  const name = String(me.name || '').trim();
  return {
    rows: (data || []).filter(r => r.staff_id === me.id || (!r.staff_id && name && String(r.staff_name || '').trim() === name)),
    missing: false,
  };
}

/*
 * Asking for time off: a Pending request, for Admin → Time Off to approve.
 * It records what it would take from PTO, which approving it takes.
 */
export async function requestTimeOff(me, { part, start_date, end_date, start_time, end_time, reason }) {
  const end = part ? start_date : (end_date || start_date);
  return supabase.from('time_off_requests').insert({
    staff_id: me.id,
    staff_name: String(me.name || '').trim(),
    start_date,
    end_date: end,
    half_day: false,
    start_time: part ? start_time : null,
    end_time: part ? end_time : null,
    reason: String(reason || '').trim() || null,
    status: 'Pending',
    pto_days: ptoCost({ part, start_date, end_date: end, start_time, end_time }),
  }).select().single();
}

/* Taking back a request nobody has answered yet. */
export async function cancelTimeOff(id) {
  return supabase.from('time_off_requests').delete().eq('id', id).eq('status', 'Pending');
}

/* "Mon, Nov 3", "Mon, Nov 3 – Wed, Nov 5", "Fri, Nov 7 · 1–5 PM". */
export function offDates(r) {
  const day = d => parseISO(d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  if (!r?.start_date) return '';
  if (isPartOfDay(r)) return `${day(r.start_date)} · ${offTimes(r)}`;
  return r.end_date && r.end_date !== r.start_date ? `${day(r.start_date)} – ${day(r.end_date)}` : day(r.start_date);
}

export { parseISO };
