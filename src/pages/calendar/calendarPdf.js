import { esc } from '../../lib/docTheme';
import {
  catColor, fmtTime, WEEKDAYS, iso, addDays, monthGrid, monthLabel, dayLabel, eventCoversDay, startOfWeek,
} from '../../lib/calendar';
import { offOnDay, offLabel, twoWeeks, twoWeekLabel } from '../../lib/staffOff';

/*
 * The calendar on paper: the two weeks on screen, a month, or one day.
 *
 * Every event tag carries its time, the way it is wanted on a printed sheet —
 * a wall calendar with no times on it sends people to the screen anyway. An
 * event with no time has none to print. Staff off sits at the foot of each
 * day in plain grey, as on screen.
 *
 * Letter landscape for the grids, portrait for a day. Colour is kept in print
 * (print-color-adjust) since the category stripe is how a tag is told apart.
 */

const FONT = "-apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

const monthDay = d => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const longDate = d => d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });

/* "9:00 AM", "9:00 – 10:30 AM"; nothing for an all-day event. */
export function tagTime(ev) {
  if (!ev?.start_time) return '';
  const a = fmtTime(ev.start_time);
  if (!ev.end_time) return a;
  const b = fmtTime(ev.end_time);
  const [aT, aP] = a.split(' '), [bT, bP] = b.split(' ');
  return aP === bP ? `${aT} – ${bT} ${bP}` : `${a} – ${b}`;
}

const byTime = (a, b) => (a.start_time || '').localeCompare(b.start_time || '') || (a.title || '').localeCompare(b.title || '');

/* One event as a printed tag. */
function tag(ev, { small = false } = {}) {
  const c = catColor(ev.category);
  const time = tagTime(ev);
  return `<div style="margin:0 0 4px;padding:${small ? '3px 6px' : '4px 7px'};border-left:3px solid ${c};border-radius:4px;background:${c}1f;break-inside:avoid;">
    ${time ? `<div style="font-size:${small ? 7.5 : 8}pt;font-weight:700;color:${c};">${esc(time)}</div>` : ''}
    <div style="font-size:${small ? 8 : 9}pt;font-weight:600;color:#111;line-height:1.25;">${esc(ev.title)}</div>
    ${!small && ev.location ? `<div style="font-size:7.5pt;color:#666;">${esc(ev.location)}</div>` : ''}
  </div>`;
}

/* Staff off, at the foot of the day. */
function offLines(offs, day, staff) {
  const list = offOnDay(offs, day);
  if (!list.length) return '';
  return `<div style="margin-top:auto;padding-top:6px;">${list.map(r =>
    `<div style="font-size:8pt;color:#777;line-height:1.3;">${esc(offLabel(r, staff))}</div>`).join('')}</div>`;
}

