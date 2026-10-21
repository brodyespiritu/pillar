import { useState } from 'react';
import { P, Icon } from '../../lib/icons';
import { initials, separateSpouses, familyMembers } from '../../lib/members';
import Segmented from '../../components/Segmented';
import '../care/Modal.css';
import '../../styles/sheetForm.css';
import './Members.css';

/*
 * Divorce (user, 2026-10-21: "add 'Divorce' option which separates them from
 * their spouse. If the family has children, ask where to move the children
 * under which person").
 *
 * Says who keeps the household and who starts their own, then asks, child by
 * child, which parent they go with. Nothing is chosen for a child ahead of time
 * — it is never right to guess — so Separate waits until each one is answered.
 */
const firstName = n => String(n || '').trim().split(/\s+/)[0] || n;

export default function DivorceSheet({ member, spouse, rows, onClose, onDone }) {
  /* The Head keeps the household when one of them is; otherwise the person
     this was opened from (separateSpouses makes them its Head). */
  const stayer = (spouse.family_position || '').toLowerCase() === 'head' ? spouse : member;
  const mover = stayer === member ? spouse : member;
  const children = familyMembers(rows, member).filter(f => (f.family_position || '').toLowerCase() === 'child');
  const parents = [stayer, mover].map(p => ({ key: p.id, label: firstName(p.name) }));

  const [childrenWith, setChildrenWith] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const allChosen = children.every(c => childrenWith[c.id]);

  async function separate() {
    setBusy(true); setError('');
    const { error: err, done } = await separateSpouses(stayer, mover, children, childrenWith);
    setBusy(false);
    if (err) {
      return setError(done
        ? `Only part of this was saved — ${mover.name} has their own household, but the rest was not: ${err.message}`
        : `Nothing was changed: ${err.message}`);
    }
    onDone();
  }

  return (
    <div className="modal-overlay" onClick={busy ? undefined : onClose}>
      <div className="modal sheet sf dv-sheet" onClick={e => e.stopPropagation()} role="dialog" aria-label="Divorce">
        <div className="modal-grab" />
        <div className="modal-head">
          <h2>Record a <em>divorce</em></h2>
          <button className="modal-x" onClick={onClose} disabled={busy} aria-label="Close"><Icon d={P.close} size={20} /></button>
        </div>

        <div className="modal-body">
          <p className="dv-lede">
            {member.name} and {spouse.name} stop sharing a household. Nothing is deleted.
          </p>

          <div className="dv-pair">
            {[stayer, mover].map(p => (
              <div key={p.id} className="dv-person">
                <span className="mp2-family-avatar">{p.photo_url ? <img src={p.photo_url} alt="" /> : <span>{initials(p.name)}</span>}</span>
                <span className="dv-person-text">
                  <span className="dv-person-name">{p.name}</span>
                  <span className="dv-person-what">{p === stayer ? `Keeps the ${p.family_name || 'household'}` : 'Heads a new household'}</span>
                </span>
              </div>
            ))}
          </div>

          {children.length > 0 && (
            <section className="dv-kids">
              <p className="gf-q">Where do the children go?</p>
              {children.map(c => (
                <div key={c.id} className="dv-kid">
                  <span className="mp2-family-avatar">{c.photo_url ? <img src={c.photo_url} alt="" /> : <span>{initials(c.name)}</span>}</span>
                  <span className="dv-kid-name">{c.name}</span>
                  <Segmented label={`Who ${c.name} goes with`} options={parents} value={childrenWith[c.id] || null}
                    onChange={id => setChildrenWith(w => ({ ...w, [c.id]: id }))} />
                </div>
              ))}
            </section>
          )}

          {error && <p className="modal-error">{error}</p>}
        </div>

        <div className="modal-foot">
          <button className="btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn-primary" onClick={separate} disabled={busy || !allChosen}
            title={allChosen ? undefined : 'Choose who each child goes with first'}>
            {busy ? 'Separating…' : 'Separate them'}
          </button>
        </div>
      </div>
    </div>
  );
}
