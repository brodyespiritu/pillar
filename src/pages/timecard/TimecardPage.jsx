import { useEffect, useMemo, useState, useCallback } from 'react';
import TopNav from '../../components/TopNav';
import { P, Icon } from '../../lib/icons';
import { useAuth } from '../../context/AuthContext';
import { useIsMobile } from '../../lib/useIsMobile';
import { alertDialog, confirmDialog } from '../../lib/dialog';
import { fetchStaff, normalizeRole, isMaintenance } from '../../lib/admin';
import { iso, addDays, startOfWeek, WEEKDAYS } from '../../lib/calendar';
import {
  fetchEntries, fetchOpen, clockIn, clockOut, saveEntry, deleteEntry, setPartTime,
  minutesOf, fmtMinutes, fmtClock,
} from '../../lib/timecards';
import DateField from '../../components/DateField';
import TimeField from '../../components/TimeField';
import '../care/Modal.css';
import '../../styles/sheetForm.css';
import './TimecardPage.css';

/*
 * Timecard (user, 2026-10-21: "a page with part-timers time card that they will
 * use the app to clock in and out. Make it match our new design system").
 *
 * For someone part-time: their week, and on a phone one large tile to clock
 * in or out — navy with the time running while they are on the clock. Nobody
 * clocks in from a desktop (user, 2026-10-21: "People won't clock-in or out via
 * the desktop version so leave out that feature for now"), so there the page
 * only shows the hours. For an admin: everyone on the timecard, each day's
 * hours and the week's total, who is on the clock now, and a way to fix a
 * missed clock-out or add a shift. Who is on the timecard is the admin's to
 * choose, here.
 */
const initialsOf = n => String(n || '').trim().split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase() || '?';
const clockTime = d => new Date(d).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const hhmmOf = d => { const x = new Date(d); return `${String(x.getHours()).padStart(2, '0')}:${String(x.getMinutes()).padStart(2, '0')}`; };

/* On the timecard: chosen as part-time, or on the maintenance team. */
const onTimecard = s => !!s && (!!s.part_time || isMaintenance(s));

function useNow(ms = 30000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}

