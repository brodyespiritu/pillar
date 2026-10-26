/*
 * What the care email says (user, 2026-10-25: "Anytime there is a care update,
 * can we send a group email?" … "care emails are different from prayer list
 * email").
 *
 * The care updates since the last email, in full, the way the staff texts give
 * them (careDigest.ts): who was added to care, with why, where, admission and
 * surgery and their care note; every visit or call logged, with why they are in
 * care, where they are and what was written; and every record changed, with
 * what changed. Marked confidential, as the care updates emailed by hand were.
 *
 * Pure functions, no network, so the wording can be checked in tests and in the
 * function's dry run without sending anything.
 */

import { renderAdded, renderEdit, slotLabel, digestPeople } from './careDigest.ts';

/* The only email group the care emails go to — never the Prayer List or any other (user,
   2026-10-26: "It absolutely CANNOT. It goes to a separate care team"). The database holds the
   setting to it too (care-emails.sql). */
export const CARE_TEAM = 'Care Team';

/* Local minutes past midnight: 8:00 AM and 4:00 PM, the staff texts' times. */
export const CARE_EMAIL_SLOTS = [8 * 60, 16 * 60];

const clean = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/* The texts' lines start "- "; an email list has its own bullets. */
const bare = (line: string) => clean(line).replace(/^-\s*/, '');

/*
 * "Mary Smith (Hospitalized · Piedmont Columbus, Rm 412) — Visit by Pastor Lee: Going home Friday."
 *
 * More than the text gives (that leaves out how it came in and who logged it, to stay short on a
 * phone): an email has the room, and the group reading it may want to know whom to ask.
 */
export function careUpdateLine(u: { name?: string; category?: string; where?: string; type?: string; by?: string; notes?: string }) {
  const about = [clean(u.category), clean(u.where)].filter(Boolean).join(' · ');
  const how = [clean(u.type), clean(u.by) ? `by ${clean(u.by)}` : ''].filter(Boolean).join(' ');
  return `${clean(u.name) || 'Unknown'}${about ? ` (${about})` : ''}${how ? ` — ${how}` : ''}: ${clean(u.notes)}`;
}

/*
 * The email for one send. `day` is the church's wall clock (churchClock.wallClock), `slot` the
 * send time, `group` the email group it goes to. Null when nothing changed.
 */
export function careEmail({ added = [], updates = [], edited = [], day, slot, group = '' }: {
  added?: any[]; updates?: any[]; edited?: any[]; day: Date; slot: number; group?: string;
}) {
  if (!added.length && !updates.length && !edited.length) return null;

  const short = day.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  const long = day.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  const at = slotLabel(slot);
  const subject = `Care updates — ${short}, ${at}`;
  const sections = [
    { title: 'Added to care', lines: added.map(m => bare(renderAdded(m))) },
    { title: 'Visits and calls', lines: updates.map(careUpdateLine) },
    { title: 'Changes', lines: edited.map(e => bare(renderEdit(e))) },
  ].filter(s => s.lines.length);
  const closing = `Confidential pastoral care information${clean(group) ? ` for ${clean(group)}` : ''}. Please don't forward it.`;

  const text = [
    `Care updates — ${long}, ${at}`,
    ...sections.map(s => `${s.title.toUpperCase()}\n${s.lines.map(l => `• ${l}`).join('\n')}`),
    `${closing}\n\nBethesda Baptist Church`,
  ].join('\n\n');

  const html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
    + `<meta name="color-scheme" content="light dark"><title>${esc(subject)}</title></head>`
    + '<body style="margin:0;padding:24px;font-family:-apple-system,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.5;color:#0B1B2B">'
    + '<p style="margin:0 0 2px;font-size:22px;font-weight:700">Care updates</p>'
    + `<p style="margin:0 0 20px;color:#5B6B7B">${esc(`${long}, ${at}`)}</p>`
    + sections.map(s => `<p style="margin:0 0 6px;font-weight:600">${esc(s.title)}</p>`
      + '<ul style="margin:0 0 20px;padding-left:20px">'
      + s.lines.map(l => `<li style="margin:0 0 6px">${esc(l)}</li>`).join('')
      + '</ul>').join('')
    + `<p style="margin:0 0 4px;font-size:14px;color:#5B6B7B">${esc(closing)}</p>`
    + '<p style="margin:0;font-size:14px;color:#5B6B7B">Bethesda Baptist Church</p></body></html>';

  return { subject, text, html, people: digestPeople({ added, updates, edited }).length };
}
