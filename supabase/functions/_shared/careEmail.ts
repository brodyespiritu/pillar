/*
 * What a care email says (user, 2026-10-25: "Anytime there is a care update,
 * can we send a group email?" … "care emails are different from prayer list
 * email").
 *
 * Sent as care updates happen, not at 8 and 4 (user, 2026-10-26: "make sure the
 * care emails are sent out as updates actively happen in the care system
 * instead of 8AM and 4PM. Only care TEXTS should be 8AM and 4PM"): each email is
 * what just changed — people added to care, visits and calls logged, records
 * edited — in the same words the staff's care texts use for them (careDigest's
 * renderAdded, renderUpdate and renderEdit; user: "The care texts and care
 * emails should match"). The daily summary — who is still in hospital, today's
 * appointments and surgeries — stays with the 8 AM and 4 PM texts. Marked
 * confidential, as the care updates emailed by hand were.
 *
 * Pure functions, no network, so the wording can be checked in tests and in the
 * function's dry run without sending anything.
 */

import { renderAdded, renderUpdate, renderEdit, digestPeople } from './careDigest.ts';

/* The only email group the care emails go to — never the Prayer List or any other (user,
   2026-10-26: "It absolutely CANNOT. It goes to a separate care team"). The database holds the
   setting to it too (care-emails.sql). */
export const CARE_TEAM = 'Care Team';

/* An email waits until the Care List has gone this long without a new change, so a burst — someone
   added and visits logged a minute apart, a record saved twice — goes as one email. */
export const SETTLE_MS = 10 * 60 * 1000;   // user, 2026-10-26: "Change this to quiet for at least 10 minutes"

const clean = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/* The texts' lines start "- "; an email list has its own bullets. */
const bare = (line: string) => clean(line).replace(/^-\s*/, '');

/* "Mary Smith", "Mary Smith and Carl Ott", "Mary Smith, Carl Ott and 2 more". */
function whoLine(names: string[]) {
  if (names.length <= 2) return names.join(' and ');
  return `${names[0]}, ${names[1]} and ${names.length - 2} more`;
}

/*
 * The email for one stretch of changes. `at` is the church's wall clock when it goes
 * (churchClock.wallClock), `group` the email group it goes to. Null when nothing changed.
 */
export function careEmail({ added = [], updates = [], edited = [], at, group = '' }: {
  added?: any[]; updates?: any[]; edited?: any[]; at: Date; group?: string;
}) {
  if (!added.length && !updates.length && !edited.length) return null;

  const sections = [
    { title: 'Added', items: added.map(m => bare(renderAdded(m))) },
    { title: 'Updates', items: updates.map(u => bare(renderUpdate(u))) },
    { title: 'Edited', items: edited.map(e => bare(renderEdit(e))) },
  ].filter(s => s.items.length);
  const people = digestPeople({ added, updates, edited });
  const when = `${at.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}, `
    + at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const subject = `Care update — ${whoLine(people) || 'the Care List'}`;
  const closing = `Confidential pastoral care information${clean(group) ? ` for ${clean(group)}` : ''}. Please don't forward it.`;

  const text = [
    `Care update — ${when}`,
    ...sections.map(s => [s.title.toUpperCase(), ...s.items.map(l => `• ${l}`)].join('\n')),
    `${closing}\n\nBethesda Baptist Church`,
  ].join('\n\n');

  const html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
    + `<meta name="color-scheme" content="light dark"><title>${esc(subject)}</title></head>`
    + '<body style="margin:0;padding:24px;font-family:-apple-system,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.5;color:#0B1B2B">'
    + '<p style="margin:0 0 2px;font-size:22px;font-weight:700">Care update</p>'
    + `<p style="margin:0 0 20px;color:#5B6B7B">${esc(when)}</p>`
    + sections.map(s => `<p style="margin:0 0 6px;font-weight:600">${esc(s.title)}</p>`
      + '<ul style="margin:0 0 20px;padding-left:20px">'
      + s.items.map(l => `<li style="margin:0 0 6px">${esc(l)}</li>`).join('')
      + '</ul>').join('')
    + `<p style="margin:0 0 4px;font-size:14px;color:#5B6B7B">${esc(closing)}</p>`
    + '<p style="margin:0;font-size:14px;color:#5B6B7B">Bethesda Baptist Church</p></body></html>';

  return { subject, text, html, people: people.length };
}
