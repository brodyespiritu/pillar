import { supabase } from './supabase';
import { esc, C, docShell, section, metric } from './docTheme';

/*
 * The prayer list by email (user, 2026-10-21: "Change 'email updates' to
 * 'Email Prayer List' ... list everyone and their care need but default should
 * just be '[Care member] needs prayer'. There should be a toggle to change the
 * description").
 *
 * Everyone in care, one line each. A line says only that they need prayer
 * unless someone turns on that person's details: then the care AI summarizes
 * their care note into a line ("Martha Greene is having surgery. Requests
 * prayer."), which can be reworded before it goes (user, 2026-10-21: "our
 * system should take the care note and summarize it").
 */
const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();

/* Everyone currently in care, alphabetical. */
export function prayerPeople(members = []) {
  return members
    .filter(m => (m.status || 'Active') === 'Active')
    .map(m => ({ id: m.id, name: clean(m.full_name) || 'Unnamed', category: clean(m.category) }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

export const prayerDefault = p => `${p.name} needs prayer`;

/* Their care type, said as a prayer line: what a line starts from when the
   AI cannot write one (off, over the month's limit, or unreachable). */
const NEED = {
  Hospitalized: 'is in the hospital',
  Grieving: 'is grieving',
  'New Member': 'is new to our church family',
  Homebound: 'is homebound',
  Crisis: 'is going through a hard time',
  Pain: 'is in pain',
  Sick: 'is sick',
  Cancer: 'is fighting cancer',
  'Prayer Request': 'asked for prayer',
  Surgery: 'is having surgery',
  'Test/Treatment': 'is going through tests and treatment',
  Recovering: 'is recovering',
};
export const prayerDetail = p => (NEED[p.category] ? `${p.name} ${NEED[p.category]}. Requests prayer.` : `${p.name} needs prayer.`);

/*
 * Lines from the care notes, written on the server by the care AI
 * (supabase/functions/_shared/prayerLines.ts). { lines: { id: line }, error }.
 * Never throws; anyone without a line is left to prayerDetail.
 */
export async function summarizePrayer(ids) {
  try {
    const { data, error } = await supabase.functions.invoke('care-ai', { body: { action: 'prayer', ids } });
    if (error) return { lines: {}, error: 'The AI could not be reached.' };
    return { lines: data?.lines || {}, error: data?.error || '' };
  } catch {
    return { lines: {}, error: 'The AI could not be reached.' };
  }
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
