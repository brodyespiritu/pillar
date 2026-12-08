import { supabase } from './supabase';
import { esc, C, docShell, section, metric } from './docTheme';

/*
 * The prayer list by email (user, 2026-10-21): everyone in care, by name.
 * A person can be given a short note ("Make a button to add a note"), kept in
 * care_prayer_notes when Save is pressed, which the list then says beside
 * their name. Someone not on the Care List can be added by hand too, kept in
 * care_prayer_extras with their note.
 */
const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();

/* How long a note may run: 1,000 characters, some 170 words (user, 2026-10-28: "Allow for more
   words to be added for notes for people on prayer list"). The database holds the same line
   (care-prayer-notes.sql). */
export const PRAYER_NOTE_MAX = 1000;

/* Everyone currently in care, alphabetical. Never anyone marked confidential (MemberForm's last
   step, user 2026-12-08): they aren't listed or left off here, so they can't be put back on. */
export function prayerPeople(members = []) {
  return members
    .filter(m => (m.status || 'Active') === 'Active' && !m.confidential)
    .map(m => ({ id: m.id, name: clean(m.full_name) || 'Unnamed' }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

/* "Martha Greene", or "Martha Greene — having surgery Thursday". */
export const prayerLine = (p, note) => (clean(note) ? `${p.name} — ${clean(note)}` : p.name);

/* The saved notes, { memberId: note }. `missing` until care-prayer-notes.sql has run. */
export async function fetchPrayerNotes() {
  const { data, error } = await supabase.from('care_prayer_notes').select('member_id, note');
  if (error) return { notes: {}, missing: /relation|does not exist|schema cache/i.test(error.message || '') };
  return { notes: Object.fromEntries((data || []).map(r => [r.member_id, r.note])), missing: false };
}

/* Save what changed: a note written is kept, a note cleared is removed. */
export async function savePrayerNotes(changes, userId) {
  const keep = changes.filter(c => clean(c.note))
    .map(c => ({ member_id: c.id, note: clean(c.note).slice(0, PRAYER_NOTE_MAX), updated_by: userId || null, updated_at: new Date().toISOString() }));
  const drop = changes.filter(c => !clean(c.note)).map(c => c.id);
  if (keep.length) {
    const { error } = await supabase.from('care_prayer_notes').upsert(keep, { onConflict: 'member_id' });
    if (error) return { error };
  }
  if (drop.length) {
    const { error } = await supabase.from('care_prayer_notes').delete().in('member_id', drop);
    if (error) return { error };
  }
  return { error: null };
}

/* The people in care left off the prayer list — off the email only; they stay in
   care. A Set of member ids. `missing` until care-prayer-notes.sql has run again. */
export async function fetchPrayerHidden() {
  const { data, error } = await supabase.from('care_prayer_hidden').select('member_id');
  if (error) return { ids: new Set(), missing: /relation|does not exist|schema cache/i.test(error.message || '') };
  return { ids: new Set((data || []).map(r => r.member_id)), missing: false };
}

/* Who was taken off, and who was put back. */
export async function savePrayerHidden({ hide = [], show = [] }, userId) {
  if (hide.length) {
    const { error } = await supabase.from('care_prayer_hidden').upsert(
      hide.map(id => ({ member_id: id, hidden_by: userId || null, hidden_at: new Date().toISOString() })),
      { onConflict: 'member_id' });
    if (error) return { error };
  }
  if (show.length) {
    const { error } = await supabase.from('care_prayer_hidden').delete().in('member_id', show);
    if (error) return { error };
  }
  return { error: null };
}

/* Everyone added by hand, [{ id, name, note }], in the order they were added. */
export async function fetchPrayerExtras() {
  const { data, error } = await supabase.from('care_prayer_extras').select('id, name, note').order('created_at');
  if (error) return { extras: [], missing: /relation|does not exist|schema cache/i.test(error.message || '') };
  return { extras: (data || []).map(r => ({ id: r.id, name: r.name, note: r.note || '' })), missing: false };
}

/* What changed among the people added by hand, saved against as it stands. */
export function prayerExtrasDiff(saved = [], current = []) {
  const was = new Map(saved.map(x => [x.id, x]));
  const now = new Set(current.map(x => x.id));
  return {
    added: current.filter(x => !was.has(x.id)),
    changed: current.filter(x => was.has(x.id) && clean(x.note) !== clean(was.get(x.id).note)),
    removed: saved.filter(x => !now.has(x.id)).map(x => x.id),
  };
}

/* Save that: the new ones in (their ids are made here, so saving twice is safe),
   changed notes kept, the ones taken off removed. */
export async function savePrayerExtras({ added = [], changed = [], removed = [] }, userId) {
  const note = x => clean(x.note).slice(0, PRAYER_NOTE_MAX) || null;
  if (added.length) {
    const { error } = await supabase.from('care_prayer_extras').upsert(
      added.map(x => ({ id: x.id, name: clean(x.name).slice(0, 80), note: note(x), created_by: userId || null })),
      { onConflict: 'id' });
    if (error) return { error };
  }
  for (const x of changed) {
    const { error } = await supabase.from('care_prayer_extras')
      .update({ note: note(x), updated_at: new Date().toISOString() }).eq('id', x.id);
    if (error) return { error };
  }
  if (removed.length) {
    const { error } = await supabase.from('care_prayer_extras').delete().in('id', removed);
    if (error) return { error };
  }
  return { error: null };
}

/* The email list last used, remembered on this computer. */
const LAST_GROUP = 'pillar.prayerList.group';
export const rememberGroup = g => { try { localStorage.setItem(LAST_GROUP, g); } catch { /* private mode */ } };
export const lastGroup = () => { try { return localStorage.getItem(LAST_GROUP) || ''; } catch { return ''; } };

export function prayerSubject(now = new Date()) {
  return `Prayer list — ${now.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}`;
}

export function prayerText(lines, { sender } = {}) {
  const today = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  return [
    `Prayer list — ${today}`,
    'Please keep these in your prayers:',
    lines.map(l => `• ${clean(l)}`).join('\n'),
    `Please keep this list within our church family.${sender ? `\n\nSent by ${sender} from Pillar.` : ''}`,
  ].join('\n\n');
}

/*
 * The list as a page: for the email, and in two columns when it's printed (user, 2026-10-28: "Make
 * the prayer list printout two columns"), the names down the left and then down the right, so A to
 * Z still reads top to bottom. One row of the page holds one from each column, so a page break
 * falls between people, never through one. The email stays one column — it is read on phones.
 */
export function prayerHtml(lines, { sender, columns = 1 } = {}) {
  const today = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  const td = (l, w = '') => `<td style="${w}padding:8px 2px;border-bottom:1px solid ${C.line};font-size:10.5pt;color:${C.ink};vertical-align:top;">${esc(clean(l))}</td>`;
  const half = Math.ceil(lines.length / 2);
  const rows = columns === 2
    ? lines.slice(0, half).map((l, i) => `<tr>${td(l, 'width:48%;')}<td style="width:4%;"></td>`
      + `${i + half < lines.length ? td(lines[i + half], 'width:48%;') : '<td style="width:48%;"></td>'}</tr>`).join('')
    : lines.map(l => `<tr>${td(l)}</tr>`).join('');
  const body = section('Please pray for', `<table role="presentation" cellpadding="0" cellspacing="0" width="100%">${rows}</table>`)
    + `<tr><td style="padding-top:16px;font-size:8.5pt;color:${C.mute};">Please keep this list within our church family.${sender ? ` Sent by ${esc(sender)} from Pillar.` : ''}</td></tr>`;
  return docShell({
    docTitle: 'Prayer List',
    heading: 'Prayer List',
    subheading: 'Please keep these in your prayers',
    today,
    metricsRow: metric(lines.length, lines.length === 1 ? 'Person' : 'People'),
    body,
  });
}