export default function TimecardPage() {
  const { profile } = useAuth();
  const isAdmin = normalizeRole(profile?.role) === 'Admin';
  const isMobile = useIsMobile();
  const now = useNow();
  const [cursor, setCursor] = useState(() => new Date());
  const [staff, setStaff] = useState([]);
  const [entries, setEntries] = useState([]);
  const [open, setOpen] = useState([]);
  const [missing, setMissing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(null);     // staff id
  const [editing, setEditing] = useState(null);       // { entry } | { staffId, date }
  const [manage, setManage] = useState(false);

  const weekStart = useMemo(() => startOfWeek(new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate())), [cursor]);
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)), [weekStart]);

  const load = useCallback(async () => {
    const [st, en, op] = await Promise.all([fetchStaff(), fetchEntries(weekStart, addDays(weekStart, 7)), fetchOpen()]);
    setStaff((st || []).filter(s => s.active !== false));
    setEntries(en.rows);
    setMissing(en.missing);
    setOpen(op);
    setLoading(false);
  }, [weekStart]);
  useEffect(() => { load(); }, [load]);

  const me = staff.find(s => s.id === profile?.id);
  const myOpen = open.find(e => e.staff_id === profile?.id);
  /* Who shows: everyone on the timecard — part-time, or the maintenance team —
     for an admin; for anyone else, themself. */
  const people = useMemo(() => {
    const onCard = staff.filter(onTimecard).sort((a, b) => String(a.name).localeCompare(String(b.name)));
    return isAdmin ? onCard : onCard.filter(s => s.id === profile?.id);
  }, [staff, isAdmin, profile?.id]);

  /* Minutes per person per day (by the day the shift began), and the week's total. */
  const grid = useMemo(() => {
    const out = {};
    for (const e of entries) {
      const d = iso(new Date(e.clock_in));
      const row = (out[e.staff_id] ||= { days: {}, total: 0, list: [] });
      const m = minutesOf(e, now);
      row.days[d] = (row.days[d] || 0) + m;
      row.total += m;
      row.list.push(e);
    }
    return out;
  }, [entries, now]);

  const myWeek = grid[profile?.id]?.total || 0;
  const myToday = grid[profile?.id]?.days[iso(now)] || 0;

  async function punch() {
    setBusy(true);
    const { error } = myOpen ? await clockOut() : await clockIn();
    setBusy(false);
    if (error) return alertDialog(`Couldn't clock ${myOpen ? 'out' : 'in'}: ${error.message}`);
    load();
  }

  function exportWeek() {
    const rows = [['Name', 'Date', 'In', 'Out', 'Hours', 'Note']];
    for (const p of people) {
      for (const e of (grid[p.id]?.list || [])) {
        rows.push([p.name, iso(new Date(e.clock_in)), clockTime(e.clock_in), e.clock_out ? clockTime(e.clock_out) : 'on the clock',
          (minutesOf(e, now) / 60).toFixed(2), e.note || '']);
      }
    }
    const csv = rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = `timecards-${iso(weekStart)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  const range = `${days[0].toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} – ${days[6].toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
  const thisWeek = iso(weekStart) === iso(startOfWeek(new Date()));

  return (
    <div className="tc-wrap">
      <TopNav />
      <main className="tc-scroll">
        <div className="tc-page">
          <header className="tc-head">
            <div className="tc-head-l">
              <span className="tc-pill">Part-time hours</span>
              <h1 className="tc-title">Time<em>card</em></h1>
            </div>
            <div className="tc-tools">
              <div className="tc-nav" role="group" aria-label="Week">
                <button type="button" onClick={() => setCursor(c => addDays(c, -7))} aria-label="Previous week"><Icon d={P.chevL} size={20} /></button>
                <button type="button" className="tc-nav-label" onClick={() => setCursor(new Date())} title="Back to this week">{thisWeek ? 'This week' : range}</button>
                <button type="button" onClick={() => setCursor(c => addDays(c, 7))} aria-label="Next week"><Icon d={P.chevR} size={20} /></button>
              </div>
              {isAdmin && (
                <>
                  <button type="button" className="tc-chip" onClick={() => setManage(true)}><Icon d={P.users} size={16} />Who's on it</button>
                  <button type="button" className="tc-chip" onClick={exportWeek} disabled={!people.length}><Icon d={P.download} size={16} />Export</button>
                </>
              )}
            </div>
          </header>

          {missing ? (
            <div className="tc-empty">
              <h2>Set up timecards</h2>
              <p>Run <strong>supabase/timecards.sql</strong> in Supabase to turn on clocking in and out.</p>
            </div>
          ) : (<>
            {/* ── Clocking in and out, for someone on the timecard, on their phone ── */}
            {onTimecard(me) && isMobile && (
              <section className={`tc-clock${myOpen ? ' on' : ''}`} aria-live="polite">
                <div className="tc-clock-l">
                  <span className="tc-clock-label">{myOpen ? `On the clock since ${clockTime(myOpen.clock_in)}` : 'Off the clock'}</span>
                  <span className="tc-clock-big">{myOpen ? fmtClock(minutesOf(myOpen, now)) : fmtClock(myToday)}</span>
                  <span className="tc-clock-sub">{myOpen ? 'this shift' : 'today'} · {myWeek ? fmtMinutes(myWeek) : '0h'} this week</span>
                </div>
                <button type="button" className="tc-punch" onClick={punch} disabled={busy}>
                  <Icon d={P.clock} size={22} />{busy ? '…' : myOpen ? 'Clock out' : 'Clock in'}
                </button>
              </section>
            )}

            {!loading && !onTimecard(me) && !isAdmin && (
              <div className="tc-empty">
                <h2>Timecards are for part-time staff</h2>
                <p>If you clock your hours, ask an admin to add you to the timecard.</p>
              </div>
            )}

            {/* ── The week ── */}
            {(isAdmin || onTimecard(me)) && (
              <section className="tc-card" aria-label={`Hours, ${range}`}>
                <div className="tc-card-head">
                  <h2>{isAdmin ? 'Everyone' : 'Your week'}<span>{range}</span></h2>
                  <span className="tc-total-all">{fmtMinutes(people.reduce((n, p) => n + (grid[p.id]?.total || 0), 0))}</span>
                </div>
                <div className="tc-table-scroll">
                  <div className="tc-table">
                    <div className="tc-row tc-row-head">
                      <span>Person</span>
                      {days.map(d => <span key={iso(d)} className={iso(d) === iso(now) ? 'today' : ''}>{WEEKDAYS[d.getDay()]} {d.getDate()}</span>)}
                      <span>Total</span>
                    </div>
                    {people.length === 0 && !loading && (
                      <p className="tc-none">{isAdmin ? 'Nobody is on the timecard yet — choose who with “Who’s on it”.' : 'No hours yet this week.'}</p>
                    )}
                    {people.map((p, i) => {
                      const row = grid[p.id] || { days: {}, total: 0, list: [] };
                      const on = open.find(e => e.staff_id === p.id);
                      const isOpen = expanded === p.id;
                      return (
                        <div key={p.id} className={`tc-person${isOpen ? ' open' : ''}`} style={{ '--i': i }}>
                          <button type="button" className="tc-row" onClick={() => setExpanded(x => (x === p.id ? null : p.id))} aria-expanded={isOpen}>
                            <span className="tc-who">
                              <span className="tc-av">{initialsOf(p.name)}</span>
                              <span className="tc-who-text">
                                <span className="tc-name">{p.name}</span>
                                <span className={`tc-status${on ? ' on' : ''}`}>{on ? `On since ${clockTime(on.clock_in)}` : 'Off'}</span>
                              </span>
                            </span>
                            {days.map(d => {
                              const m = row.days[iso(d)] || 0;
                              return <span key={iso(d)} className={`tc-cell${m ? '' : ' none'}${iso(d) === iso(now) ? ' today' : ''}`}>{fmtMinutes(m)}</span>;
                            })}
                            <span className="tc-cell tc-sum">{fmtMinutes(row.total)}</span>
                          </button>
                          {isOpen && (
                            <div className="tc-shifts">
                              {row.list.length === 0 && <p className="tc-none">No shifts this week.</p>}
                              {row.list.map(e => (
                                <div key={e.id} className="tc-shift">
                                  <span className="tc-shift-day">{new Date(e.clock_in).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}</span>
                                  <span className="tc-shift-time">{clockTime(e.clock_in)} – {e.clock_out ? clockTime(e.clock_out) : <em>on the clock</em>}</span>
                                  <span className="tc-shift-len">{fmtMinutes(minutesOf(e, now))}</span>
                                  <span className="tc-shift-note">{e.note}</span>
                                  {isAdmin && (
                                    <button type="button" className="tc-link" onClick={() => setEditing({ entry: e, staffId: p.id })}>Edit</button>
                                  )}
                                </div>
                              ))}
                              {isAdmin && (
                                <button type="button" className="tc-link add" onClick={() => setEditing({ staffId: p.id, date: iso(now) })}>
                                  <Icon d={P.plus} size={15} />Add a shift
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </section>
            )}
          </>)}
        </div>
      </main>

      {editing && (
        <ShiftSheet editing={editing} person={staff.find(s => s.id === editing.staffId)} editorId={profile?.id}
          onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />
      )}
      {manage && (
        <ManageSheet staff={staff} onClose={() => setManage(false)} onChanged={load} />
      )}
    </div>
  );
}

/* An admin fixing a shift — a missed clock-out, a wrong time — or adding one. */
function ShiftSheet({ editing, person, editorId, onClose, onSaved }) {
  const e = editing.entry;
  const [date, setDate] = useState(e ? iso(new Date(e.clock_in)) : editing.date);
  const [tin, setTin] = useState(e ? hhmmOf(e.clock_in) : '09:00');
  const [tout, setTout] = useState(e?.clock_out ? hhmmOf(e.clock_out) : e ? '' : '13:00');
  const [note, setNote] = useState(e?.note || '');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  async function save() {
    if (!date || !tin) return setError('Give the day and the time they clocked in.');
    const start = new Date(`${date}T${tin}:00`);
    let end = tout ? new Date(`${date}T${tout}:00`) : null;
    if (end && end <= start) end = new Date(end.getTime() + 864e5);   // past midnight
    setSaving(true);
    const { error: err } = await saveEntry({
      id: e?.id, staff_id: editing.staffId, clock_in: start.toISOString(), clock_out: end ? end.toISOString() : null, note: note.trim() || null,
    }, editorId);
    setSaving(false);
    if (err) return setError(/one_open/.test(err.message) ? 'They already have a shift open — close it first.' : err.message);
    onSaved();
  }
  async function remove() {
    if (!(await confirmDialog({ message: 'Remove this shift?', confirmLabel: 'Remove', danger: true }))) return;
    const { error: err } = await deleteEntry(e.id);
    if (err) return setError(err.message);
    onSaved();
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal sheet sf" onClick={ev => ev.stopPropagation()} role="dialog" aria-label="Shift">
        <div className="modal-grab" />
        <div className="modal-head">
          <h2>{e ? 'Edit' : 'Add a'} <em>shift</em></h2>
          <button className="modal-x" onClick={onClose} aria-label="Close"><Icon d={P.close} size={20} /></button>
        </div>
        <div className="modal-body">
          <p className="gf-q">{person?.name || 'Shift'}</p>
          <DateField label="Day" value={date} required onChange={setDate} />
          <div className="field-row">
            <TimeField label="Clocked in" value={tin} onChange={setTin} />
            <TimeField label="Clocked out" value={tout} after={tin} onChange={setTout} placeholder="Still on the clock" />
          </div>
          <label className="field-group"><span>Note <em>(optional)</em></span>
            <input value={note} onChange={ev => setNote(ev.target.value)} placeholder="Forgot to clock out, covered a shift…" maxLength={200} />
          </label>
          {error && <p className="modal-error">{error}</p>}
        </div>
        <div className="modal-foot">
          {e && <button className="btn-danger" onClick={remove} disabled={saving}>Remove</button>}
          <button className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save shift'}</button>
        </div>
      </div>
    </div>
  );
}

/* Who is on the timecard: the staff as rows with a switch each. */
function ManageSheet({ staff, onClose, onChanged }) {
  const [list, setList] = useState(staff);
  async function toggle(s) {
    const on = !s.part_time;
    setList(l => l.map(x => (x.id === s.id ? { ...x, part_time: on } : x)));
    const { error } = await setPartTime(s.id, on);
    if (error) {
      setList(l => l.map(x => (x.id === s.id ? { ...x, part_time: !on } : x)));
      return alertDialog(`Couldn't change that: ${error.message}`);
    }
    onChanged();
  }
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal sheet sf" onClick={e => e.stopPropagation()} role="dialog" aria-label="Who is on the timecard">
        <div className="modal-grab" />
        <div className="modal-head">
          <h2>Who’s on the <em>timecard</em></h2>
          <button className="modal-x" onClick={onClose} aria-label="Close"><Icon d={P.close} size={20} /></button>
        </div>
        <div className="modal-body">
          <p className="tc-manage-note">Part-time staff on the timecard clock in and out in Pillar on their phone.</p>
          <div className="tc-manage">
            {[...list].sort((a, b) => String(a.name).localeCompare(String(b.name))).map(s => (
              <label key={s.id} className="tc-manage-row">
                <span className="tc-av sm">{initialsOf(s.name)}</span>
                <span className="tc-manage-name">{s.name}<em>{isMaintenance(s) ? 'Maintenance' : s.title || s.role || ''}</em></span>
                {/* The maintenance team is always on it. */}
                <input type="checkbox" checked={onTimecard(s)} disabled={isMaintenance(s)} onChange={() => toggle(s)} />
                <span className="sf-toggle-track" aria-hidden="true"><span /></span>
              </label>
            ))}
          </div>
        </div>
        <div className="modal-foot">
          <button className="btn-primary" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}
