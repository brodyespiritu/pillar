import { alertDialog, confirmDialog } from "../../lib/dialog";
import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import TopNav from '../../components/TopNav';
import { P, Icon } from '../../lib/icons';
import {
  fetchEvents, CATEGORIES, catColor, monthGrid, monthLabel, dayLabel,
  WEEKDAYS, addMonths, addDays, iso, parseISO, sameDay, isToday,
  eventCoversDay, fmtTime, upcomingEvents, saveEvent, deleteEvent, downloadICS,
} from '../../lib/calendar';
import { templateToEvent } from '../../lib/eventTemplates';
import { isDesktop } from '../../lib/email';
import { useIsMobile } from '../../lib/useIsMobile';
import { fetchStaff } from '../../lib/admin';
import { fetchStaffOff, offOnDay, offLabel, twoWeeks, twoWeekLabel } from '../../lib/staffOff';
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

const VIEWS = ['Month', 'Week', 'Day'];

export default function CalendarPage() {
  const location = useLocation();
  const isMobile = useIsMobile();
  const [calendar, setCalendar] = useState('church'); // church | personal
  const [events, setEvents]     = useState([]);
  const [view, setView]         = useState('Month');
  const [cursor, setCursor]     = useState(() => location.state?.date ? parseISO(location.state.date) : new Date());
  const [wizard, setWizard]     = useState(null);      // { date } | { event }
  const [profile, setProfile]   = useState(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [locationsOpen, setLocationsOpen] = useState(false);
  /* Staff off: the entries, the staff list their names are read against, and
     the form ({ date } to add, { entry } to edit). Shared by both calendars —
     a person away is away from the church calendar and their own alike. */
  const [offs, setOffs]         = useState([]);
  const [staff, setStaff]       = useState([]);
  const [offForm, setOffForm]   = useState(null);
  const [preview, setPreview]   = useState(null);      // the printed sheet

  const load = useCallback(async () => {
    const [evs, away] = await Promise.all([fetchEvents(calendar), fetchStaffOff()]);
    setEvents(evs);
    setOffs(away);
  }, [calendar]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { fetchStaff().then(rows => setStaff(rows.filter(s => s.active !== false))); }, []);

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

  const upcoming = useMemo(() => upcomingEvents(events), [events]);
  const next = upcoming[0];

  /* The week view is two weeks, so it moves two weeks at a time. */
  function shift(dir) {
    if (view === 'Month') setCursor(c => addMonths(c, dir));
    else if (view === 'Week') setCursor(c => addDays(c, dir * 14));
    else setCursor(c => addDays(c, dir));
  }
  const heading = view === 'Month' ? monthLabel(cursor)
    : view === 'Week' ? twoWeekLabel(cursor)
    : dayLabel(cursor);

  /* The view on screen, as a sheet to print or save. */
  function openPrint() {
    setPreview(buildCalendarDoc({
      view, cursor, events, offs, staff,
      calendarName: calendar === 'church' ? 'Church Calendar' : 'My Calendar',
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
    const { error } = await saveEvent(templateToEvent(tpl, dateISO, calendar, hour));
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
    { icon: P.clock,   label: 'Staff Off',        act: () => setOffForm({ date: iso(cursor) }) },
    { icon: P.print,   label: 'Print / Export',   act: openPrint },
    { icon: P.settings, label: 'Calendar Settings', act: () => alertDialog('Calendar settings — coming soon.') },
  ];

  if (isMobile) {
    return (
      <>
        <CalendarMobile
          events={events}
          onOpenEvent={ev => setProfile(ev)}
          onEditEvent={ev => setWizard({ event: ev, date: ev.start_date })}
          onAddEvent={dateIso => setWizard({ date: dateIso })}
          onChanged={load}
        />
        {wizard && (
          <EventWizard calendar={calendar} initialDate={wizard.date} event={wizard.event}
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
      <TopNav onNewClick={() => setWizard({ date: iso(cursor) })} />

      {/* Toolbar */}
      <div className="cal-toolbar">
        <div className="cal-switch">
          <button className={calendar === 'church' ? 'on' : ''} onClick={() => setCalendar('church')}>Church Calendar</button>
          <button className={calendar === 'personal' ? 'on' : ''} onClick={() => setCalendar('personal')}>My Calendar</button>
        </div>

        <div className="cal-nav">
          <button onClick={() => shift(-1)}><Icon d={P.chevL} size={20} /></button>
          <button className="cal-today" onClick={() => setCursor(new Date())}>Today</button>
          <button onClick={() => shift(1)}><Icon d={P.chevR} size={20} /></button>
          <span className="cal-heading">{heading}</span>
        </div>

        <div className="cal-toolbar-right">
          <div className="cal-seg">
            {VIEWS.map(v => (
              <button key={v} className={view === v ? 'on' : ''} onClick={() => setView(v)}>{v}</button>
            ))}
          </div>
          <button className="cal-new" onClick={() => setWizard({ date: iso(cursor) })}>
            <Icon d={P.plus} size={15} />New Event
          </button>
          <button className="cal-off" onClick={() => setOffForm({ date: iso(cursor) })}>
            <Icon d={P.person} size={15} />Staff off
          </button>

          <div className="cal-tools">
            <button className={`cal-gear ${toolsOpen ? 'on' : ''}`} title="Tools & settings" onClick={() => setToolsOpen(o => !o)}>
              <Icon d={P.settings} size={19} />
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
        </div>
      </div>

      <div className="cal-body">
        {/* Main calendar */}
        <main className="cal-main">
          {view === 'Month' && <MonthView cursor={cursor} events={events} onDay={d => setWizard({ date: iso(d) })} onEvent={setProfile} onMenu={openMenu} />}
          {view === 'Week'  && <WeekView cursor={cursor} events={events} offs={offs} staff={staff} onSlot={(d) => setWizard({ date: iso(d) })} onEvent={setProfile} onMenu={openMenu} onOff={entry => setOffForm({ entry })} />}
          {view === 'Day'   && <DayView cursor={cursor} events={events} offs={offs} staff={staff} onSlot={() => setWizard({ date: iso(cursor) })} onEvent={setProfile} onMenu={openMenu} onOff={entry => setOffForm({ entry })} />}
        </main>

        {/* Upcoming sidebar */}
        <aside className="cal-upcoming">
          <p className="cal-up-label">Up Next</p>
          {next ? (
            <button className="cal-next" style={{ '--cc': catColor(next.category) }} onClick={() => setProfile(next)}>
              <span className="cal-next-time">{next.start_time ? fmtTime(next.start_time) : 'All day'}</span>
              <span className="cal-next-title">{next.title}</span>
              <span className="cal-next-date">{parseISO(next.start_date).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}</span>
              {next.location && <span className="cal-next-loc"><Icon d={P.location} size={13} />{next.location}</span>}
            </button>
          ) : (
            <div className="cal-next-empty">No upcoming events</div>
          )}

          <TemplatePalette onDrop={dropTemplate} />

          <p className="cal-up-label">Upcoming</p>
          <div className="cal-up-list">
            {upcoming.slice(1).map(e => (
              <button key={e.id} className="cal-up-item" onClick={() => setProfile(e)}>
                <span className="cal-up-dot" style={{ background: catColor(e.category) }} />
                <div className="cal-up-info">
                  <span className="cal-up-title">{e.title}</span>
                  <span className="cal-up-meta">
                    {parseISO(e.start_date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                    {e.start_time ? ` · ${fmtTime(e.start_time)}` : ''}
                  </span>
                </div>
              </button>
            ))}
            {upcoming.length <= 1 && <p className="cal-up-none">Nothing else scheduled.</p>}
          </div>
        </aside>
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

      {wizard && (
        <EventWizard calendar={calendar} initialDate={wizard.date} event={wizard.event}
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

/* ── Month view (week-row spanning bars) ── */
function MonthView({ cursor, events, onDay, onEvent, onMenu }) {
  const grid = monthGrid(cursor);
  const weeks = Array.from({ length: 6 }, (_, i) => grid.slice(i * 7, i * 7 + 7));
  const curMonth = cursor.getMonth();

  return (
    <div className="mv">
      <div className="mv-weekdays">
        {WEEKDAYS.map(d => <div key={d} className="mv-weekday">{d}</div>)}
      </div>
      <div className="mv-weeks">
        {weeks.map((week, wi) => <MonthWeek key={wi} week={week} events={events} curMonth={curMonth} onDay={onDay} onEvent={onEvent} onMenu={onMenu} />)}
      </div>
    </div>
  );
}

function MonthWeek({ week, events, curMonth, onDay, onEvent, onMenu }) {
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
  // greedy lane packing
  const lanes = [];
  segs.sort((a, b) => a.col - b.col || b.span - a.span);
  segs.forEach(seg => {
    let lane = lanes.findIndex(l => l.every(x => seg.col >= x.col + x.span || seg.col + seg.span <= x.col));
    if (lane === -1) { lane = lanes.length; lanes.push([]); }
    lanes[lane].push(seg); seg.lane = lane;
  });
  const MAX_LANES = 3;

  return (
    <div className="mw">
      <div className="mw-days">
        {week.map(d => (
          <div key={iso(d)} data-drop-date={iso(d)}
            className={`mw-day ${d.getMonth() === curMonth ? '' : 'out'}`} onClick={() => onDay(d)}>
            <span className={`mw-num ${isToday(d) ? 'today' : ''}`}>{d.getDate()}</span>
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
            }}
            onClick={e => { e.stopPropagation(); onEvent(seg.ev); }}
            onContextMenu={e => onMenu(e, seg.ev)}>
            {seg.ev.start_time && <span className="mw-bar-dot" />}
            <span className="mw-bar-title">{seg.ev.title}</span>
          </button>
        ))}
        {lanes.length > MAX_LANES && (
          <div className="mw-more" style={{ gridColumn: '1 / span 7', gridRow: MAX_LANES + 1 }}>
            +{lanes.slice(MAX_LANES).flat().length} more
          </div>
        )}
      </div>
    </div>
  );
}

/* ── Week view: two weeks, one above the other ── */
function WeekView({ cursor, events, offs, staff, onSlot, onEvent, onMenu, onOff }) {
  return (
    <div className="wv">
      {twoWeeks(cursor).map((days, wi) => (
        <div key={iso(days[0])} className="wv-week">
          {days.map((d, di) => {
            const dayEvents = events.filter(ev => eventCoversDay(ev, d))
              .sort((a, b) => (a.start_time || '').localeCompare(b.start_time || ''));
            return (
              <div key={iso(d)} className="wv-col" data-drop-date={iso(d)} onClick={() => onSlot(d)}>
                <div className={`wv-head ${isToday(d) ? 'today' : ''}`}>
                  <span className="wv-dow">{WEEKDAYS[d.getDay()]}</span>
                  <span className="wv-num">{d.getDate()}</span>
                  {/* The month, on the first day shown and wherever it changes:
                      fourteen bare numbers can span three. */}
                  {((wi === 0 && di === 0) || d.getDate() === 1) && (
                    <span className="wv-month">{d.toLocaleDateString('en-US', { month: 'short' })}</span>
                  )}
                </div>
                <div className="wv-events">
                  {dayEvents.map(ev => (
                    <button key={ev.id} className="wv-event" style={{ '--cc': catColor(ev.category) }}
                      onClick={e => { e.stopPropagation(); onEvent(ev); }}
                      onContextMenu={e => onMenu(e, ev)}>
                      {ev.start_time && <span className="wv-event-time">{fmtTime(ev.start_time)}</span>}
                      <span className="wv-event-title">{ev.title}</span>
                    </button>
                  ))}
                </div>
                <StaffOffLines offs={offs} day={d} staff={staff} onOff={onOff} />
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/* Who is off that day, at the foot of it, in grey: a note, not an event. */
function StaffOffLines({ offs, day, staff, onOff, className = 'wv-off' }) {
  const list = offOnDay(offs, day);
  if (!list.length) return null;
  return (
    <div className={className}>
      {list.map(r => (
        <button key={r.id} className="wv-off-item" title={r.reason || 'Edit'}
          aria-label={r.reason ? `${offLabel(r, staff)}: ${r.reason}` : offLabel(r, staff)}
          onClick={e => { e.stopPropagation(); onOff(r); }}>
          {offLabel(r, staff)}
        </button>
      ))}
    </div>
  );
}

/* ── Day view (vertical hours) ── */
function DayView({ cursor, events, offs, staff, onSlot, onEvent, onMenu, onOff }) {
  const hours = Array.from({ length: 17 }, (_, i) => i + 6); // 6am–10pm
  const dayEvents = events.filter(ev => eventCoversDay(ev, cursor));
  const timed = dayEvents.filter(e => e.start_time);
  const allDay = dayEvents.filter(e => !e.start_time);

  return (
    <div className="dv">
      {allDay.length > 0 && (
        <div className="dv-allday">
          <span className="dv-allday-label">All day</span>
          <div className="dv-allday-events">
            {allDay.map(ev => (
              <button key={ev.id} className="dv-allday-ev" style={{ '--cc': catColor(ev.category) }}
                onClick={() => onEvent(ev)} onContextMenu={e => onMenu(e, ev)}>{ev.title}</button>
            ))}
          </div>
        </div>
      )}
      <div className="dv-grid">
        {hours.map(h => {
          const hourEvents = timed.filter(e => Number(e.start_time.split(':')[0]) === h);
          return (
            <div key={h} className="dv-hour" data-drop-date={iso(cursor)} data-drop-hour={h} onClick={onSlot}>
              <span className="dv-time">{h % 12 || 12}{h < 12 ? 'am' : 'pm'}</span>
              <div className="dv-slot">
                {hourEvents.map(ev => (
                  <button key={ev.id} className="dv-event" style={{ '--cc': catColor(ev.category) }}
                    onClick={e => { e.stopPropagation(); onEvent(ev); }}
                    onContextMenu={e => onMenu(e, ev)}>
                    <span className="dv-event-time">{fmtTime(ev.start_time)}{ev.end_time ? ` – ${fmtTime(ev.end_time)}` : ''}</span>
                    <span className="dv-event-title">{ev.title}</span>
                    {ev.location && <span className="dv-event-loc">{ev.location}</span>}
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      <StaffOffLines offs={offs} day={cursor} staff={staff} onOff={onOff} className="dv-off" />
    </div>
  );
}
