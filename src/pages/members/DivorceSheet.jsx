import { useState } from 'react';
import { P, Icon } from '../../lib/icons';
import { initials, separateSpouses, familyMembers, isChildMember } from '../../lib/members';
import Segmented from '../../components/Segmented';
import '../care/Modal.css';
import '../../styles/sheetForm.css';
import './Members.css';

/*
 * Divorce (user, 2026-10-21: "add 'Divorce' option which separates them from
 * their spouse. If the family has children, ask where to move the children
 * under which person").
 *
 * Two questions at most. Who they are separating from — asked only when the
 * household has more than one other grown-up, since most of the directory
 * carries no Head or Spouse to tell — then, person by person, which of the two
 * everyone else in the household goes with. Nothing is chosen ahead of time;
 * it is never right to guess, so Separate waits until each one is answered.
 */
const firstName = n => String(n || '').trim().split(/\s+/)[0] || n;
/* "the Quill household", "the Lindqvist Family", or just "the household". */
const householdOf = p => {
  const name = String(p.family_name || '').trim();
  return !name ? 'the household' : /family$/i.test(name) ? `the ${name}` : `the ${name} household`;
};
const Avatar = ({ m }) => (
  <span className="mp2-family-avatar">{m.photo_url ? <img src={m.photo_url} alt="" /> : <span>{initials(m.name)}</span>}</span>
);

export default function DivorceSheet({ member, partners, rows, onClose, onDone }) {
  const [spouseId, setSpouseId] = useState(partners.length === 1 ? partners[0].id : null);
  const [goesWith, setGoesWith] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const spouse = partners.find(p => p.id === spouseId) || null;
  /* The Head keeps the household when one of them is; otherwise the person
     this was opened from (separateSpouses makes them its Head). */
  const stayer = spouse && (spouse.family_position || '').trim().toLowerCase() === 'head' ? spouse : member;
  const mover = spouse && (stayer === member ? spouse : member);
  const others = spouse ? familyMembers(rows, member).filter(m => m.id !== spouse.id) : [];
  const allChildren = others.length > 0 && others.every(isChildMember);
  const parents = spouse ? [stayer, mover].map(p => ({ key: p.id, label: firstName(p.name) })) : [];
  const ready = !!spouse && others.every(o => goesWith[o.id]);

  function pickSpouse(id) {
    setSpouseId(id);
    setGoesWith({});
  }

  async function separate() {
    setBusy(true); setError('');
    const { error: err, done } = await separateSpouses(stayer, mover, others, goesWith);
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
          {partners.length > 1 && (<>
            <p className="gf-q">Who is {firstName(member.name)} separating from?</p>
            <div className="dv-choose" role="radiogroup" aria-label="Separating from">
              {partners.map(p => (
                <button key={p.id} type="button" role="radio" aria-checked={p.id === spouseId}
                  className={`dv-person pick${p.id === spouseId ? ' on' : ''}`} onClick={() => pickSpouse(p.id)}>
                  <Avatar m={p} />
                  <span className="dv-person-text">
                    <span className="dv-person-name">{p.name}</span>
                    {p.family_position && <span className="dv-person-what">{p.family_position}</span>}
                  </span>
                  {p.id === spouseId && <Icon d={P.check} size={18} className="dv-tick" />}
                </button>
              ))}
            </div>
          </>)}

          {spouse && (<>
            <p className="dv-lede">{member.name} and {spouse.name} stop sharing a household. Nothing is deleted.</p>
            <div className="dv-pair">
              {[stayer, mover].map(p => (
                <div key={p.id} className="dv-person">
                  <Avatar m={p} />
                  <span className="dv-person-text">
                    <span className="dv-person-name">{p.name}</span>
                    <span className="dv-person-what">{p === stayer ? `Keeps ${householdOf(p)}` : 'Heads a new household'}</span>
                  </span>
                </div>
              ))}
            </div>
          </>)}

          {others.length > 0 && (
            <section className="dv-kids">
              <p className="gf-q">{allChildren ? 'Where do the children go?' : 'Where does everyone else go?'}</p>
              {others.map(o => (
                <div key={o.id} className="dv-kid">
                  <Avatar m={o} />
                  <span className="dv-kid-name">{o.name}</span>
                  <Segmented label={`Who ${o.name} goes with`} options={parents} value={goesWith[o.id] || null}
                    onChange={id => setGoesWith(w => ({ ...w, [o.id]: id }))} />
                </div>
              ))}
            </section>
          )}

          {error && <p className="modal-error">{error}</p>}
        </div>

        <div className="modal-foot">
          <button className="btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn-primary" onClick={separate} disabled={busy || !ready}
            title={ready ? undefined : spouse ? 'Choose who each person goes with first' : 'Choose who they are separating from first'}>
            {busy ? 'Separating…' : 'Separate them'}
          </button>
        </div>
      </div>
    </div>
  );
}
