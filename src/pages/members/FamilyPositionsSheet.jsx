import { useState } from 'react';
import { P, Icon } from '../../lib/icons';
import { initials, setFamilyPositions, FAMILY_POSITIONS } from '../../lib/members';
import Segmented from '../../components/Segmented';
import '../care/Modal.css';
import '../../styles/sheetForm.css';
import './Members.css';

/*
 * The Family card's pencil (user, 2026-10-21: "Clicking this allows us to
 * update the family's members positions in one sweep and it updates everyones
 * profile within that family").
 *
 * Everyone in the household, this person included, each with Head, Spouse,
 * Child or Other. Most of the directory came in with no position, so a row can
 * start with nothing chosen. A household has one Head and at most one Spouse;
 * Save says so rather than quietly moving anyone else.
 */
const OPTIONS = FAMILY_POSITIONS.map(p => ({ key: p, label: p }));
/* A position from the import that isn't one of the four ("head", "Wife") is
   read as its nearest; anything else counts as not set. */
const asPosition = v => {
  const t = String(v || '').trim().toLowerCase();
  return FAMILY_POSITIONS.find(p => p.toLowerCase() === t) || null;
};

export default function FamilyPositionsSheet({ member, family, onClose, onDone }) {
  const people = [member, ...family];
  const [pos, setPos] = useState(() => Object.fromEntries(people.map(p => [p.id, asPosition(p.family_position)])));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const household = String(member.family_name || '').trim();

  async function save() {
    const count = k => Object.values(pos).filter(v => v === k).length;
    if (count('Head') > 1) return setError('A household has one Head. Choose who it is.');
    if (count('Spouse') > 1) return setError('A household has one Spouse at most.');
    const changes = people
      .filter(p => pos[p.id] && pos[p.id] !== p.family_position)
      .map(p => ({ id: p.id, family_position: pos[p.id] }));
    if (!changes.length) return onClose();
    setBusy(true); setError('');
    const { error: err, done } = await setFamilyPositions(changes);
    setBusy(false);
    if (err) return setError(done ? `${done} of ${changes.length} were saved before this stopped: ${err.message}` : `Nothing was changed: ${err.message}`);
    onDone(changes.length);
  }

  return (
    <div className="modal-overlay" onClick={busy ? undefined : onClose}>
      <div className="modal sheet sf fp-sheet" onClick={e => e.stopPropagation()} role="dialog" aria-label="Family positions">
        <div className="modal-grab" />
        <div className="modal-head">
          <h2>Family <em>positions</em></h2>
          <button className="modal-x" onClick={onClose} disabled={busy} aria-label="Close"><Icon d={P.close} size={20} /></button>
        </div>

        <div className="modal-body">
          <p className="gf-q">Who is who in {household ? (/family$/i.test(household) ? `the ${household}` : `the ${household} household`) : 'this household'}?</p>
          <div className="fp-list">
            {people.map(p => (
              <div key={p.id} className="fp-row">
                <span className="mp2-family-avatar">{p.photo_url ? <img src={p.photo_url} alt="" /> : <span>{initials(p.name)}</span>}</span>
                <span className="fp-name">
                  {p.name}
                  {p.id === member.id && <em>This profile</em>}
                </span>
                <Segmented label={`${p.name}'s position`} options={OPTIONS} value={pos[p.id]}
                  onChange={k => { setError(''); setPos(v => ({ ...v, [p.id]: k })); }} />
              </div>
            ))}
          </div>
          {error && <p className="modal-error">{error}</p>}
        </div>

        <div className="modal-foot">
          <button className="btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn-primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save positions'}</button>
        </div>
      </div>
    </div>
  );
}
