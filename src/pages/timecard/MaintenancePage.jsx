import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { P, Icon } from '../../lib/icons';
import { useAuth } from '../../context/AuthContext';
import { alertDialog } from '../../lib/dialog';
import { tapConfirm, tapFailed } from '../../lib/haptics';
import { iso, addDays, startOfWeek, startOfMonth, addMonths, monthLabel, monthGrid, WEEKDAYS } from '../../lib/calendar';
import { fetchEntries, fetchOpen, clockIn, clockOut, minutesOf, fmtMinutes, fmtClock } from '../../lib/timecards';
import { useCountUp } from '../../lib/useCountUp';
import { isMaintenance } from '../../lib/admin';
import './Maintenance.css';

/*
 * Pillar for the maintenance team (user, 2026-10-21: "For our maintenance
 * team, just show a clock in/out button, their timecard, and their previous
 * hours worked in a month view"). Someone in the Maintenance department opens
 * Pillar to this and nothing else (App.jsx):
 *
 *   - Clock in / Clock out, one large button — navy with the shift's time
 *     running while they are on the clock;
 *   - their timecard: this week, day by day, each shift and the day's hours;
 *   - their hours by month: a month of days, each with its hours, the month's
 *     total, back through earlier months. A day shows its shifts.
 *
 * Anyone else can open it as /timeclock, from their profile; for them the
 * corner button is Done, back to Pillar, rather than Sign out.
 */
const clockTime = d => new Date(d).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
/* "8:00–11:30 AM", "8:00 AM–12:15 PM": the AM or PM once when both ends share it. */
const spanOf = (a, b) => {
  const A = clockTime(a), B = clockTime(b);
  const [ta, pa] = A.split(' '), [tb, pb] = B.split(' ');
  return pa === pb ? `${ta}–${tb} ${pb}` : `${A}–${B}`;
};
const hoursOf = m => Math.round((m || 0) / 15) / 4;          // quarter hours: 4.25
const hoursText = m => String(hoursOf(m));

function useNow(ms = 15000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}

/* Minutes per day (by the day each shift began), and the shifts of each. */
function byDay(entries, now) {
  const out = {};
  for (const e of entries) {
    const d = iso(new Date(e.clock_in));
    const day = (out[d] ||= { minutes: 0, shifts: [] });
    day.minutes += minutesOf(e, now);
    day.shifts.push(e);
  }
  return out;
}

