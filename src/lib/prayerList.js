import { supabase } from './supabase';
import { esc, C, docShell, section, metric } from './docTheme';

/*
 * The prayer list by email (user, 2026-10-21): everyone in care, by name.
 * A person can be given a short note ("Make a button to add a note"), kept in
 * care_prayer_notes when Save is pressed, which the list then says beside
 * their name.
 */
const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();

/* Everyone currently in care, alphabetical. */
export function prayerPeople(members = []) {
  return members
    .filter(m => (m.status || 'Active') === 'Active')
    .map(m => ({ id: m.id, name: clean(m.full_name) || 'Unnamed', category: clean(m.category) }))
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
    .map(c => ({ member_id: c.id, note: clean(c.note).slice(0, 300), updated_by: userId || null, updated_at: new Date().toISOString() }));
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

export function prayerHtml(lines, { sender } = {}) {
  const today = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  const rows = lines.map(l => `<tr><td style="padding:8px 2px;border-bottom:1px solid ${C.line};font-size:10.5pt;color:${C.ink};">${esc(clean(l))}</td></tr>`).join('');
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