function shell({ title, heading, sub, landscape, body }) {
  const today = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
  <style>
    @page { size: letter ${landscape ? 'landscape' : 'portrait'}; margin: 0.4in; }
    body { margin: 0; padding: 16px; background: #fff; color: #111; font-family: ${FONT};
           width: ${landscape ? 1000 : 760}px; box-sizing: border-box; }
    * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .head { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #111; padding-bottom: 8px; margin-bottom: 12px; }
    .head h1 { font-size: 20pt; font-weight: 700; letter-spacing: -0.5px; margin: 0; }
    .head .sub { font-size: 9pt; color: #666; margin-top: 2px; }
    .head .church { font-size: 9pt; color: #444; text-align: right; line-height: 1.5; }
    .grid { display: grid; grid-template-columns: repeat(7, 1fr); border: 1px solid #d1d5db; border-radius: 6px; overflow: hidden; break-inside: avoid; }
    .grid + .grid { margin-top: 12px; }
    .dow { padding: 5px 6px; font-size: 7.5pt; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: #666; background: #f3f4f6; border-bottom: 1px solid #d1d5db; border-right: 1px solid #e5e7eb; }
    .dow:nth-child(7n) { border-right: none; }
    .cell { display: flex; flex-direction: column; padding: 5px 6px 6px; border-right: 1px solid #e5e7eb; border-bottom: 1px solid #e5e7eb; }
    .cell:nth-child(7n) { border-right: none; }
    .cell.last { border-bottom: none; }
    .cell.out { background: #fafafa; }
    .num { font-size: 10pt; font-weight: 700; color: #111; margin-bottom: 4px; }
    .num.today { display: inline-block; align-self: flex-start; background: #006BFF; color: #fff; border-radius: 999px; padding: 1px 7px; }
    .out .num { color: #999; }
    .foot { margin-top: 14px; border-top: 1px solid #e5e7eb; padding-top: 6px; font-size: 7.5pt; color: #999; display: flex; justify-content: space-between; }
  </style></head><body>
    <div class="head">
      <div><h1>${esc(heading)}</h1><div class="sub">${esc(sub)}</div></div>
      <div class="church"><b style="color:#111;">Bethesda Baptist Church</b><br>${esc(today)}</div>
    </div>
    ${body}
    <div class="foot"><span>Printed from Pillar</span><span>${esc(today)}</span></div>
  </body></html>`;
}

/* A row of seven days: the weekday line, then the cells. */
function weekGrid(days, { events, offs, staff, outMonth = null, minH, last = true, small = false, numbers = 'day' }) {
  const todayISO = iso(new Date());
  return `<div class="grid">
    ${days.map(d => `<div class="dow">${WEEKDAYS[d.getDay()]}</div>`).join('')}
    ${days.map(d => {
      const out = outMonth !== null && d.getMonth() !== outMonth;
      const list = events.filter(ev => eventCoversDay(ev, d)).sort(byTime);
      const num = numbers === 'month-day' && d.getDate() === 1 ? monthDay(d) : String(d.getDate());
      return `<div class="cell ${out ? 'out' : ''} ${last ? 'last' : ''}" style="min-height:${minH}px;">
        <div class="num ${iso(d) === todayISO ? 'today' : ''}">${esc(num)}</div>
        ${list.map(ev => tag(ev, { small })).join('')}
        ${offLines(offs, d, staff)}
      </div>`;
    }).join('')}
  </div>`;
}

export function buildTwoWeekDoc({ cursor, events, offs = [], staff = [], calendarName = 'Church Calendar' }) {
  const weeks = twoWeeks(cursor);
  const body = weeks.map(days => weekGrid(days, { events, offs, staff, minH: 250, numbers: 'month-day' })).join('');
  const heading = twoWeekLabel(cursor);
  return {
    html: shell({ title: `Calendar ${heading}`, heading, sub: `${calendarName} · two weeks`, landscape: true, body }),
    filename: `calendar-${iso(weeks[0][0])}`, heading, landscape: true,
  };
}

export function buildMonthDoc({ cursor, events, offs = [], staff = [], calendarName = 'Church Calendar' }) {
  const grid = monthGrid(cursor);
  /* Six rows cover any month; a trailing row with no day of it is left off. */
  const rows = Array.from({ length: 6 }, (_, i) => grid.slice(i * 7, i * 7 + 7))
    .filter((w, i) => i < 5 || w.some(d => d.getMonth() === cursor.getMonth()));
  const body = `<div class="grid">
    ${rows[0].map(d => `<div class="dow">${WEEKDAYS[d.getDay()]}</div>`).join('')}
    ${rows.map((days, wi) => days.map(d => {
      const out = d.getMonth() !== cursor.getMonth();
      const list = events.filter(ev => eventCoversDay(ev, d)).sort(byTime);
      return `<div class="cell ${out ? 'out' : ''} ${wi === rows.length - 1 ? 'last' : ''}" style="min-height:92px;">
        <div class="num">${d.getDate()}</div>
        ${list.map(ev => tag(ev, { small: true })).join('')}
        ${offLines(offs, d, staff)}
      </div>`;
    }).join('')).join('')}
  </div>`;
  const heading = monthLabel(cursor);
  return {
    html: shell({ title: `Calendar ${heading}`, heading, sub: calendarName, landscape: true, body }),
    filename: `calendar-${iso(startOfWeek(cursor)).slice(0, 7)}`, heading, landscape: true,
  };
}

export function buildDayDoc({ cursor, events, offs = [], staff = [], calendarName = 'Church Calendar' }) {
  const list = events.filter(ev => eventCoversDay(ev, cursor)).sort(byTime);
  const away = offOnDay(offs, cursor);
  const body = `
    ${list.length ? list.map(ev => {
      const c = catColor(ev.category);
      return `<div style="display:flex;gap:14px;padding:10px 12px;margin-bottom:8px;border-left:4px solid ${c};border-radius:6px;background:${c}14;break-inside:avoid;">
        <div style="width:150px;flex-shrink:0;font-size:10pt;font-weight:700;color:${c};">${esc(tagTime(ev) || 'All day')}</div>
        <div><div style="font-size:11pt;font-weight:700;">${esc(ev.title)}</div>
          ${ev.location ? `<div style="font-size:9pt;color:#666;margin-top:2px;">${esc(ev.location)}</div>` : ''}
          ${ev.organizer ? `<div style="font-size:9pt;color:#666;">${esc(ev.organizer)}</div>` : ''}
        </div>
      </div>`;
    }).join('') : `<p style="color:#999;font-style:italic;font-size:10pt;">Nothing scheduled.</p>`}
    ${away.length ? `<div style="margin-top:18px;padding-top:10px;border-top:1px solid #e5e7eb;">
      ${away.map(r => `<div style="font-size:9.5pt;color:#777;line-height:1.5;">${esc(offLabel(r, staff))}</div>`).join('')}
    </div>` : ''}`;
  const heading = dayLabel(cursor);
  return {
    html: shell({ title: `Calendar ${heading}`, heading: longDate(cursor), sub: calendarName, landscape: false, body }),
    filename: `calendar-${iso(cursor)}`, heading, landscape: false,
  };
}

export function buildCalendarDoc({ view, ...rest }) {
  if (view === 'Month') return buildMonthDoc(rest);
  if (view === 'Day') return buildDayDoc(rest);
  return buildTwoWeekDoc(rest);
}

export { addDays };
