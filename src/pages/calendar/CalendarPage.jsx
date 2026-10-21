import { alertDialog, confirmDialog } from "../../lib/dialog";
import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import TopNav from '../../components/TopNav';
import { P, Icon } from '../../lib/icons';
import {
  fetchEvents, CATEGORIES, catColor, monthGrid, monthLabel,
  WEEKDAYS, addMonths, addDays, iso, parseISO, sameDay, isToday, startOfWeek, startOfMonth,
  fmtTime, saveEvent, deleteEvent, downloadICS,
} from '../../lib/calendar';
import { templateToEvent } from '../../lib/eventTemplates';
import { isDesktop } from '../../lib/email';
import { useIsMobile } from '../../lib/useIsMobile';
import { fetchStaff } from '../../lib/admin';
import { fetchStaffOff, offLabel, offOnDay, shortTime, twoWeeks } from '../../lib/staffOff';
import { buildCalendarDoc } from './calendarPdf';
import DocPreviewModal from '../../components/DocPreviewModal';
import CalendarMobile from './CalendarMobile';
import EventWizard from './EventWizard';
import StaffOffForm from './StaffOffForm';
import EventProfile from './EventProfile';
import TemplatePalette from './TemplatePalette';
import ContextMenu from './ContextMenu';
import LocationsManager from './LocationsManager';
import './Calendar.css';

/*
 * The calendar on a computer. Since 2026-10-21 ("make the calendar go width
 * of red … move filters to a single button … add a drag and drop button …
 * show our two week view"): the calendar runs the full width under one row of
 * controls. The title (click it for a small month to jump with), the arrows
 * and the views sit on the left; Filters, Staff off, Drag & drop, the tools
 * and New event on the right. Drag & drop slides the templates in from the
 * right and the calendar makes room. Week is two weeks, one above the other;
 * Day is the hours.
 */

const VIEWS = ['Month', 'Week', 'Day'];
const PREFS = 'pillar.calendar.view';

/* What is shown is kept per computer — a convenience, never anything that matters. */
function readPrefs() {
  try { return JSON.parse(localStorage.getItem(PREFS)) || {}; } catch { return {}; }
}

const catKey = ev => (CATEGORIES.some(c => c.key === ev.category) ? ev.category : 'Other');
const onCalendar = ev => (ev.calendar === 'personal' ? 'personal' : 'church');
const toMin = t => { const [h, m] = String(t || '0:0').split(':').map(Number); return h * 60 + (m || 0); };
const longDate = d => d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

/* "10–11 AM", "5:30–7:30 PM", "10:30 AM–12 PM": the AM/PM once when both ends share it. */
function timeSpan(start, end) {
  const a = shortTime(start);
  if (!end) return a;
  const b = shortTime(end);
  const [, x] = a.split(' '), [, y] = b.split(' ');
  return x === y ? `${a.replace(` ${x}`, '')}–${b}` : `${a}–${b}`;
}

