/*
 * What a care email says (user, 2026-10-25: "Anytime there is a care update,
 * can we send a group email?" … "care emails are different from prayer list
 * email").
 *
 * At 8 AM and 4 PM, as the care texts go (user, 2026-10-26: "Change it to
 * where care emails go out at 8am and 4pm"; earlier the same day they went as
 * changes happened). Each is the texts' digest (careDigest.digestContent), in
 * the same words and order (user: "The care texts and care emails should
 * match"): people added to care, visits and calls logged, records edited, who
 * is still in hospital, and at 8 AM today's appointments and surgeries. And 30
 * minutes before each appointment or surgery, a reminder (careReminderEmail;
 * user: "Make sure that Care emails go out with surgery and appointment
 * reminders"). Marked confidential, as the care updates emailed by hand were.
 *
 * Pure functions, no network, so the wording can be checked in tests and in the
 * function's dry run without sending anything.
 */

import { renderAdded, renderUpdate, renderEdit, renderEvent, renderOngoing, reminderText, digestPeople } from './careDigest.ts';

/* The only email group the care emails go to — never the Prayer List or any other (user,
   2026-10-26: "It absolutely CANNOT. It goes to a separate care team"). The database holds the
   setting to it too (care-emails.sql). */
export const CARE_TEAM = 'Care Team';

/* When they go: 8:00 AM and 4:00 PM, local minutes past midnight — the care texts' times. */
export const CARE_EMAIL_SLOTS = [8 * 60, 16 * 60];
export const MORNING = CARE_EMAIL_SLOTS[0];

/*
 * And as each update happens, for the people on Care Team in care_email_settings.right_away (user,
 * 2026-10-30, of Mike Patton: "Let him get every care email immediately"). Read against Care
 * Team's own addresses, so an address that isn't on Care Team gets nothing. Each goes GATHER_MS
 * after the first change in it, with everything up to then, as they went on 2026-10-26: a person
 * added and a visit logged a minute apart go as one email.
 */
export const GATHER_MS = 3 * 60 * 1000;
export function rightAwayAddresses(team: string[], rightAway: unknown) {
  const want = new Set((Array.isArray(rightAway) ? rightAway : [])
    .map(a => String(a ?? '').trim().toLowerCase()).filter(Boolean));
  return team.filter(a => want.has(a.trim().toLowerCase()));
}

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
 * The 8 AM or 4 PM email: what changed since the last one, who is still in hospital (and not named
 * above), and — given only at 8 AM — today's appointments and surgeries. The texts' sections in the
 * texts' order. `at` is the church's wall clock it goes at (churchClock.wallClock), `group` the
 * email group. Null when there is nothing to say: no empty email.
 */
export function careEmail({ added = [], updates = [], edited = [], ongoing = [], events = [], at, group = '' }: {
  added?: any[]; updates?: any[]; edited?: any[]; ongoing?: any[]; events?: any[]; at: Date; group?: string;
}) {
  if (!added.length && !updates.length && !edited.length && !ongoing.length && !events.length) return null;
  const today = new Date(at.getFullYear(), at.getMonth(), at.getDate());

  const sections = [
    { title: 'Added', items: added.map(m => bare(renderAdded(m))) },
    { title: 'Updates', items: updates.map(u => bare(renderUpdate(u))) },
    { title: 'Edited', items: edited.map(e => bare(renderEdit(e))) },
    { title: 'Ongoing', items: ongoing.map(m => bare(renderOngoing(m, today))) },
    { title: 'Today', items: events.map(e => bare(renderEvent(e))) },
  ].filter(s => s.items.length);
  const people = digestPeople({ added, updates, edited, ongoing, events });
  const subject = `Care update — ${whoLine(people) || 'the Care List'}`;
  return { ...layout({ subject, title: 'Care update', when: whenLine(at), sections, group }), people: people.length };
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