export default function MaintenancePage() {
  const { profile, signOut } = useAuth();
  const navigate = useNavigate();
  const onlyThis = isMaintenance(profile);   // the maintenance team: this is all of Pillar
  const now = useNow();
  const [open, setOpen] = useState(null);          // my shift on the clock, if any
  const [week, setWeek] = useState([]);
  const [month, setMonth] = useState(() => startOfMonth(new Date()));
  const [monthRows, setMonthRows] = useState([]);
  const [picked, setPicked] = useState(null);       // a day in the month, iso
  const [busy, setBusy] = useState(false);
  const [missing, setMissing] = useState(false);

  const weekStart = useMemo(() => startOfWeek(new Date()), []);
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)), [weekStart]);
  const grid = useMemo(() => {
    const g = monthGrid(month);
    while (g.length > 28 && g.slice(-7).every(d => d.getMonth() !== month.getMonth())) g.splice(-7);
    return g;
  }, [month]);

  const loadNow = useCallback(async () => {
    const [w, o] = await Promise.all([fetchEntries(weekStart, addDays(weekStart, 7)), fetchOpen()]);
    setMissing(w.missing);
    setWeek(w.rows.filter(e => e.staff_id === profile?.id));
    setOpen(o.find(e => e.staff_id === profile?.id) || null);
  }, [weekStart, profile?.id]);
  const loadMonth = useCallback(async () => {
    const { rows } = await fetchEntries(grid[0], addDays(grid[grid.length - 1], 1));
    setMonthRows(rows.filter(e => e.staff_id === profile?.id));
  }, [grid, profile?.id]);
  useEffect(() => { loadNow(); }, [loadNow]);
  useEffect(() => { loadMonth(); }, [loadMonth]);

  const weekDays = useMemo(() => byDay(week, now), [week, now]);
  const monthDays = useMemo(() => byDay(monthRows, now), [monthRows, now]);
  const today = iso(now);
  const todayMin = weekDays[today]?.minutes || 0;
  const weekMin = Object.values(weekDays).reduce((n, d) => n + d.minutes, 0);
  const monthMin = Object.entries(monthDays)
    .filter(([d]) => d.slice(0, 7) === iso(month).slice(0, 7)).reduce((n, [, d]) => n + d.minutes, 0);
  const shownMonth = useCountUp(hoursOf(monthMin));
  const thisMonth = iso(month).slice(0, 7) === today.slice(0, 7);

  async function punch() {
    setBusy(true);
    const { error } = open ? await clockOut() : await clockIn();
    setBusy(false);
    if (error) { tapFailed(); return alertDialog(`Couldn't clock ${open ? 'out' : 'in'}: ${error.message}`); }
    tapConfirm();
    loadNow(); loadMonth();
  }

  const first = String(profile?.name || '').trim().split(/\s+/)[0];
  const pickedDay = picked && monthDays[picked];

  return (
    <div className="tk-wrap">
      <main className="tk-scroll">
        {/* On navy, up under the status bar, as Home is on a phone — the phone
            app draws the clock and battery in white. */}
        <header className="tk-band">
          <div className="tk-head">
            <div className="tk-head-l">
              <span className="tk-pill">{now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</span>
              <h1 className="tk-title">{first ? <>Hi, <em>{first}</em></> : <>Your <em>time</em></>}</h1>
            </div>
            {onlyThis
              ? <button type="button" className="tk-out" onClick={() => signOut()}>Sign out</button>
              : <button type="button" className="tk-out" onClick={() => navigate('/profile')}>Done</button>}
          </div>
        </header>

        <div className="tk-page">

          {missing ? (
            <p className="tk-empty">Timecards need supabase/timecards.sql run in Supabase.</p>
          ) : (<>
            {/* ── Clock in / out ── */}
            <section className={`tk-clock${open ? ' on' : ''}`} aria-live="polite">
              <span className="tk-clock-label">{open ? `On the clock since ${clockTime(open.clock_in)}` : 'Off the clock'}</span>
              <span className="tk-clock-big">{fmtClock(open ? minutesOf(open, now) : todayMin)}</span>
              <span className="tk-clock-sub">{open ? 'this shift' : 'today'} · {weekMin ? fmtMinutes(weekMin) : '0h'} this week</span>
              <button type="button" className="tk-punch" onClick={punch} disabled={busy}>
                <Icon d={P.clock} size={24} />{busy ? 'One moment…' : open ? 'Clock out' : 'Clock in'}
              </button>
            </section>

            {/* ── This week ── */}
            <section className="tk-card" aria-labelledby="tk-week-h">
              <div className="tk-card-head">
                <h2 id="tk-week-h">Your <em>timecard</em></h2>
                <span className="tk-total">{fmtMinutes(weekMin)}</span>
              </div>
              <ul className="tk-days">
                {days.map((d, i) => {
                  const k = iso(d);
                  const day = weekDays[k];
                  return (
                    <li key={k} className={`tk-day${k === today ? ' today' : ''}${day ? '' : ' none'}`} style={{ '--i': i }}>
                      <span className="tk-day-date">
                        <span className="tk-day-wd">{WEEKDAYS[d.getDay()]}</span>
                        <span className="tk-day-n">{d.getDate()}</span>
                      </span>
                      <span className="tk-day-shifts">
                        {day ? day.shifts.map(e => (
                          <span key={e.id} className="tk-shift">
                            {e.clock_out ? spanOf(e.clock_in, e.clock_out) : <>{clockTime(e.clock_in)}–<em>now</em></>}
                          </span>
                        )) : <span className="tk-shift none">—</span>}
                      </span>
                      <span className="tk-day-total">{day ? fmtMinutes(day.minutes) : ''}</span>
                    </li>
                  );
                })}
              </ul>
            </section>

            {/* ── Hours by month ── */}
            <section className="tk-card" aria-labelledby="tk-month-h">
              <div className="tk-card-head">
                <h2 id="tk-month-h">{monthLabel(month).split(' ')[0]} <em>hours</em></h2>
                <div className="tk-nav" role="group" aria-label="Month">
                  <button type="button" onClick={() => { setMonth(m => addMonths(m, -1)); setPicked(null); }} aria-label="Previous month">
                    <Icon d={P.chevL} size={20} />
                  </button>
                  <button type="button" onClick={() => { setMonth(m => addMonths(m, 1)); setPicked(null); }} aria-label="Next month" disabled={thisMonth}>
                    <Icon d={P.chevR} size={20} />
                  </button>
                </div>
              </div>
              <p className="tk-month-total">
                <span className="tk-month-big">{Math.round(shownMonth * 4) / 4}</span>
                <span>hours in {monthLabel(month)}</span>
              </p>

              <div className="tk-grid" role="grid" aria-label={`Hours, ${monthLabel(month)}`}>
                {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((w, i) => <span key={i} className="tk-wd" aria-hidden="true">{w}</span>)}
                {grid.map(d => {
                  const k = iso(d);
                  const m = monthDays[k]?.minutes || 0;
                  const out = d.getMonth() !== month.getMonth();
                  return (
                    <button key={k} type="button" disabled={out || !m}
                      className={`tk-cell${out ? ' out' : ''}${m && !out ? ' worked' : ''}${k === today ? ' today' : ''}${k === picked ? ' on' : ''}`}
                      onClick={() => setPicked(p => (p === k ? null : k))}
                      aria-label={`${d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}${m ? `, ${fmtMinutes(m)}` : ''}`}>
                      <span className="tk-cell-n">{d.getDate()}</span>
                      <span className="tk-cell-h">{m && !out ? hoursText(m) : ''}</span>
                    </button>
                  );
                })}
              </div>

              {pickedDay && (
                <div className="tk-picked" key={picked}>
                  <span className="tk-picked-day">
                    {new Date(`${picked}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}
                  </span>
                  {pickedDay.shifts.map(e => (
                    <span key={e.id} className="tk-picked-shift">
                      <span>{e.clock_out ? spanOf(e.clock_in, e.clock_out) : `${clockTime(e.clock_in)}–now`}</span>
                      <b>{fmtMinutes(minutesOf(e, now))}</b>
                    </span>
                  ))}
                </div>
              )}
            </section>
          </>)}
        </div>
      </main>
    </div>
  );
}
