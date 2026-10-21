import { useEffect, useMemo, useRef, useState } from 'react';
import { P, Icon } from '../../lib/icons';
import { useAuth } from '../../context/AuthContext';
import { confirmDialog } from '../../lib/dialog';
import { fetchStaff, updateStaff } from '../../lib/admin';
import { saveStaffOff, deleteStaffOff, staffOffSaveError, isPartOfDay } from '../../lib/staffOff';
import { iso } from '../../lib/calendar';
import DateField from '../../components/DateField';
import TimeField, { toMin, hhmm } from '../../components/TimeField';
import '../care/Modal.css';
import './Calendar.css';
import '../../styles/sheetForm.css';

/*
 * Staff off: who, when, and whether it is the whole day or part of it.
 *
 * Since 2026-10-21 ("two columns of circles with users initials … show just
 * the circles first then when a circle is selected, the right section animates
 * out … use arrow icons to go to next page and include a search bar"): the
 * sheet opens on the staff alone — a search, then pages of ten circles of
 * initials with arrows between pages. Press a circle and the sheet widens and
 * the form for that person slides out on the right, with Pillar's own date and
 * time pickers. Editing an entry opens with its person already chosen and the
 * form out, and Remove at the foot.
 */
const PAGE = 10;   // two columns of five
/* The staff list, kept once read: the sheet opens full-size straight away the
   next time instead of growing when the list arrives. */
let staffCache = null;
const initialsOf = n => String(n || '').trim().split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase() || '?';
const TINTS = [['#DCE8FF', '#1A3F8F'], ['#E3F6EF', '#065F46'], ['#FDF2DC', '#7A4304'], ['#EFE9FE', '#5B21B6'], ['#FDE5E9', '#9F1239'], ['#E0F3FC', '#075985']];
const tintFor = n => TINTS[[...String(n || '')].reduce((a, c) => a + c.charCodeAt(0), 0) % TINTS.length];

/*
 * What a stretch of time off costs in PTO days (user, 2026-10-21: "have number
 * of PTO days remaining … the system should immediately calculate that").
 * Whole days count every day from the first to the last, as Admin's own count
 * does; part of a day counts its hours against an 8-hour day, to the nearest
 * quarter day (9 AM–1 PM is half a day).
 */
const WORKDAY_HOURS = 8;
function ptoCost({ part, start_date, end_date, start_time, end_time }) {
  if (part) {
    const mins = (toMin(end_time) ?? 0) - (toMin(start_time) ?? 0);
    if (mins <= 0) return 0;
    return Math.min(1, Math.max(0.25, Math.round((mins / 60 / WORKDAY_HOURS) * 4) / 4));
  }
  if (!start_date) return 0;
  const a = new Date(`${start_date}T12:00:00`), b = new Date(`${end_date || start_date}T12:00:00`);
  return Math.max(1, Math.round((b - a) / 864e5) + 1);
}
const fmtDays = n => String(Math.round(n * 4) / 4 || 0);   // quarter days; never "-0"

