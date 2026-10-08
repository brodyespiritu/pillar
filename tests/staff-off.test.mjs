// Staff off and the two-week calendar (Pillar/src/lib/staffOff.js, src/pages/calendar/calendarPdf.js):
// what a day's note says, which days an entry covers, the fourteen days the week view shows, and that
// every timed event on a printed sheet carries its time. Made-up staff and events throughout.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PILLAR = path.resolve(import.meta.dirname, '..');
const OUT = path.join(import.meta.dirname, 'build');
fs.mkdirSync(OUT, { recursive: true });

/* The libraries reach for the database only in their fetch/save functions; a stand-in keeps the rest loadable. */
globalThis.__supabase = { from: () => ({ select() { return this; }, eq() { return this; }, order() { return this; } }) };
const load = (file, out, replace) => {
  let src = fs.readFileSync(path.join(PILLAR, file), 'utf8');
  for (const [a, b] of replace) { assert.ok(src.includes(a), `${file}: ${a}`); src = src.replace(a, b); }
  fs.writeFileSync(path.join(OUT, out), src);
};
const STUB = ["import { supabase } from './supabase';", 'const supabase = globalThis.__supabase;'];
load('src/lib/calendar.js', 'calendar.mjs', [STUB, ["import { downscaleImage } from './locations';", 'const downscaleImage = null;']]);
load('src/lib/staffOff.js', 'staffOff.mjs', [STUB, ["from './calendar';", "from './calendar.mjs';"]]);
load('src/lib/docTheme.js', 'docTheme.mjs', []);
load('src/pages/calendar/calendarPdf.js', 'calendarPdf.mjs', [
  ["from '../../lib/docTheme';", "from './docTheme.mjs';"],
  ["from '../../lib/calendar';", "from './calendar.mjs';"],
  ["from '../../lib/staffOff';", "from './staffOff.mjs';"],
]);
const so = await import(pathToFileURL(path.join(OUT, 'staffOff.mjs')).href);
const pdf = await import(pathToFileURL(path.join(OUT, 'calendarPdf.mjs')).href);

let ok = 0; const t = async (n, f) => { await f(); ok++; console.log('  ✓', n); };
const staff = [{ name: 'Brody Espiritu' }, { name: 'Sam Roe' }, { name: 'Sarah Lee' }, { name: 'Sarah Poe' }];

console.log('\n── the note at the foot of the day ──');

await t('a whole day is the first name and "off"', async () => {
  assert.strictEqual(so.offLabel({ staff_name: 'Brody Espiritu', start_date: '2026-10-12', end_date: '2026-10-12' }, staff), 'Brody off');
});

await t('part of a day carries its hours, as short as they read', async () => {
  const r = (a, b) => ({ staff_name: 'Brody Espiritu', start_date: '2026-10-12', end_date: '2026-10-12', start_time: a, end_time: b });
  assert.strictEqual(so.offLabel(r('13:00', '17:00'), staff), 'Brody off 1–5 PM');
  assert.strictEqual(so.offLabel(r('09:30:00', '13:00:00'), staff), 'Brody off 9:30 AM–1 PM', 'seconds from the database are ignored');
  assert.strictEqual(so.offLabel(r('08:00', '11:45'), staff), 'Brody off 8–11:45 AM');
});

await t('two people sharing a first name are told apart by their whole names', async () => {
  assert.strictEqual(so.offLabel({ staff_name: 'Sarah Lee', start_date: '2026-10-12' }, staff), 'Sarah Lee off');
  assert.strictEqual(so.offLabel({ staff_name: 'Sam Roe', start_date: '2026-10-12' }, staff), 'Sam off');
});

await t('an entry covers every day from its first to its last', async () => {
  const r = { staff_name: 'Sam Roe', start_date: '2026-10-12', end_date: '2026-10-14' };
  const day = d => new Date(2026, 9, d);
  assert.deepStrictEqual([11, 12, 13, 14, 15].map(d => so.offCoversDay(r, day(d))), [false, true, true, true, false]);
  assert.strictEqual(so.offOnDay([r, { staff_name: 'Brody Espiritu', start_date: '2026-10-13' }], day(13)).length, 2);
});

console.log('\n── the two weeks on screen ──');