export default function CalendarPage() {
  const location = useLocation();
  const isMobile = useIsMobile();
  const saved = useMemo(readPrefs, []);
  const [events, setEvents]     = useState([]);
  const [view, setView]         = useState(VIEWS.includes(saved.view) ? saved.view : 'Week');
  const [showChurch, setShowChurch] = useState(saved.church ?? true);
  const [showMine, setShowMine]     = useState(saved.mine ?? false);
  const [showOff, setShowOff]       = useState(saved.off ?? true);
  const [hiddenCats, setHiddenCats] = useState(() => new Set(saved.hidden || []));
  const [cursor, setCursor]     = useState(() => location.state?.date ? parseISO(location.state.date) : new Date());
  const [wizard, setWizard]     = useState(null);      // { date } | { event }
  const [profile, setProfile]   = useState(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [jumpOpen, setJumpOpen] = useState(false);
  const [dayList, setDayList] = useState(null);       // a busy day in Month, listed in full
  const [dnd, setDnd] = useState(!!saved.dnd);
  const [locationsOpen, setLocationsOpen] = useState(false);
  /* Staff off: the entries, the staff list their names are read against, and
     the form ({ date } to add, { entry } to edit). Shared by both calendars —
     a person away is away from the church calendar and their own alike. */
  const [offs, setOffs]         = useState([]);
  const [staff, setStaff]       = useState([]);
  const [offForm, setOffForm]   = useState(null);
  const [preview, setPreview]   = useState(null);      // the printed sheet

  useEffect(() => {
    try {
      localStorage.setItem(PREFS, JSON.stringify({ view, church: showChurch, mine: showMine, off: showOff, hidden: [...hiddenCats], dnd }));
    } catch { /* private window: it just isn't remembered */ }
  }, [view, showChurch, showMine, showOff, hiddenCats, dnd]);

  /* Escape closes whichever small panel is open. */
  useEffect(() => {
    if (!filtersOpen && !jumpOpen && !toolsOpen) return undefined;
    const esc = e => { if (e.key === 'Escape') { setFiltersOpen(false); setJumpOpen(false); setToolsOpen(false); } };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [filtersOpen, jumpOpen, toolsOpen]);

  /* Both calendars are read; the checkboxes on the left choose what shows. */
  const load = useCallback(async () => {
    const [church, mine, away] = await Promise.all([fetchEvents('church'), fetchEvents('personal'), fetchStaffOff()]);
    setEvents([...church, ...mine]);
    setOffs(away);
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { fetchStaff().then(rows => setStaff(rows.filter(s => s.active !== false))); }, []);

  /* A new event goes on the church calendar unless only My Calendar is showing. */
  const target = showChurch || !showMine ? 'church' : 'personal';

  // Deep link from global search → open the exact event's profile
  const deepLinked = useRef(false);
  useEffect(() => {
    if (deepLinked.current) return;
    if (location.state?.add) {
      setWizard({ date: iso(cursor) });
      deepLinked.current = true;
      return;
    }
    if (!events.length) return;
    const id = location.state?.openEvent;
    if (id) {
      const ev = events.find(e => e.id === id);
      if (ev) setProfile(ev);
      deepLinked.current = true;
    }
  }, [events, location.state]);

  // N-key shortcut
  useEffect(() => {
    const h = e => {
      if (e.key.toLowerCase() === 'n' && !wizard && !profile &&
          !/input|textarea|select/i.test(document.activeElement?.tagName || '')) {
        setWizard({ date: iso(cursor) });
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [wizard, profile, cursor]);

  /* The days on screen, for the category counts. */
  const range = useMemo(() => {
    if (view === 'Month') { const g = monthGrid(cursor); return [iso(g[0]), iso(g[g.length - 1])]; }
    if (view === 'Week') { const s = startOfWeek(cursor); return [iso(s), iso(addDays(s, 13))]; }
    return [iso(cursor), iso(cursor)];
  }, [view, cursor]);

  const onShownCalendars = useMemo(
    () => events.filter(ev => (onCalendar(ev) === 'church' ? showChurch : showMine)),
    [events, showChurch, showMine],
  );
  const shown = useMemo(() => onShownCalendars.filter(ev => !hiddenCats.has(catKey(ev))), [onShownCalendars, hiddenCats]);
  const counts = useMemo(() => {
    const n = {};
    for (const ev of onShownCalendars) {
      if ((ev.end_date || ev.start_date) < range[0] || ev.start_date > range[1]) continue;
      n[catKey(ev)] = (n[catKey(ev)] || 0) + 1;
    }
    return n;
  }, [onShownCalendars, range]);
  const shownOffs = showOff ? offs : [];

  const toggleCat = key => setHiddenCats(s => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  /* How far what shows is from the usual (church calendar and staff off, every category). */
  const changed = hiddenCats.size + (showChurch ? 0 : 1) + (showMine ? 1 : 0) + (showOff ? 0 : 1);
  function resetFilters() { setShowChurch(true); setShowMine(false); setShowOff(true); setHiddenCats(new Set()); }

  /* The week view is two weeks, so it moves two weeks at a time. */
  function shift(dir) {
    if (view === 'Month') setCursor(c => addMonths(c, dir));
    else if (view === 'Week') setCursor(c => addDays(c, dir * 14));
    else setCursor(c => addDays(c, dir));
  }

  /* The view on screen, as a sheet to print or save. */
  function openPrint() {
    setPreview(buildCalendarDoc({
      view, cursor, events: shown, offs: shownOffs, staff,
      calendarName: showChurch && showMine ? 'Church Calendar and My Calendar' : target === 'church' ? 'Church Calendar' : 'My Calendar',
    }));
  }

  /* Right-click an event → open/edit/delete without going through the profile. */
  const [menu, setMenu] = useState(null);        // { x, y, event }
  function openMenu(e, ev) {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, event: ev });
  }

  async function removeEvent(ev, mode) {
    const what = mode === 'single' ? `"${ev.title}"`
      : mode === 'future' ? `"${ev.title}" and every later occurrence`
      : `the entire "${ev.title}" series`;
    if (!(await confirmDialog({ message: `Delete ${what}? This cannot be undone.` }))) return;
    const { error } = await deleteEvent(ev, mode);
    if (error) return alertDialog(`Could not delete the event: ${error.message}`);
    load();
  }

  /* Template dropped on a day → create that event there. */
  async function dropTemplate(tpl, dateISO, hour) {
    const { error } = await saveEvent(templateToEvent(tpl, dateISO, target, hour));
    if (error) return alertDialog(`Could not add ${tpl.title}: ${error.message}`);
    load();
  }

  /* Desktop only: pop the calendar out into a small always-on-top window.
     The web app auto-updates but the native shell does not, so installs older
     than 1.2 reach this menu item without the command behind it. */
  async function openWidget() {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('open_calendar_widget');
    } catch (e) {
      // Always surface the underlying error: guessing at the cause from a
      // pattern match produced a dialog that told 1.2.0 users to install 1.2.0.
      const raw = String(e?.message || e || 'unknown error');
      let running = '';
      try {
        const { getVersion } = await import('@tauri-apps/api/app');
        running = await getVersion();
      } catch { /* version unavailable */ }
      alertDialog(`Could not open the calendar widget.\n\n${raw}`
        + (running ? `\n\nPillar ${running}` : ''));
    }
  }

  const TOOLS = [
    isDesktop() && { icon: P.grid, label: 'Open Calendar Widget', act: openWidget },
    { icon: P.location, label: 'Locations & Photos', act: () => setLocationsOpen(true) },
    { icon: P.planner, label: 'Service Planner',  act: () => alertDialog('Service Planner — coming soon.') },
    { icon: P.print,   label: 'Print / Export',   act: openPrint },
    { icon: P.settings, label: 'Calendar Settings', act: () => alertDialog('Calendar settings — coming soon.') },
  ];

  const wizardCalendar = wizard?.event ? onCalendar(wizard.event) : target;

  if (isMobile) {
    return (
      <>
        <CalendarMobile
          events={events.filter(ev => onCalendar(ev) === 'church')}
          onOpenEvent={ev => setProfile(ev)}
          onEditEvent={ev => setWizard({ event: ev, date: ev.start_date })}
          onAddEvent={dateIso => setWizard({ date: dateIso })}
          onChanged={load}
        />
        {wizard && (
          <EventWizard calendar={wizard.event ? wizardCalendar : 'church'} initialDate={wizard.date} event={wizard.event}
            onClose={() => setWizard(null)} onSaved={() => { setWizard(null); load(); }} />
        )}
        {profile && (
          <EventProfile event={profile}
            onClose={() => setProfile(null)}
            onEdit={ev => { setProfile(null); setWizard({ event: ev, date: ev.start_date }); }}
            onChanged={load} />
        )}
      </>
    );
  }

  return (
    <div className="cal-wrap">
      <TopNav />
      <div className="cal-scroll">
        <div className="cal-page">

          {/* ── One line (user, 2026-10-21: "everything on one line. Not two"): the title
                 and where you are on the left, everything else on the right ── */}
          <div className="cal-top">
            <div className="cal-top-l">
                <div className="cal-pop-wrap">
                  <button type="button" className="cal-title" onClick={() => setJumpOpen(o => !o)} aria-expanded={jumpOpen}
                    aria-label="Jump to a date">
                    <Heading view={view} cursor={cursor} />
                    <Icon d={P.chevron} size={26} className="cal-title-chev" />
                  </button>
                  {jumpOpen && (
                    <>
                      <div className="cal-tools-backdrop" onClick={() => setJumpOpen(false)} />
                      <div className="cal-pop cal-pop-left">
                        <MiniMonth cursor={cursor} view={view} onPick={d => { setCursor(d); setJumpOpen(false); }} />
                      </div>
                    </>
                  )}
                </div>
                <div className="cal-nav" role="group" aria-label="Move">
                  <button type="button" onClick={() => shift(-1)} aria-label={`Previous ${view === 'Week' ? 'two weeks' : view.toLowerCase()}`}><Icon d={P.chevL} size={20} /></button>
                  <button type="button" className="cal-nav-today" onClick={() => setCursor(new Date())}>Today</button>
                  <button type="button" onClick={() => shift(1)} aria-label={`Next ${view === 'Week' ? 'two weeks' : view.toLowerCase()}`}><Icon d={P.chevR} size={20} /></button>
                </div>
                <div className="cal-seg" role="group" aria-label="View">
                  {VIEWS.map(v => (
                    <button key={v} type="button" className={view === v ? 'on' : ''} aria-pressed={view === v} onClick={() => setView(v)}>{v}</button>
                  ))}
                </div>
            </div>

            <div className="cal-top-r">
              <div className="cal-pop-wrap">
                <button type="button" className={`cal-chip${filtersOpen ? ' open' : ''}`} onClick={() => setFiltersOpen(o => !o)} aria-expanded={filtersOpen}>
                  <Icon d={P.tune} size={17} />Filters{changed > 0 && <span className="cal-badge">{changed}</span>}
                </button>
                {filtersOpen && (
                  <>
                    <div className="cal-tools-backdrop" onClick={() => setFiltersOpen(false)} />
                    <div className="cal-pop cal-pop-right cal-pop-filters">
                      <fieldset className="cal-filter">
                        <legend>Calendars</legend>
                        <label><input type="checkbox" checked={showChurch} onChange={e => setShowChurch(e.target.checked)} />Church Calendar</label>
                        <label><input type="checkbox" checked={showMine} onChange={e => setShowMine(e.target.checked)} />My Calendar</label>
                        <label><input type="checkbox" checked={showOff} onChange={e => setShowOff(e.target.checked)} />Staff off</label>
                      </fieldset>
                      <fieldset className="cal-filter">
                        <legend>Categories</legend>
                        {CATEGORIES.map(c => (
                          <label key={c.key}>
                            <input type="checkbox" checked={!hiddenCats.has(c.key)} onChange={() => toggleCat(c.key)} />
                            <span className="cal-filter-dot" style={{ background: c.color }} />
                            <span className="cal-filter-name">{c.key}</span>
                            <span className="cal-filter-n">{counts[c.key] || ''}</span>
                          </label>
                        ))}
                      </fieldset>
                      {changed > 0 && <button type="button" className="cal-link" onClick={resetFilters}>Show the usual</button>}
                    </div>
                  </>
                )}
              </div>
              <button type="button" className="cal-chip" onClick={() => setOffForm({ date: iso(cursor) })} aria-label="Staff off" title="Staff off">
                <Icon d={P.person} size={16} /><span className="cal-chip-l">Staff off</span>
              </button>
              <button type="button" className={`cal-chip${dnd ? ' on' : ''}`} aria-pressed={dnd} onClick={() => setDnd(o => !o)} aria-label="Drag and drop" title="Drag and drop">
                <Icon d={P.grip} size={16} /><span className="cal-chip-l">Drag &amp; drop</span>
              </button>
              <div className="cal-pop-wrap">
                <button type="button" className={`cal-round${toolsOpen ? ' on' : ''}`} aria-label="Calendar tools" aria-expanded={toolsOpen}
                  onClick={() => setToolsOpen(o => !o)}>
                  <Icon d={P.more} size={20} />
                </button>
                {toolsOpen && (
                  <>
                    <div className="cal-tools-backdrop" onClick={() => setToolsOpen(false)} />
                    <div className="cal-tools-menu">
                      {TOOLS.filter(Boolean).map(t => (
                        <button key={t.label} onClick={() => { setToolsOpen(false); t.act(); }}>
                          <Icon d={t.icon} size={16} />{t.label}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
              <button type="button" className="cal-new" onClick={() => setWizard({ date: iso(cursor) })}>
                <Icon d={P.plus} size={18} />New event
              </button>
            </div>
          </div>

          {/* ── The calendar, and the templates when Drag & drop is on ── */}
          <div className={`cal-body${dnd ? ' dnd' : ''}`}>
            <main className="cal-main">
              {view === 'Month' && (
                <MonthView cursor={cursor} events={shown} onDay={d => setWizard({ date: iso(d) })} onMore={setDayList} onEvent={setProfile} onMenu={openMenu} />
              )}
              {view === 'Week' && (
                <TwoWeekView cursor={cursor} events={shown} offs={shownOffs} staff={staff}
                  onSlot={d => setWizard({ date: iso(d) })} onDayHead={d => { setCursor(d); setView('Day'); }}
                  onEvent={setProfile} onMenu={openMenu} onOff={entry => setOffForm({ entry })} />
              )}
              {view === 'Day' && (
                <HoursView days={[cursor]} events={shown} offs={shownOffs} staff={staff} hourPx={56} detailed
                  onSlot={d => setWizard({ date: iso(d) })}
                  onEvent={setProfile} onMenu={openMenu} onOff={entry => setOffForm({ entry })} />
              )}
            </main>
            <aside className="cal-dnd" aria-label="Drag and drop" inert={!dnd}>
              <div className="cal-dnd-inner">
                <div className="cal-dnd-top">
                  <span className="cal-dnd-title">Drag &amp; drop</span>
                  <button type="button" className="cal-round sm" onClick={() => setDnd(false)} aria-label="Close drag and drop"><Icon d={P.close} size={16} /></button>
                </div>
                <TemplatePalette onDrop={dropTemplate} />
              </div>
            </aside>
          </div>
        </div>
      </div>

      {menu && (
        <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)} items={[
          { icon: P.calendar, label: 'Open details', act: () => setProfile(menu.event) },
          { icon: P.edit,     label: 'Edit event',
            act: () => setWizard({ event: menu.event, date: menu.event.start_date }) },
          { icon: P.doc,      label: 'Add to my calendar', act: () => downloadICS(menu.event) },
          { icon: P.trash,    label: menu.event.series_id ? 'Delete this event' : 'Delete', danger: true,
            act: () => removeEvent(menu.event, 'single') },
          menu.event.series_id && { icon: P.trash, label: 'Delete this & future', danger: true,
            act: () => removeEvent(menu.event, 'future') },
          menu.event.series_id && { icon: P.trash, label: 'Delete entire series', danger: true,
            act: () => removeEvent(menu.event, 'series') },
        ]} />
      )}

      {dayList && (
        <DayList day={dayList} events={shown} offs={shownOffs} staff={staff}
          onClose={() => setDayList(null)} onEvent={setProfile} onMenu={openMenu}
          onOff={entry => setOffForm({ entry })}
          onAdd={() => { setWizard({ date: iso(dayList) }); setDayList(null); }} />
      )}
      {wizard && (
        <EventWizard calendar={wizardCalendar} initialDate={wizard.date} event={wizard.event}
          onClose={() => setWizard(null)} onSaved={() => { setWizard(null); load(); }} />
      )}
      {profile && (
        <EventProfile event={profile}
          onClose={() => setProfile(null)}
          onEdit={ev => { setProfile(null); setWizard({ event: ev, date: ev.start_date }); }}
          onChanged={load} />
      )}
      {offForm && (
        <StaffOffForm initialDate={offForm.date} entry={offForm.entry}
          onClose={() => setOffForm(null)} onSaved={() => { setOffForm(null); load(); }} />
      )}
      {preview && (
        <DocPreviewModal html={preview.html} filename={preview.filename} landscape={preview.landscape}
          title={`Calendar — ${preview.heading}`} onClose={() => setPreview(null)} />
      )}
      {/* Renaming a location rewrites the events that used it, so reload after. */}
      {locationsOpen && (
        <LocationsManager onClose={() => setLocationsOpen(false)} onChanged={load} />
      )}
    </div>
  );
}

/* "October 2026", "October 4 – 17", "Oct 18 – Oct 31", "Wednesday, October 21" — the last part in italic. */
function Heading({ view, cursor }) {
  if (view === 'Month') {
    return <>{cursor.toLocaleDateString('en-US', { month: 'long' })} <em>{cursor.getFullYear()}</em></>;
  }
  if (view === 'Day') {
    return <>{cursor.toLocaleDateString('en-US', { weekday: 'long' })}, <em>{cursor.toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}</em></>;
  }
  const a = startOfWeek(cursor), b = addDays(a, 13);
  if (a.getMonth() === b.getMonth()) {
    return <>{a.toLocaleDateString('en-US', { month: 'long' })} <em>{a.getDate()} – {b.getDate()}</em></>;
  }
  const md = d => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  return <>{md(a)} – <em>{md(b)}</em></>;
}

/*
 * The small month that opens from the title. It follows the calendar to a new
 * month and can be paged on its own; a day picked there moves the calendar to
 * it. The two weeks on screen are banded, the day on screen ringed.
 */
function MiniMonth({ cursor, view, onPick }) {
  const cursorMonth = iso(startOfMonth(cursor));
  const [month, setMonth] = useState(() => startOfMonth(cursor));
  useEffect(() => { setMonth(parseISO(cursorMonth)); }, [cursorMonth]);

  const grid = monthGrid(month);
  const days = grid.slice(0, grid.slice(35).some(d => d.getMonth() === month.getMonth()) ? 42 : 35);
  const wk0 = iso(startOfWeek(cursor)), wk6 = iso(addDays(startOfWeek(cursor), 13));

  return (
    <div className="cal-mini">
      <div className="cal-mini-top">
        <span>{monthLabel(month)}</span>
        <span className="cal-mini-nav">
          <button type="button" onClick={() => setMonth(m => addMonths(m, -1))} aria-label="Previous month"><Icon d={P.chevL} size={16} /></button>
          <button type="button" onClick={() => setMonth(m => addMonths(m, 1))} aria-label="Next month"><Icon d={P.chevR} size={16} /></button>
        </span>
      </div>
      <div className="cal-mini-grid">
        {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, i) => <span key={i} className="cal-mini-wd" aria-hidden="true">{d}</span>)}
        {days.map(d => {
          const k = iso(d);
          const band = view === 'Week' && k >= wk0 && k <= wk6;
          const cls = [
            'cal-mini-day',
            d.getMonth() !== month.getMonth() && 'out',
            band && 'band', band && d.getDay() === 0 && 'first', band && d.getDay() === 6 && 'last',
            isToday(d) && 'today',
            view === 'Day' && sameDay(d, cursor) && 'picked',
          ].filter(Boolean).join(' ');
          return (
            <button key={k} type="button" className={cls} onClick={() => onPick(d)} aria-label={longDate(d)}>
              <span>{d.getDate()}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* ── Month view (week-row spanning bars) ── */
function MonthView({ cursor, events, onDay, onMore, onEvent, onMenu }) {
  const grid = monthGrid(cursor);
  const curMonth = cursor.getMonth();
  /* Six rows only when the month needs them. */
  const weeks = Array.from({ length: 6 }, (_, i) => grid.slice(i * 7, i * 7 + 7))
    .filter(w => w.some(d => d.getMonth() === curMonth));

  return (
    <div className="cal-card mv">
      <div className="mv-weekdays">
        {WEEKDAYS.map(d => <div key={d} className="mv-weekday">{d}</div>)}
      </div>
      {weeks.map((week, wi) => <MonthWeek key={iso(week[0])} row={wi} week={week} events={events} curMonth={curMonth} onDay={onDay} onMore={onMore} onEvent={onEvent} onMenu={onMenu} />)}
    </div>
  );
}

function MonthWeek({ row, week, events, curMonth, onDay, onMore, onEvent, onMenu }) {
  const weekStart = week[0], weekEnd = week[6];
  const wsISO = iso(weekStart), weISO = iso(weekEnd);

  // events intersecting this week → segments with lane assignment
  const segs = [];
  events.forEach(ev => {
    const s = ev.start_date, e = ev.end_date || ev.start_date;
    if (e < wsISO || s > weISO) return;
    const segStart = s < wsISO ? weekStart : parseISO(s);
    const segEnd   = e > weISO ? weekEnd : parseISO(e);
    const col = Math.round((segStart - weekStart) / 864e5);
    const span = Math.round((segEnd - segStart) / 864e5) + 1;
    segs.push({ ev, col, span, key: ev.id });
  });
  // greedy lane packing, earliest first within a day
  const lanes = [];
  segs.sort((a, b) => a.col - b.col || b.span - a.span || (a.ev.start_time || '').localeCompare(b.ev.start_time || ''));
  segs.forEach(seg => {
    let lane = lanes.findIndex(l => l.every(x => seg.col >= x.col + x.span || seg.col + seg.span <= x.col));
    if (lane === -1) { lane = lanes.length; lanes.push([]); }
    lanes[lane].push(seg); seg.lane = lane;
  });
  const MAX_LANES = 3;
  /* What doesn't fit, counted per day: each day says "+2 more" under itself,
     and a click on it (or on the day) lists the whole day instead of starting
     a new event (user, 2026-10-21). */
  const hiddenOn = week.map((_, c) => segs.filter(x => x.lane >= MAX_LANES && c >= x.col && c < x.col + x.span).length);

  return (
    <div className="mw">
      <div className="mw-days">
        {week.map(d => (
          <div key={iso(d)} data-drop-date={iso(d)}
            className={`mw-day${d.getMonth() === curMonth ? '' : ' out'}${isToday(d) ? ' today' : ''}`}
            onClick={() => (hiddenOn[week.indexOf(d)] ? onMore(d) : onDay(d))}>
            <span className="mw-num">{d.getDate()}</span>
          </div>
        ))}
      </div>
      <div className="mw-bars">
        {segs.filter(s => s.lane < MAX_LANES).map(seg => (
          <button key={seg.key} className="mw-bar"
            style={{
              gridColumn: `${seg.col + 1} / span ${seg.span}`,
              gridRow: seg.lane + 1,
              '--cc': catColor(seg.ev.category),
              '--d': `${160 + row * 50 + seg.col * 25}ms`,
            }}
            onClick={e => { e.stopPropagation(); onEvent(seg.ev); }}
            onContextMenu={e => onMenu(e, seg.ev)}>
            {seg.ev.start_time && <span className="mw-bar-time">{fmtTime(seg.ev.start_time).replace(':00', '')}</span>}
            <span className="mw-bar-title">{seg.ev.title}</span>
          </button>
        ))}
        {hiddenOn.map((n, c) => n > 0 && (
          <button key={c} type="button" className="mw-more" style={{ gridColumn: c + 1, gridRow: MAX_LANES + 1 }}
            onClick={e => { e.stopPropagation(); onMore(week[c]); }}>
            +{n} more
          </button>
        ))}
      </div>
    </div>
  );
}

/*
 * Lays out one day's timed events side by side where they overlap: each gets a
 * lane, and every event in a run of overlaps shares that run's lane count.
 */
function layoutDay(list) {
  const items = list.map(ev => {
    const s = toMin(ev.start_time);
    const e = ev.end_time ? toMin(ev.end_time) : s + 60;
    return { ev, s, e: Math.max(e, s + 20), lane: 0, cols: 1 };
  }).sort((a, b) => a.s - b.s || b.e - a.e);
  let run = [], runEnd = -Infinity, laneEnds = [];
  const close = () => { run.forEach(x => { x.cols = laneEnds.length; }); run = []; laneEnds = []; };
  for (const it of items) {
    if (it.s >= runEnd) { close(); runEnd = -Infinity; }
    let lane = laneEnds.findIndex(end => end <= it.s);
    if (lane === -1) { lane = laneEnds.length; laneEnds.push(it.e); } else laneEnds[lane] = it.e;
    it.lane = lane;
    run.push(it);
    runEnd = Math.max(runEnd, it.e);
  }
  close();
  return items;
}

/* Minutes past midnight, ticking once a minute, for the line across today. */
function useNow() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 60000); return () => clearInterval(t); }, []);
  return now;
}

/*
 * Everything on one day, listed in full — what opens from "+3 more" in Month
 * (user, 2026-10-21: "make sure to list all those events instead of an input
 * card"). All-day things first, then by time; who is off at the top. A new
 * event for the day is one button away.
 */
function DayList({ day, events, offs, staff, onClose, onEvent, onMenu, onOff, onAdd }) {
  useEffect(() => {
    const esc = e => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);
  const d = iso(day);
  const list = events.filter(ev => coversDay(ev, d))
    .sort((a, b) => (a.start_time ? 1 : 0) - (b.start_time ? 1 : 0) || (a.start_time || '').localeCompare(b.start_time || ''));
  const away = offOnDay(offs, day);
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal sheet sf dl" role="dialog" aria-label={longDate(day)} onClick={e => e.stopPropagation()}>
        <div className="modal-head">
          <h2>{day.toLocaleDateString('en-US', { weekday: 'long' })}, <em>{day.toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}</em></h2>
          <button type="button" className="modal-x" onClick={onClose} aria-label="Close"><Icon d={P.close} size={20} /></button>
        </div>
        <div className="modal-body">
          <p className="dl-count">{list.length} {list.length === 1 ? 'event' : 'events'}</p>
          {away.length > 0 && (
            <div className="dl-away">
              {away.map(r => (
                <button key={r.id} type="button" className="dl-off" onClick={() => onOff(r)}>
                  <Icon d={P.person} size={14} />{offLabel(r, staff)}
                </button>
              ))}
            </div>
          )}
          <div className="dl-list">
            {list.map(ev => (
              <button key={ev.id} type="button" className="dl-ev" style={{ '--cc': catColor(ev.category) }}
                onClick={() => onEvent(ev)} onContextMenu={e => onMenu(e, ev)}>
                <span className="dl-time">{ev.start_time ? timeSpan(ev.start_time, ev.end_time) : 'All day'}</span>
                <span className="dl-main">
                  <span className="dl-title">{ev.title}</span>
                  {ev.location && <span className="dl-loc">{ev.location}</span>}
                </span>
                <span className="dl-cat">{ev.category}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="modal-foot">
          <button type="button" className="btn-ghost" onClick={onClose}>Close</button>
          <button type="button" className="btn-primary" onClick={onAdd}>New event this day</button>
        </div>
      </div>
    </div>
  );
}

const isBarEvent = ev => !ev.start_time || (ev.end_date && ev.end_date > ev.start_date);
const coversDay = (ev, d) => ev.start_date <= d && d <= (ev.end_date || ev.start_date);

/*
 * The things that last all day across a run of days — all-day and multi-day
 * events, then who is off — each placed over the days it covers, in lanes so
 * none overlap.
 */
function placeBars(days, events, offs, staff) {
  const first = iso(days[0]), last = iso(days[days.length - 1]);
  const inRange = (s, e) => !((e || s) < first || s > last);
  const bars = [];
  for (const ev of events) {
    if (!isBarEvent(ev) || !inRange(ev.start_date, ev.end_date)) continue;
    bars.push({ key: ev.id, s: ev.start_date, e: ev.end_date || ev.start_date, label: ev.title, ev });
  }
  for (const r of offs) {
    if (!r.start_date || !inRange(r.start_date, r.end_date)) continue;
    bars.push({ key: `off-${r.id}`, s: r.start_date, e: r.end_date || r.start_date, label: offLabel(r, staff), off: r });
  }
  const lanes = [];
  const placed = bars.map(b => {
    const col = days.findIndex(d => iso(d) >= b.s);
    const end = days.reduce((acc, d, i) => (iso(d) <= b.e ? i : acc), 0);
    return { ...b, col: Math.max(col, 0), span: end - Math.max(col, 0) + 1 };
  }).sort((a, b) => a.col - b.col || b.span - a.span);
  placed.forEach(b => {
    let lane = lanes.findIndex(l => l.every(x => b.col >= x.col + x.span || b.col + b.span <= x.col));
    if (lane === -1) { lane = lanes.length; lanes.push([]); }
    lanes[lane].push(b); b.lane = lane;
  });
  return placed;
}

function Bars({ placed, cols, onEvent, onMenu, onOff, delay = 160 }) {
  return placed.map(b => (
    <button key={b.key} type="button" className={`hv-bar${b.off ? ' off' : ''}`}
      style={{ gridColumn: `${b.col + 1} / span ${b.span}`, gridRow: b.lane + 1, '--cc': b.ev ? catColor(b.ev.category) : undefined, '--d': `${delay + (b.col % cols) * 45}ms` }}
      title={b.off?.reason || undefined}
      onClick={e => { e.stopPropagation(); if (b.off) onOff(b.off); else onEvent(b.ev); }}
      onContextMenu={b.ev ? e => onMenu(e, b.ev) : undefined}>
      {b.off && <Icon d={P.person} size={14} />}
      <span>{b.label}</span>
    </button>
  ));
}

/*
 * Week: two weeks, one above the other, as before (user, 2026-10-21: "make
 * sure to show our two week view like we had before"). Each day lists its
 * events in time order; what lasts all day, and who is off, runs across the
 * top of its week. The month is named on the first day shown and wherever it
 * changes. A day's number opens that day; the space below it adds an event.
 */
function TwoWeekView({ cursor, events, offs, staff, onSlot, onDayHead, onEvent, onMenu, onOff }) {
  const weeks = twoWeeks(cursor);
  return (
    <div className="cal-card tw">
      <div className="tw-inner">
        <div className="tw-row tw-wds">
          {WEEKDAYS.map(d => <span key={d} className="tw-wd">{d}</span>)}
        </div>
        {weeks.map((days, wi) => {
          const placed = placeBars(days, events, offs, staff);
          return (
            <div key={iso(days[0])} className="tw-week">
              <div className="tw-row">
                {days.map((d, di) => (
                  <div key={iso(d)} className={`tw-cell tw-head${isToday(d) ? ' today' : ''}`}>
                    <button type="button" className="tw-num" onClick={() => onDayHead(d)} aria-label={`Open ${longDate(d)}`}>{d.getDate()}</button>
                    {((wi === 0 && di === 0) || d.getDate() === 1) && (
                      <span className="tw-month">{d.toLocaleDateString('en-US', { month: 'short' })}</span>
                    )}
                  </div>
                ))}
              </div>
              {placed.length > 0 && (
                <div className="tw-row tw-bars">
                  <div className="tw-bar-grid">
                    <Bars placed={placed} cols={7} onEvent={onEvent} onMenu={onMenu} onOff={onOff} delay={160 + wi * 120} />
                  </div>
                </div>
              )}
              <div className="tw-row tw-grow">
                {days.map((d, di) => {
                  const list = events.filter(ev => !isBarEvent(ev) && coversDay(ev, iso(d)))
                    .sort((a, b) => (a.start_time || '').localeCompare(b.start_time || ''));
                  return (
                    <div key={iso(d)} className={`tw-cell tw-day${isToday(d) ? ' today' : ''}`} data-drop-date={iso(d)} onClick={() => onSlot(d)}>
                      {list.map((ev, k) => (
                        <button key={ev.id} type="button" className="tw-ev"
                          style={{ '--cc': catColor(ev.category), '--d': `${200 + wi * 120 + di * 35 + k * 25}ms` }}
                          onClick={e => { e.stopPropagation(); onEvent(ev); }}
                          onContextMenu={e => onMenu(e, ev)}>
                          <span className="tw-ev-time">{timeSpan(ev.start_time, ev.end_time)}</span>
                          <span className="tw-ev-title">{ev.title}</span>
                        </button>
                      ))}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/*
 * Week and Day: the days as columns of hours. Across the top, the things that
 * last all day — all-day and multi-day events, and who is off — as bars over
 * the days they cover. The hours run 7 AM to 9 PM, wider when something falls
 * outside them.
 */
function HoursView({ days, events, offs, staff, hourPx, detailed = false, onSlot, onDayHead, onEvent, onMenu, onOff }) {
  const now = useNow();

  const placed = placeBars(days, events, offs, staff);

  /* Timed events per day, and the hours they need. */
  const perDay = days.map(d => layoutDay(events.filter(ev => !isBarEvent(ev) && coversDay(ev, iso(d)))));
  const all = perDay.flat();
  const startH = Math.max(0, Math.min(7, ...all.map(x => Math.floor(x.s / 60))));
  const endH = Math.min(24, Math.max(21, ...all.map(x => Math.ceil(x.e / 60))));
  const hours = Array.from({ length: endH - startH }, (_, i) => startH + i);
  const y = m => ((m - startH * 60) / 60) * hourPx;
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const cols = `56px repeat(${days.length}, minmax(0, 1fr))`;

  return (
    <div className={`cal-card hv${days.length === 1 ? ' one' : ''}`}>
      <div className="hv-inner">
        {days.length > 1 && (
          <div className="hv-heads" style={{ gridTemplateColumns: cols }}>
            <span />
            {days.map(d => (
              <button key={iso(d)} type="button" className={`hv-head${isToday(d) ? ' today' : ''}`}
                onClick={() => onDayHead?.(d)} aria-label={`Open ${longDate(d)}`}>
                <span className="hv-wd">{WEEKDAYS[d.getDay()]}</span>
                <span className="hv-num">{d.getDate()}</span>
              </button>
            ))}
          </div>
        )}

        {placed.length > 0 && (
          <div className="hv-allday" style={{ gridTemplateColumns: cols }}>
            <span className="hv-allday-l">All day</span>
            <div className="hv-bars" style={{ gridColumn: `2 / span ${days.length}`, gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}>
              <Bars placed={placed} cols={days.length} onEvent={onEvent} onMenu={onMenu} onOff={onOff} />
            </div>
          </div>
        )}

        <div className="hv-grid" style={{ gridTemplateColumns: cols }}>
          <div className="hv-hours" aria-hidden="true">
            {hours.map(h => (
              <span key={h} style={{ height: hourPx }}>{h === 0 ? '' : `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`}</span>
            ))}
          </div>
          {days.map((d, di) => (
            <div key={iso(d)} className={`hv-col${isToday(d) ? ' today' : ''}`} data-drop-date={iso(d)}
              style={{ height: hours.length * hourPx, '--hour': `${hourPx}px` }}>
              {hours.map(h => (
                <div key={h} className="hv-slot" style={{ height: hourPx }} data-drop-date={iso(d)} data-drop-hour={h}
                  onClick={() => onSlot(d)} />
              ))}
              {perDay[di].map(({ ev, s, e, lane, cols: n }, k) => {
                const h = Math.max(y(e) - y(s) - 3, 22);
                return (
                  <button key={ev.id} type="button" className={`hv-ev${n > 1 ? ' tight' : ''}`}
                    style={{
                      top: y(s) + 1, height: h,
                      left: `calc(${(lane / n) * 100}% + 3px)`, width: `calc(${100 / n}% - 6px)`,
                      '--cc': catColor(ev.category),
                      '--d': `${200 + di * 45 + k * 30}ms`,
                    }}
                    onClick={ev2 => { ev2.stopPropagation(); onEvent(ev); }}
                    onContextMenu={e2 => onMenu(e2, ev)}>
                    <span className="hv-ev-title">{ev.title}</span>
                    {h >= 40 && (
                      <span className="hv-ev-time">
                        {timeSpan(ev.start_time, ev.end_time)}
                        {detailed && ev.location ? ` · ${ev.location}` : ''}
                      </span>
                    )}
                  </button>
                );
              })}
              {isToday(d) && nowMin >= startH * 60 && nowMin <= endH * 60 && (
                <span className="hv-now" style={{ top: y(nowMin) }} aria-hidden="true" />
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