/* A number that runs to its new value instead of jumping. */
function useTween(target, ms = 520) {
  const [v, setV] = useState(target);
  const cur = useRef(target);
  useEffect(() => {
    const from = cur.current, to = target;
    if (from === to) return undefined;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { cur.current = to; setV(to); return undefined; }
    const t0 = performance.now();
    let raf;
    const tick = now => {
      const p = Math.min((now - t0) / ms, 1);
      cur.current = from + (to - from) * (1 - (1 - p) ** 3);
      setV(cur.current);
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return v;
}

export default function StaffOffForm({ initialDate, entry, onClose, onSaved }) {
  const { profile } = useAuth();
  const editing = !!entry;
  const [staff, setStaff] = useState(() => staffCache || []);
  const [loaded, setLoaded] = useState(!!staffCache);
  const [q, setQ] = useState('');
  const [page, setPage] = useState(0);
  const [f, setF] = useState(() => ({
    staff_id: entry?.staff_id || '',
    staff_name: entry?.staff_name || '',
    start_date: entry?.start_date || initialDate || iso(new Date()),
    end_date: entry?.end_date || entry?.start_date || initialDate || iso(new Date()),
    part: isPartOfDay(entry),
    start_time: entry?.start_time?.slice(0, 5) || '09:00',
    end_time: entry?.end_time?.slice(0, 5) || '13:00',
    reason: entry?.reason || '',
    /* New time off comes out of PTO unless switched off (a conference, say).
       An entry from before PTO was counted here took nothing, so editing it
       starts with the switch off and charges nothing unless asked. */
    use_pto: entry ? Number(entry.pto_days) > 0 : true,
  }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    fetchStaff().then(rows => {
      staffCache = rows.filter(s => s.active !== false);
      setStaff(staffCache);
      setLoaded(true);
    });
  }, []);

  /* The search narrows the circles; pages of ten, arrows between them. */
  const found = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return needle ? staff.filter(x => String(x.name || '').toLowerCase().includes(needle)) : staff;
  }, [staff, q]);
  const pages = Math.max(1, Math.ceil(found.length / PAGE));
  const onPage = found.slice(page * PAGE, page * PAGE + PAGE);
  useEffect(() => { setPage(0); }, [q]);
  /* Editing opens on the page of the person it is for. */
  useEffect(() => {
    if (!entry?.staff_id || !staff.length) return;
    const i = staff.findIndex(x => x.id === entry.staff_id);
    if (i >= 0) setPage(Math.floor(i / PAGE));
  }, [staff, entry?.staff_id]);
  /* The form comes out once someone is chosen — or straight away when there is
     no staff list to choose from, and a name is typed instead. */
  const picked = !!f.staff_id || !!entry || (loaded && staff.length === 0);

  const set = (k, v) => { setError(''); setF(p => ({ ...p, [k]: v })); };
  /* A first name, or first name and initial where two of the staff share it. */
  const shortName = n => {
    const parts = String(n || '').trim().split(/\s+/);
    const shared = staff.filter(x => String(x.name || '').trim().split(/\s+/)[0] === parts[0]).length > 1;
    return shared && parts[1] ? `${parts[0]} ${parts[1][0]}.` : parts[0];
  };
  const pickStaff = id => {
    const s = staff.find(x => x.id === id);
    setF(p => ({ ...p, staff_id: id, staff_name: s?.name || p.staff_name }));
  };

  /* Their PTO: left before this (what this entry already took is theirs again
     while it is being changed), what this takes, and what that leaves. */
  /* An entry from before staff were linked carries only a name; it is matched
     to its person by that name, and saving links it. */
  const person = staff.find(x => x.id === f.staff_id)
    || (!f.staff_id ? staff.find(x => String(x.name || '').trim() === String(f.staff_name || '').trim()) : undefined);
  const total = Number(person?.pto_total ?? 15);
  const before = Math.max(0, Number(person?.pto_used ?? 0) - (Number(entry?.pto_days) || 0));
  const cost = f.use_pto ? ptoCost(f) : 0;
  const leftBefore = total - before;
  const leftAfter = leftBefore - cost;
  const shownLeft = useTween(leftAfter);

  async function submit() {
    if (!f.staff_name.trim()) return setError('Choose who is off.');
    if (!f.start_date) return setError('Pick a date.');
    if (f.part && (!f.start_time || !f.end_time)) return setError('Give the start and end times.');
    if (f.part && f.end_time <= f.start_time) return setError('The end time has to come after the start.');
    const end = f.part ? f.start_date : (f.end_date || f.start_date);
    if (end < f.start_date) return setError('The end date has to come after the start.');

    setSaving(true);
    const taken = f.use_pto ? ptoCost({ ...f, end_date: end }) : 0;
    const { error: err } = await saveStaffOff({
      id: entry?.id,
      staff_id: f.staff_id || person?.id || null,
      staff_name: f.staff_name.trim(),
      start_date: f.start_date,
      end_date: end,
      half_day: false,
      start_time: f.part ? f.start_time : '',
      end_time: f.part ? f.end_time : '',
      reason: f.reason,
      pto_days: taken,
      ...(editing ? {} : { decided_by: profile?.name || 'Calendar' }),
    });
    if (err) { setSaving(false); return setError(staffOffSaveError(err)); }
    /* Their balance moves by the difference: all of it for a new entry, the
       change for an edit. */
    const delta = taken - (Number(entry?.pto_days) || 0);
    if (person && delta) await updateStaff(person.id, { pto_used: Math.max(0, Number(person.pto_used ?? 0) + delta) });
    staffCache = null;
    setSaving(false);
    onSaved();
  }

  async function remove() {
    if (!(await confirmDialog({ message: `Remove ${entry.staff_name} off on this date?`, confirmLabel: 'Remove', danger: true }))) return;
    const { error: err } = await deleteStaffOff(entry.id);
    if (err) return setError(err.message || 'Could not remove it.');
    /* Whatever it took from their PTO goes back. */
    const back = Number(entry.pto_days) || 0;
    if (person && back) await updateStaff(person.id, { pto_used: Math.max(0, Number(person.pto_used ?? 0) - back) });
    staffCache = null;
    onSaved();
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className={`modal sheet sf so-sheet${picked ? ' picked' : ''}`} onClick={e => e.stopPropagation()} role="dialog" aria-label="Staff off">
        <div className="modal-grab" />
        <div className="modal-head">
          <h2>{editing ? 'Edit staff' : 'Staff'} <em>off</em></h2>
          <button className="modal-x" onClick={onClose} aria-label="Close"><Icon d={P.close} size={20} /></button>
        </div>

        <div className="modal-body so-body">
          <div className="so-grid">
            {/* Drawn from the first frame — with soft placeholders until the
                staff arrive — so the sheet opens at its size and never jumps. */}
            {(!loaded || staff.length > 0) && (
              <div className="so-left">
                <label className="so-search">
                  <Icon d={P.search} size={16} />
                  <input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Search staff"
                    aria-label="Search staff" autoFocus={!editing} />
                </label>
                {/* Not keyed by the page or search: circles already showing stay put,
                    and only ones newly shown pop in — typing never replays them. */}
                <div className="so-people" role="radiogroup" aria-label="Who is off">
                  {onPage.map((x, i) => {
                    const on = x.id === (f.staff_id || person?.id);
                    const [bg, ink] = tintFor(x.name);
                    return (
                      <button key={x.id} type="button" role="radio" aria-checked={on} title={x.name}
                        className={`so-person${on ? ' on' : ''}`} style={{ '--i': i, '--bg': bg, '--ink': ink }}
                        onClick={() => pickStaff(x.id)}>
                        <span className="so-av">{initialsOf(x.name)}</span>
                        <span className="so-name">{shortName(x.name)}</span>
                      </button>
                    );
                  })}
                  {!loaded && Array.from({ length: PAGE }, (_, i) => (
                    <span key={i} className="so-person so-skel" aria-hidden="true"><span className="so-av" /><span className="so-name" /></span>
                  ))}
                  {loaded && found.length === 0 && <p className="so-none">Nobody matches “{q.trim()}”.</p>}
                </div>
                {/* The arrows' room is kept even with one page, so they can't nudge the height. */}
                {(
                  <div className="so-pager" style={pages > 1 ? undefined : { visibility: 'hidden' }} aria-hidden={pages > 1 ? undefined : true}>
                    <button type="button" className="cal-round sm" onClick={() => setPage(p => Math.max(0, p - 1))}
                      disabled={page === 0} aria-label="Previous page"><Icon d={P.chevL} size={18} /></button>
                    <span>{page + 1} / {pages}</span>
                    <button type="button" className="cal-round sm" onClick={() => setPage(p => Math.min(pages - 1, p + 1))}
                      disabled={page >= pages - 1} aria-label="Next page"><Icon d={P.chevR} size={18} /></button>
                  </div>
                )}
              </div>
            )}

            {/* The form keeps its full width inside a wrapper that opens from
                nothing, so nothing in it re-flows while the sheet widens — it is
                uncovered, not squeezed. */}
            <div className={`so-out${picked ? ' open' : ''}`}>
            {picked && (
            <div className="so-form">
              {loaded && staff.length === 0 && (
                <label className="field-group"><span>Who</span>
                  <input value={f.staff_name} onChange={e => set('staff_name', e.target.value)} placeholder="Name" />
                </label>
              )}
              <p className="gf-q">Time off for <strong>{f.staff_name || 'someone'}</strong></p>
              <div className="sf-seg wide" role="radiogroup" aria-label="How long">
                <button type="button" role="radio" aria-checked={!f.part} className={!f.part ? 'on' : ''} onClick={() => set('part', false)}>Full day</button>
                <button type="button" role="radio" aria-checked={f.part} className={f.part ? 'on' : ''} onClick={() => set('part', true)}>Part of the day</button>
              </div>

              {f.part ? (<>
                <DateField label="Date" value={f.start_date} required onChange={v => set('start_date', v)} />
                <div className="field-row">
                  <TimeField label="From" value={f.start_time}
                    onChange={v => setF(p => ({ ...p, start_time: v, end_time: v && (!p.end_time || p.end_time <= v) ? hhmm(Math.min(toMin(v) + 60, 23 * 60 + 45)) : p.end_time }))} />
                  <TimeField label="Until" value={f.end_time} after={f.start_time} onChange={v => set('end_time', v)} />
                </div>
              </>) : (
                <div className="field-row">
                  <DateField label="First day" value={f.start_date} required
                    onChange={v => setF(p => ({ ...p, start_date: v, end_date: !p.end_date || p.end_date < v ? v : p.end_date }))} />
                  <DateField label="Last day" value={f.end_date} required openOn={f.start_date} min={f.start_date}
                    onChange={v => set('end_date', v)} />
                </div>
              )}

              <label className="field-group"><span>Note <em>(optional)</em></span>
                <input value={f.reason} onChange={e => set('reason', e.target.value)} placeholder="Vacation, doctor's appointment…" maxLength={200} />
              </label>

              {/* Their PTO, plainly: the days left, running to the new figure as
                  the dates and times change, and what this takes from a year's. */}
              {person && (
                <section className={`so-pto${leftAfter < 0 ? ' over' : ''}`} aria-label="PTO">
                  <span className="so-pto-big" aria-live="polite">{fmtDays(shownLeft)}</span>
                  <span className="so-pto-text">
                    <strong>PTO days left</strong>
                    <span>
                      {fmtDays(total)} a year
                      {' · '}
                      <em key={`${cost}|${f.use_pto}`}>
                        {cost ? `−${fmtDays(cost)} for this` : f.use_pto ? 'nothing taken yet' : 'not taken from PTO'}
                      </em>
                      {leftAfter < 0 && <> · <b>{fmtDays(-leftAfter)} more than they have</b></>}
                    </span>
                  </span>
                  <label className="so-pto-switch">
                    <span>Take from PTO</span>
                    <input type="checkbox" checked={f.use_pto} onChange={e => set('use_pto', e.target.checked)} />
                    <span className="sf-toggle-track" aria-hidden="true"><span /></span>
                  </label>
                </section>
              )}

              {error && <p className="modal-error">{error}</p>}
            </div>
            )}
            </div>
          </div>
        </div>

        <div className="modal-foot">
          {editing && <button className="btn-danger" onClick={remove} disabled={saving}>Remove</button>}
          <button className="btn-ghost" onClick={onClose}>Cancel</button>
          {picked && (
            <button className="btn-primary" onClick={submit} disabled={saving}>
              {saving ? 'Saving…' : editing ? 'Save changes' : 'Add to calendar'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