await t('fourteen days, Sunday to Saturday twice, starting from the week of the cursor', async () => {
  const weeks = so.twoWeeks(new Date(2026, 9, 8));            // Thu Oct 8
  assert.deepStrictEqual(weeks.map(w => w.length), [7, 7]);
  assert.strictEqual(weeks[0][0].toDateString(), new Date(2026, 9, 4).toDateString());
  assert.strictEqual(weeks[1][6].toDateString(), new Date(2026, 9, 17).toDateString());
  assert.ok(weeks.flat().every((d, i) => i === 0 || d - weeks.flat()[i - 1] === 864e5 || d.getTimezoneOffset() !== weeks.flat()[i - 1].getTimezoneOffset()));
});

await t('the heading names the span, with the month once when it does not change', async () => {
  assert.strictEqual(so.twoWeekLabel(new Date(2026, 9, 8)), 'Oct 4 – 17, 2026');
  assert.strictEqual(so.twoWeekLabel(new Date(2026, 8, 30)), 'Sep 27 – Oct 10, 2026');
  assert.strictEqual(so.twoWeekLabel(new Date(2026, 11, 30)), 'Dec 27, 2026 – Jan 9, 2027');
});

console.log('\n── on paper ──');

const events = [
  { id: 'e1', title: 'Staff Meeting', start_date: '2026-10-06', start_time: '09:00', end_time: '10:30', category: 'Meetings', location: 'Room 4' },
  { id: 'e2', title: 'Evening Prayer', start_date: '2026-10-06', start_time: '18:00', category: 'Worship' },
  { id: 'e3', title: 'Fall Festival', start_date: '2026-10-10', category: 'Big Events' },
  { id: 'e4', title: 'Retreat', start_date: '2026-10-16', end_date: '2026-10-18', start_time: '14:00', category: 'Youth & Young Adults' },
];
const offs = [{ id: 'o1', staff_name: 'Brody Espiritu', start_date: '2026-10-07', end_date: '2026-10-07', start_time: '13:00', end_time: '17:00' }];

await t('every timed event prints with its time; an all-day one prints without', async () => {
  assert.strictEqual(pdf.tagTime(events[0]), '9:00 – 10:30 AM');
  assert.strictEqual(pdf.tagTime(events[1]), '6:00 PM');
  assert.strictEqual(pdf.tagTime({ start_time: '11:30', end_time: '13:00' }), '11:30 AM – 1:00 PM');
  assert.strictEqual(pdf.tagTime(events[2]), '');
  const { html, landscape, filename } = pdf.buildTwoWeekDoc({ cursor: new Date(2026, 9, 8), events, offs, staff });
  assert.ok(landscape && /@page \{ size: letter landscape/.test(html));
  assert.strictEqual(filename, 'calendar-2026-10-04');
  assert.ok(html.includes('9:00 – 10:30 AM') && html.includes('Staff Meeting'), 'the meeting and its time');
  assert.ok(html.includes('6:00 PM') && html.includes('Evening Prayer'));
  assert.ok(html.includes('Fall Festival'));
  assert.strictEqual((html.match(/Retreat/g) || []).length, 2, 'a multi-day event is on each of its days shown (Oct 16, 17)');
  assert.ok(html.includes('Brody off 1–5 PM'), 'staff off at the foot of the day');
  assert.strictEqual((html.match(/class="grid"/g) || []).length, 2, 'one grid per week');
});

await t('a month and a day print too, each with the times on the tags', async () => {
  const m = pdf.buildMonthDoc({ cursor: new Date(2026, 9, 8), events, offs, staff });
  assert.ok(m.landscape && m.html.includes('October 2026') && m.html.includes('9:00 – 10:30 AM'));
  const d = pdf.buildDayDoc({ cursor: new Date(2026, 9, 6), events, offs, staff });
  assert.ok(!d.landscape && d.html.includes('Tuesday, October 6, 2026'));
  assert.ok(d.html.indexOf('Staff Meeting') < d.html.indexOf('Evening Prayer'), 'in time order');
  assert.ok(!d.html.includes('Fall Festival'), 'another day\'s event is not on this one');
  const quiet = pdf.buildDayDoc({ cursor: new Date(2026, 9, 7), events, offs, staff });
  assert.ok(quiet.html.includes('Nothing scheduled') && quiet.html.includes('Brody off 1–5 PM'));
});

await t('titles are escaped on the sheet', async () => {
  const { html } = pdf.buildDayDoc({ cursor: new Date(2026, 9, 6), events: [{ id: 'x', title: '<b>Lunch</b> & Learn', start_date: '2026-10-06', start_time: '12:00' }], offs: [], staff });
  assert.ok(html.includes('&lt;b&gt;Lunch&lt;/b&gt; &amp; Learn') && !html.includes('<b>Lunch'));
});

console.log(`\n${ok} passed`);
