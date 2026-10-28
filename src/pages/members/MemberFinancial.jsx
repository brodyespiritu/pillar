import { useEffect, useState } from 'react';
import { P, Icon } from '../../lib/icons';
import Segmented from '../../components/Segmented';
import { changePrepaid, fetchMemberFinancial, money, whole, platesWord, toGoLine } from '../../lib/dinnerCheckin';

/*
 * A profile's Financial tab, for admins (user, 2026-10-22: "in the directory,
 * in each users profile, add a 'Financial' option. This allows admin to add a
 * prepaid amount to their account and view their dinner activity (wether or
 * not they reserved and showed up, how many plates, etc)").
 *
 * Beside: what they have paid ahead for dinners, with Add and Subtract, and
 * every dollar's history. The main column: each dinner they answered or came
 * to — what they reserved, whether they came, their plates, how they paid.
 * Whether someone came is known only for nights checked in on the iPad.
 */

const MODES = [{ key: 'add', label: 'Add' }, { key: 'take', label: 'Subtract' }];

const day = iso => {
  if (!iso) return '';
  const d = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T12:00:00`) : new Date(iso);
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
};
const paid = r => (r.payments || []).map(p => `${whole(p.amount)} ${p.method === 'prepaid' ? 'from prepaid' : p.method}`).join(' + ') || 'No payment';

export default function MemberFinancial({ member, onChanged }) {
  const [data, setData] = useState(null);
  const [mode, setMode] = useState('add');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const ready = 'dinner_prepaid' in member;
  const balance = Number(member.dinner_prepaid || 0);

  const load = () => fetchMemberFinancial(member).then(setData);
  useEffect(() => { load(); }, [member.id, member.dinner_prepaid]);   // eslint-disable-line react-hooks/exhaustive-deps

  async function submit(e) {
    e.preventDefault();
    const n = Math.round((parseFloat(String(amount).replace(/[^0-9.]/g, '')) || 0) * 100) / 100;
    if (!n) return setError('Enter an amount.');
    if (mode === 'take' && n > balance) return setError(`They only have ${money(balance)} prepaid.`);
    setSaving(true); setError('');
    const { error: err } = await changePrepaid(member.id, mode === 'take' ? -n : n, note.trim());
    setSaving(false);
    if (err) return setError(err.message);
    setAmount(''); setNote('');
    onChanged?.();
  }

  const activity = data?.activity || [];
  const reserved = activity.filter(a => a.reserved !== undefined).length;
  const came = activity.filter(a => a.came);
  const plates = came.reduce((n, a) => n + (a.came.plates || 0), 0);

  if (!ready || (data && !data.ready)) {
    return (
      <div className="mp2-card mf-setup">
        <h3 className="mp2-card-title">Financial</h3>
        <p>Prepaid dinner money and dinner check-ins start once an admin runs supabase/dinner-checkin.sql.</p>
      </div>
    );
  }

  return (
    <div className="mp2-grid">
      {/* Their dinners */}
      <div className="mp2-col">
        <div className="mp2-card mf-card">
          <div className="mp2-card-head"><h3 className="mp2-card-title">Dinners</h3></div>
          <div className="mf-stats">
            <div className="mf-stat"><b>{reserved}</b><span>Reserved</span></div>
            <div className="mf-stat"><b>{came.length}</b><span>Present</span></div>
            <div className="mf-stat"><b>{plates}</b><span>{plates === 1 ? 'Plate' : 'Plates'}</span></div>
          </div>
          {!data ? (
            <p className="mf-empty">Loading their dinners…</p>
          ) : activity.length === 0 ? (
            <p className="mf-empty">No dinner reservations or check-ins yet.</p>
          ) : (
            <ul className="mf-list">
              {activity.map(a => {
                const status = a.came ? 'came' : a.tracked ? 'missed' : 'reserved';
                return (
                  <li key={a.key} className="mf-row">
                    <span className="mf-when">{day(a.night || a.sentAt)}</span>
                    <span className="mf-what">
                      <span className="mf-line">
                        {a.reserved !== undefined
                          ? <>Reserved {a.reserved == null ? '(no number)' : `${a.reserved} ${platesWord(a.reserved)}`}{toGoLine({ askedToGo: a.askedToGo, toGo: typeof a.toGo === 'number' ? a.toGo : null, plates: a.reserved })}</>
                          : 'Didn’t reserve'}
                        {a.came && <> · Got {a.came.plates} {platesWord(a.came.plates)}{a.came.to_go ? `, ${a.came.to_go} to go` : ''}</>}
                      </span>
                      {a.came && <span className="mf-sub">{paid(a.came)}</span>}
                    </span>
                    <span className={`mf-chip ${status}`}>{status === 'came' ? 'Present' : status === 'missed' ? 'Absent' : 'Reserved'}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      {/* Money paid ahead */}
      <div className="mp2-side">
        <div className="mp2-card mf-card">
          <div className="mp2-card-head"><h3 className="mp2-card-title">Prepaid for dinners</h3></div>
          <div className="mf-balance">
            <b>{money(balance)}</b>
            <span>{balance > 0 ? 'Subtracted at check-in when they pay with it' : 'Nothing paid ahead'}</span>
          </div>
          <form className="mf-form" onSubmit={submit}>
            <Segmented wide label="Add or subtract" options={MODES} value={mode} onChange={m => { setMode(m); setError(''); }} />
            <label className="mf-money">
              <span>$</span>
              <input value={amount} onChange={e => { setAmount(e.target.value); setError(''); }} inputMode="decimal" placeholder="0.00" aria-label="Amount" />
            </label>
            <input className="mf-note" value={note} onChange={e => setNote(e.target.value)} maxLength={200}
              placeholder={mode === 'add' ? 'Check #1043' : 'Reason for subtracting'} aria-label="Note" />
            {error && <p className="mf-error" role="alert">{error}</p>}
            <button type="submit" className="mf-save" disabled={saving}>
              <Icon d={mode === 'add' ? P.plus : P.minus} size={16} />
              {saving ? 'Saving…' : mode === 'add' ? 'Add prepaid' : 'Subtract'}
            </button>
          </form>
          {data?.log?.length > 0 && (
            <ul className="mf-log">
              {data.log.map(l => (
                <li key={l.id}>
                  <span className="mf-log-text">
                    <span>{l.note || (l.amount > 0 ? 'Added' : 'Subtracted')}</span>
                    <span className="mf-sub">{day(l.created_at)}</span>
                  </span>
                  <b className={l.amount > 0 ? 'plus' : 'minus'}>{l.amount > 0 ? '+' : '−'}{money(Math.abs(l.amount))}</b>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
