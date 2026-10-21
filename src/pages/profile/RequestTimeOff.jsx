import { useEffect, useState } from 'react';
import { P, Icon } from '../../lib/icons';
import { iso } from '../../lib/calendar';
import { useCountUp } from '../../lib/useCountUp';
import { tapOpen, tapClose, tapSaved, tapFailed } from '../../lib/haptics';
import { requestTimeOff, ptoCost, fmtDays, staffOffSaveError } from '../../lib/staffOff';
import DateField from '../../components/DateField';
import TimeField, { toMin, hhmm } from '../../components/TimeField';
import '../care/Modal.css';
import '../../styles/sheetForm.css';
import './Profile.css';

/*
 * Request time off, from your profile: when — whole days or part of one, with
 * the calendar's own pickers — and a note if you like, with your PTO running
 * to what would be left. It goes to Admin → Time Off as Pending.
 */
export default function RequestTimeOff({ me, left, total, waiting = 0, onClose, onSent }) {
  const [f, setF] = useState({ part: false, start_date: iso(new Date()), end_date: iso(new Date()), start_time: '', end_time: '', reason: '' });
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const set = (k, v) => { setF(p => ({ ...p, [k]: v })); setError(''); };
  useEffect(() => { tapOpen(); }, []);

  const cost = ptoCost(f);
  const after = left - cost;
  const shown = useCountUp(after);

  function close() { if (!sending) { tapClose(); onClose(); } }

  async function send() {
    if (!f.start_date) return setError('Pick a date.');
    if (f.part && (!f.start_time || !f.end_time)) return setError('Give the start and end times.');
    if (f.part && f.end_time <= f.start_time) return setError('The end time has to come after the start.');
    if (!f.part && f.end_date && f.end_date < f.start_date) return setError('The last day has to come after the first.');
    setSending(true);
    const { error: err } = await requestTimeOff(me, f);
    setSending(false);
    if (err) { tapFailed(); return setError(staffOffSaveError(err)); }
    tapSaved();
    onSent();
  }

  return (
    <div className="modal-overlay" onClick={close}>
      <div className="modal sheet sf pf-ask-sheet" onClick={e => e.stopPropagation()} role="dialog" aria-label="Request time off">
        <div className="modal-grab" />
        <div className="modal-head">
          <h2>Request time <em>off</em></h2>
          <button className="modal-x" onClick={close} disabled={sending} aria-label="Close"><Icon d={P.close} size={20} /></button>
        </div>

        <div className="modal-body">
          <p className="gf-q">When are you off?</p>
          <div className="sf-seg wide" role="radiogroup" aria-label="How long">
            <button type="button" role="radio" aria-checked={!f.part} className={!f.part ? 'on' : ''} onClick={() => set('part', false)}>Full days</button>
            <button type="button" role="radio" aria-checked={f.part} className={f.part ? 'on' : ''} onClick={() => set('part', true)}>Part of a day</button>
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

          <p className="gf-q">Anything to add?</p>
          <label className="field-group"><span>Note <em>(optional)</em></span>
            <input value={f.reason} onChange={e => set('reason', e.target.value)} placeholder="Vacation, doctor's appointment…" maxLength={200} />
          </label>

          {/* Your PTO as it would be, running to the new figure as the dates change. */}
          <section className={`pf-pto${after < 0 ? ' over' : ''}`} aria-label="PTO">
            <span className="pf-pto-big" aria-live="polite">{fmtDays(shown)}</span>
            <span className="pf-pto-text">
              <strong>PTO days left</strong>
              <span>
                {fmtDays(total)} a year · <em key={cost}>{cost ? `−${fmtDays(cost)} for this` : 'nothing taken yet'}</em>
                {waiting > 0 && <> · {fmtDays(waiting)} more waiting</>}
                {after < 0 && <> · <b>{fmtDays(-after)} more than you have</b></>}
              </span>
            </span>
          </section>

          {error && <p className="modal-error">{error}</p>}
        </div>

        <div className="modal-foot">
          <button className="btn-ghost" onClick={close} disabled={sending}>Cancel</button>
          <button className="btn-primary" onClick={send} disabled={sending}>{sending ? 'Sending…' : 'Send request'}</button>
        </div>
      </div>
    </div>
  );
}
