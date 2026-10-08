import { useEffect, useState } from 'react';
import { P, Icon } from '../../lib/icons';
import { useAuth } from '../../context/AuthContext';
import { confirmDialog } from '../../lib/dialog';
import { fetchStaff } from '../../lib/admin';
import { saveStaffOff, deleteStaffOff, staffOffSaveError, isPartOfDay } from '../../lib/staffOff';
import { iso } from '../../lib/calendar';
import '../care/Modal.css';
import './Calendar.css';

/*
 * Staff off: who, when, and whether it is the whole day or part of it.
 *
 * One short form rather than a wizard — it is three answers, and most of the
 * time the person entering it is the one who is off, so they are already
 * chosen. Editing an entry is the same form with Remove at the foot.
 */
export default function StaffOffForm({ initialDate, entry, onClose, onSaved }) {
  const { profile } = useAuth();
  const editing = !!entry;
  const [staff, setStaff] = useState([]);
  const [f, setF] = useState(() => ({
    staff_id: entry?.staff_id || profile?.id || '',
    staff_name: entry?.staff_name || profile?.name || '',
    start_date: entry?.start_date || initialDate || iso(new Date()),
    end_date: entry?.end_date || entry?.start_date || initialDate || iso(new Date()),
    part: isPartOfDay(entry),
    start_time: entry?.start_time?.slice(0, 5) || '09:00',
    end_time: entry?.end_time?.slice(0, 5) || '13:00',
    reason: entry?.reason || '',
  }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    fetchStaff().then(rows => setStaff(rows.filter(s => s.active !== false)));
  }, []);

  const set = (k, v) => { setError(''); setF(p => ({ ...p, [k]: v })); };
  const pickStaff = id => {
    const s = staff.find(x => x.id === id);
    setF(p => ({ ...p, staff_id: id, staff_name: s?.name || p.staff_name }));
  };

  async function submit() {
    if (!f.staff_name.trim()) return setError('Choose who is off.');
    if (!f.start_date) return setError('Pick a date.');
    if (f.part && (!f.start_time || !f.end_time)) return setError('Give the start and end times.');
    if (f.part && f.end_time <= f.start_time) return setError('The end time has to come after the start.');
    const end = f.part ? f.start_date : (f.end_date || f.start_date);
    if (end < f.start_date) return setError('The end date has to come after the start.');

    setSaving(true);
    const { error: err } = await saveStaffOff({
      id: entry?.id,
      staff_id: f.staff_id || null,
      staff_name: f.staff_name.trim(),
      start_date: f.start_date,
      end_date: end,
      half_day: false,
      start_time: f.part ? f.start_time : '',
      end_time: f.part ? f.end_time : '',
      reason: f.reason,
      ...(editing ? {} : { decided_by: profile?.name || 'Calendar' }),
    });
    setSaving(false);
    if (err) return setError(staffOffSaveError(err));
    onSaved();
  }

  async function remove() {
    if (!(await confirmDialog({ message: `Remove ${entry.staff_name} off on this date?`, confirmLabel: 'Remove', danger: true }))) return;
    const { error: err } = await deleteStaffOff(entry.id);
    if (err) return setError(err.message || 'Could not remove it.');
    onSaved();
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal sheet so-sheet" onClick={e => e.stopPropagation()} role="dialog" aria-label="Staff off">
        <div className="modal-grab" />
        <div className="modal-head">
          <h2>{editing ? 'Edit staff off' : 'Staff off'}</h2>
          <button className="modal-x" onClick={onClose} aria-label="Close"><Icon d={P.close} size={20} /></button>
        </div>

        <div className="modal-body">
          <label className="field-group"><span>Who</span>
            {staff.length ? (
              <select value={f.staff_id} onChange={e => pickStaff(e.target.value)}>
                {!staff.some(s => s.id === f.staff_id) && <option value={f.staff_id}>{f.staff_name || 'Choose…'}</option>}
                {staff.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            ) : (
              <input value={f.staff_name} onChange={e => set('staff_name', e.target.value)} placeholder="Name" />
            )}
          </label>

          <div className="so-seg" role="radiogroup" aria-label="How long">
            <button type="button" role="radio" aria-checked={!f.part} className={!f.part ? 'on' : ''} onClick={() => set('part', false)}>Full day</button>
            <button type="button" role="radio" aria-checked={f.part} className={f.part ? 'on' : ''} onClick={() => set('part', true)}>Part of the day</button>
          </div>

          {f.part ? (<>
            <label className="field-group"><span>Date</span>
              <input type="date" value={f.start_date} onChange={e => set('start_date', e.target.value)} />
            </label>
            <div className="field-row">
              <label className="field-group"><span>From</span>
                <input type="time" value={f.start_time} onChange={e => set('start_time', e.target.value)} />
              </label>
              <label className="field-group"><span>Until</span>
                <input type="time" value={f.end_time} onChange={e => set('end_time', e.target.value)} />
              </label>
            </div>
          </>) : (
            <div className="field-row">
              <label className="field-group"><span>First day</span>
                <input type="date" value={f.start_date}
                  onChange={e => { set('start_date', e.target.value); if (!f.end_date || f.end_date < e.target.value) set('end_date', e.target.value); }} />
              </label>
              <label className="field-group"><span>Last day</span>
                <input type="date" value={f.end_date} min={f.start_date} onChange={e => set('end_date', e.target.value)} />
              </label>
            </div>
          )}

          <label className="field-group"><span>Note <em>(optional)</em></span>
            <input value={f.reason} onChange={e => set('reason', e.target.value)} placeholder="Vacation, doctor's appointment…" maxLength={200} />
          </label>

          {error && <p className="modal-error">{error}</p>}
        </div>

        <div className="modal-foot">
          {editing && <button className="btn-danger" onClick={remove} disabled={saving}>Remove</button>}
          <button className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" onClick={submit} disabled={saving}>
            {saving ? 'Saving…' : editing ? 'Save changes' : 'Add to calendar'}
          </button>
        </div>
      </div>
    </div>
  );
}
