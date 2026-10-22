import { useState, useMemo, useRef } from 'react';
import { P, Icon } from '../../lib/icons';
import { promptDialog } from '../../lib/dialog';
import {
  allGroups, inGroup, addToGroup, removeFromGroup,
  setDeaconForFamily, assignedToDeacon, deaconOf, groupByFamily, DEACON_GROUP,
} from '../../lib/members';
import '../care/Modal.css';
import '../../styles/sheetForm.css';
import './Members.css';

/* Manage Groups — create groups, add/remove members, and (for Deacons)
   assign households to each deacon. Groups are stored as member tags.

   One column (user, 2026-10-22: "redesign this card to make it more
   simple"): the groups as pills across the top, then one list — the group's
   people. A deacon opens in place of the list with the households they
   shepherd, and a back button returns to the group, rather than a third
   column beside it. */
export default function ManageGroupsModal({ rows, onClose, onChanged, onImport }) {
  const groups = useMemo(() => allGroups(rows), [rows]);
  const [selected, setSelected] = useState(groups.find(g => g.toLowerCase() === DEACON_GROUP.toLowerCase()) || groups[0] || DEACON_GROUP);
  const [busy, setBusy] = useState(false);
  /* The deacon whose households are open, in place of the group's list. */
  const [deaconId, setDeaconId] = useState('');

  const displayGroups = useMemo(
    () => [...new Set([...groups, selected].filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [groups, selected],
  );
  const isDeacons = selected.toLowerCase() === DEACON_GROUP.toLowerCase();
  const groupMembers = useMemo(
    () => rows.filter(m => inGroup(m, selected)).sort((a, b) => (a.name || '').localeCompare(b.name || '')),
    [rows, selected],
  );
  const deacon = isDeacons ? groupMembers.find(m => m.id === deaconId) : null;

  async function run(fn) { setBusy(true); await fn(); setBusy(false); onChanged(); }

  async function newGroup() {
    const name = await promptDialog({ title: 'New group', message: 'Name this group (e.g. Deacons, Choir, Ushers).', placeholder: 'Group name', confirmLabel: 'Create' });
    if (name && name.trim()) { setSelected(name.trim()); setDeaconId(''); }
  }

  const pick = g => { setSelected(g); setDeaconId(''); };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal sf mg-modal" onClick={e => e.stopPropagation()} role="dialog" aria-label="Manage groups">
        <div className="modal-head">
          <h2>Manage <em>groups</em></h2>
          <button className="modal-x" onClick={onClose} aria-label="Close"><Icon d={P.close} size={20} /></button>
        </div>

        <div className="mg-groups" role="tablist" aria-label="Groups">
          {displayGroups.map(g => (
            <button key={g} type="button" role="tab" aria-selected={g === selected}
              className={`mg-pill${g === selected ? ' on' : ''}`} onClick={() => pick(g)}>
              {g}<span className="mg-pill-n">{rows.filter(m => inGroup(m, g)).length}</span>
            </button>
          ))}
          <button type="button" className="mg-pill add" onClick={newGroup}><Icon d={P.plus} size={14} />New group</button>
        </div>

        <div className="modal-body mg-body" key={deacon ? deacon.id : selected}>
          {deacon ? (
            <Households rows={rows} deacon={deacon} busy={busy} run={run} onBack={() => setDeaconId('')} />
          ) : (<>
            <AddSearch
              placeholder={`Add someone to ${selected}`}
              options={q => rows.filter(m => (m.name || '').toLowerCase().includes(q) && !inGroup(m, selected))}
              busy={busy}
              onPick={m => run(() => addToGroup(m, selected))} />

            {groupMembers.length === 0 ? (
              <p className="mg-empty">No one in {selected} yet.</p>
            ) : (
              <ul className="mg-list">
                {groupMembers.map(m => {
                  const n = isDeacons ? groupByFamily(assignedToDeacon(rows, m.id)).length : 0;
                  return (
                    <li key={m.id} className="mg-row">
                      {isDeacons ? (
                        <button type="button" className="mg-row-main" onClick={() => setDeaconId(m.id)}>
                          <span className="mg-row-name">{m.name}</span>
                          <span className={`mg-row-meta${n ? '' : ' none'}`}>{n ? `${n} ${n === 1 ? 'household' : 'households'}` : 'No households'}</span>
                          <Icon d={P.chevR} size={16} />
                        </button>
                      ) : (
                        <span className="mg-row-main"><span className="mg-row-name">{m.name}</span></span>
                      )}
                      <button type="button" className="mg-remove" disabled={busy} aria-label={`Remove ${m.name} from ${selected}`}
                        title="Remove from group" onClick={() => run(() => removeFromGroup(m, selected))}>
                        <Icon d={P.close} size={15} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </>)}
        </div>

        <div className="modal-foot">
          {onImport && <button className="btn-ghost mg-import" onClick={onImport}>Import CSV</button>}
          <button className="btn-primary" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}

/* The households one deacon shepherds. Adding anyone brings their whole household. */
function Households({ rows, deacon, busy, run, onBack }) {
  const families = useMemo(() => groupByFamily(assignedToDeacon(rows, deacon.id)), [rows, deacon.id]);
  return (<>
    <div className="mg-deacon">
      <button type="button" className="mg-back" onClick={onBack}><Icon d={P.chevL} size={16} />{DEACON_GROUP}</button>
      <h3>{deacon.name}</h3>
      <p>{families.length} {families.length === 1 ? 'household' : 'households'}</p>
    </div>

    <AddSearch
      placeholder="Add a household — search anyone in it"
      options={q => rows.filter(m => (m.name || '').toLowerCase().includes(q) && m.id !== deacon.id && m.deacon_id !== deacon.id)}
      note={m => { const d = deaconOf(rows, m); return d ? `now with ${d.name}` : ''; }}
      busy={busy}
      onPick={m => run(() => setDeaconForFamily(rows, m, deacon.id))} />

    {families.length === 0 ? (
      <p className="mg-empty">No households yet.</p>
    ) : (
      <ul className="mg-list">
        {families.map(g => (
          <li key={g.key} className="mg-row">
            <span className="mg-row-main">
              <span className="mg-row-name">{g.label}</span>
              {g.members.length > 1 && <span className="mg-row-meta">{g.members.length} people</span>}
            </span>
            <button type="button" className="mg-remove" disabled={busy} aria-label={`Unassign ${g.label}`}
              title="Unassign household" onClick={() => run(() => setDeaconForFamily(rows, g.head, null))}>
              <Icon d={P.close} size={15} />
            </button>
          </li>
        ))}
      </ul>
    )}
  </>);
}

/* A filled search field; matches drop down beneath it and a pick clears it. */
function AddSearch({ placeholder, options, note, busy, onPick }) {
  const [q, setQ] = useState('');
  const input = useRef(null);
  const needle = q.trim().toLowerCase();
  const matches = needle ? options(needle).slice(0, 8) : [];
  return (
    <div className="mg-add">
      <Icon d={P.search} size={16} className="mg-add-ic" />
      <input ref={input} value={q} onChange={e => setQ(e.target.value)} placeholder={placeholder} aria-label={placeholder}
        onKeyDown={e => { if (e.key === 'Escape' && q) { e.stopPropagation(); setQ(''); } }} />
      {matches.length > 0 && (
        <div className="mg-add-menu">
          {matches.map(m => (
            <button key={m.id} type="button" className="mg-add-item" disabled={busy}
              onClick={() => { setQ(''); onPick(m); input.current?.focus(); }}>
              <span>{m.name}{note?.(m) && <em>{note(m)}</em>}</span><Icon d={P.plus} size={14} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
