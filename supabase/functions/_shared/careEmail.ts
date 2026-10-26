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
 * emails should match"). And, like the texts (user, 2026-10-26: "Make sure that
 * Care emails go out with surgery and appointment reminders"): at 8 AM, today's
 * appointments and surgeries and who is still in hospital (careMorningEmail),
 * and 30 minutes before each one, a reminder (careReminderEmail). Marked
 * confidential, as the care updates emailed by hand were.
 *
 * Pure functions, no network, so the wording can be checked in tests and in the
 * function's dry run without sending anything.
 */

import { renderAdded, renderUpdate, renderEdit, renderEvent, renderOngoing, reminderText, digestPeople } from './careDigest.ts';

/* The only email group the care emails go to — never the Prayer List or any other (user,
   2026-10-26: "It absolutely CANNOT. It goes to a separate care team"). The database holds the
   setting to it too (care-emails.sql). */
export const CARE_TEAM = 'Care Team';

/* An email goes this long after the first change it carries, with everything up to then — whether or
   not changes are still coming; anything later starts the next one. So a burst (someone added and
   visits logged a minute apart, a record saved twice) still goes as one email, and none waits on the
   Care List going quiet (user, 2026-10-26: "Change care emails to send after 3 minutes of consistent
   activity" — 3 minutes after the first change). */
export const GATHER_MS = 3 * 60 * 1000;

const clean = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/* The texts' lines start "- "; an email list has its own bullets. */
const bare = (line: string) => clean(line).replace(/^-\s*/, '');

/* "Mary Smith", "Mary Smith and Carl Ott", "Mary Smith, Carl Ott and 2 more". */
function whoLine(names: string[]) {
  if (names.length <= 2) return names.join(' and ');
  return `${names[0]}, ${names[1]} and ${names.length - 2} more`;
}

/* "Monday, October 26, 8:00 AM" */
const whenLine = (at: Date) => `${at.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}, `
  + at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

/*
 * Every care email is laid out the same: a title and when, a line or two to lead with, sections of
 * bullets, and the confidential closing. Text and HTML from the one description.
 */
function layout({ subject, title, when, lead = [], sections, group }: {
  subject: string; title: string; when: string; lead?: string[];
  sections: { title: string; items: string[] }[]; group: string;
}) {
  const closing = `Confidential pastoral care information${clean(group) ? ` for ${clean(group)}` : ''}. Please don't forward it.`;

  const text = [
    `${title} — ${when}`,
    ...(lead.length ? [lead.join('\n')] : []),
    ...sections.map(s => [s.title.toUpperCase(), ...s.items.map(l => `• ${l}`)].join('\n')),
    `${closing}\n\nBethesda Baptist Church`,
  ].join('\n\n');

  const html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
    + `<meta name="color-scheme" content="light dark"><title>${esc(subject)}</title></head>`
    + '<body style="margin:0;padding:24px;font-family:-apple-system,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.5;color:#0B1B2B">'
    + `<p style="margin:0 0 2px;font-size:22px;font-weight:700">${esc(title)}</p>`
    + `<p style="margin:0 0 20px;color:#5B6B7B">${esc(when)}</p>`
    + lead.map((l, i) => `<p style="margin:0 0 ${i === lead.length - 1 ? 20 : 6}px${i ? '' : ';font-weight:600'}">${esc(l)}</p>`).join('')
    + sections.map(s => `<p style="margin:0 0 6px;font-weight:600">${esc(s.title)}</p>`
      + '<ul style="margin:0 0 20px;padding-left:20px">'
      + s.items.map(l => `<li style="margin:0 0 6px">${esc(l)}</li>`).join('')
      + '</ul>').join('')
    + `<p style="margin:0 0 4px;font-size:14px;color:#5B6B7B">${esc(closing)}</p>`
    + '<p style="margin:0;font-size:14px;color:#5B6B7B">Bethesda Baptist Church</p></body></html>';

  return { subject, text, html };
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
  const subject = `Care update — ${whoLine(people) || 'the Care List'}`;
  return { ...layout({ subject, title: 'Care update', when: whenLine(at), sections, group }), people: people.length };
}

/*
 * The 8 AM email (user, 2026-10-26: "Make sure that Care emails go out with surgery and appointment
 * reminders" — as care updates happen, plus 8 AM): today's appointments and surgeries, and who is
 * still in hospital, in the 8 AM text's words (renderEvent, renderOngoing) and under its headings.
 * Null when there is neither — no empty email every morning.
 */
export function careMorningEmail({ events = [], ongoing = [], at, group = '' }: {
  events?: any[]; ongoing?: any[]; at: Date; group?: string;
}) {
  if (!events.length && !ongoing.length) return null;
  const today = new Date(at.getFullYear(), at.getMonth(), at.getDate());
  const sections = [
    { title: 'Today', items: events.map(e => bare(renderEvent(e))) },
    { title: 'Ongoing', items: ongoing.map(m => bare(renderOngoing(m, today))) },
  ].filter(s => s.items.length);
  const people = digestPeople({ events, ongoing });
  const subject = `Care today — ${whoLine(people) || 'the Care List'}`;
  return { ...layout({ subject, title: 'Care today', when: whenLine(at), sections, group }), people: people.length };
}

/*
 * A surgery or appointment about to start, as the reminder text says it (reminderText): who, what,
 * when, where, the surgeon, the note. `minutes` is how long until it starts — usually 30, less when
 * it was only written down at the last minute.
 */
export function careReminderEmail(e: any, { minutes, at, group = '' }: { minutes: number; at: Date; group?: string }) {
  const lead = minutes >= 25 ? 'in 30 minutes' : minutes <= 1 ? 'now' : `in ${minutes} minutes`;
  const [first, ...rest] = reminderText(e, lead).split('\n');
  const name = clean(e.member?.full_name) || 'Someone in care';
  const what = e.kind === 'Surgery' ? 'surgery' : 'appointment';
  const subject = `Reminder — ${name}, ${what}${e.time?.label ? ` at ${e.time.label}` : ''}`;
  return { ...layout({ subject, title: 'Reminder', when: whenLine(at), lead: [first, ...rest], sections: [], group }), people: 1 };
}
