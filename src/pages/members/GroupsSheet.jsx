import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { P, Icon } from '../../lib/icons';
import { useAuth } from '../../context/AuthContext';
import { confirmDialog } from '../../lib/dialog';
import { flashSaved } from '../../lib/flash';
import { fetchEmailGroups, createGroup as createEmailGroup, addGroupEmail, removeGroupEmail, deleteGroup as deleteEmailGroup } from '../../lib/emailGroups';
import { fetchGroups as fetchTextGroups, fetchMemberships, addGroup as addTextGroup } from '../../lib/broadcast';
import { NEW_GROUP } from '../../lib/consent';
import { allGroups, inGroup } from '../../lib/members';
import '../care/Modal.css';
import '../../styles/sheetForm.css';
import './Members.css';

/*
 * Groups, in one place (user, 2026-10-26: "There are so many different routes
 * for groups. You can create a group in settings, in SMS, etc. How can we
 * minimize the different routes of creating groups." — step 1).
 *
 * Every group in Pillar, by name: its email list (Settings used to keep
 * these), its texting list (Texting), and its Directory members. Each is
 * still kept separately, so the same name can hold different people in each —
 * this is where that shows. Groups are made only here: New group, or + Email /
 * + Texting / + Directory on a group that doesn't have that part yet.
 *
 *   Email      opens here: add and remove addresses, or delete the list
 *   Texting    opens Texting's Groups, where approvals and the deacon check
 *              live; people are put in a texting group from their contact
 *   Directory  opens the Directory's editor (admins, as before), where the
 *              deacons' households are kept too
 *
 * The App's groups (classes and ministries shown in the church app) are a
 * different thing and stay under App.
 */

const validEmail = e => /\S+@\S+\.\S+/.test(String(e || '').trim());
const KINDS = [
  { key: 'email', label: 'Email' },
  { key: 'texting', label: 'Texting' },
  { key: 'directory', label: 'Directory' },
];

export default function GroupsSheet({ rows, isAdmin, onClose, onOpenDirectory }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState(null);            // { groups: { name: [rows] }, missing }
  const [texting, setTexting] = useState(null);        // { rows, missing, counts: Map(id → n) }
  const [making, setMaking] = useState(null);          // { name, kinds: Set }
  const [editing, setEditing] = useState('');          // the email list open, by name
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function load() {
    const [e, t, m] = await Promise.all([fetchEmailGroups(), fetchTextGroups(), fetchMemberships()]);
    const counts = new Map();
    for (const x of m) counts.set(x.group_id, (counts.get(x.group_id) || 0) + 1);
    setEmail(e);
    setTexting({ ...t, counts });
  }
  useEffect(() => { load(); }, []);

  /* One row per name, whatever the case it was typed in. New is a sign-up
     state that Texting keeps, not a group anyone makes, so it isn't here. */
  const groups = useMemo(() => {
    const by = new Map();
    const at = name => {
      const k = name.trim().toLowerCase();
      if (!by.has(k)) by.set(k, { name: name.trim(), email: null, texting: null, directory: null });
      return by.get(k);
    };
    for (const [n, list] of Object.entries(email?.groups || {})) at(n).email = { name: n, count: list.length };
    for (const g of texting?.rows || []) {
      if (g.name !== NEW_GROUP) at(g.name).texting = { id: g.id, name: g.name, count: texting.counts.get(g.id) || 0 };
    }
    for (const n of allGroups(rows)) at(n).directory = { name: n, count: rows.filter(m => inGroup(m, n)).length };
    return [...by.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [email, texting, rows]);

  const loading = email === null || texting === null;
  const taken = making && groups.some(g => g.name.toLowerCase() === making.name.trim().toLowerCase());

  /* Gives a group the part it doesn't have yet. */
  async function addKind(name, kind) {
    setError('');
    if (kind === 'directory') { onOpenDirectory(name); return true; }
    setBusy(true);
    const { error: err } = kind === 'email'
      ? await createEmailGroup(name, user?.id)
      : await addTextGroup({ owner: user?.id, name });
    setBusy(false);
    if (err) { setError(`Couldn't make the ${kind === 'email' ? 'email' : 'texting'} list for ${name}: ${err.message}`); return false; }
    await load();
    if (kind === 'email') setEditing(name);
    else flashSaved(`${name} can be texted now: add people from their contact in Texting`);
    return true;
  }

  async function create() {
    const name = making.name.trim();
    if (!name || taken || !making.kinds.size || busy) return;
    /* Email and texting first; the Directory part opens last, as it exists once someone is in it. */
    for (const k of ['email', 'texting']) {
      if (making.kinds.has(k) && !(await addKind(name, k))) return;
    }
    setMaking(null);
    if (making.kinds.has('directory')) onOpenDirectory(name);
    else if (!making.kinds.has('email')) flashSaved(`${name} made`);
  }

  function open(g, kind) {
    if (kind === 'email') setEditing(g.email.name);
    else if (kind === 'texting') navigate('/sms', { state: { tab: 'groups' } });
    else if (isAdmin) onOpenDirectory(g.directory.name);
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal sf mg-modal gr-modal" onClick={e => e.stopPropagation()} role="dialog" aria-label="Groups">
        <div className="modal-head">
          <h2>All <em>groups</em></h2>
          <button className="modal-x" onClick={onClose} aria-label="Close"><Icon d={P.close} size={20} /></button>
        </div>

        <div className="modal-body mg-body" key={editing || 'all'}>
          {editing ? (
            <EmailList name={editing} list={email?.groups?.[editing] || []} reload={load}
              onBack={() => setEditing('')} onDeleted={() => { setEditing(''); load(); }} />
          ) : (<>
            <p className="gr-lede">
              Every group in Pillar, in one place, and the only place to make one. A group can have an email list,
              a texting list and people in the Directory. For now each is kept on its own, so they can hold different people.
            </p>

            {making ? (
              <form className="gr-new" onSubmit={e => { e.preventDefault(); create(); }}>
                <input value={making.name} maxLength={60} autoFocus placeholder="Group name, e.g. Ushers" aria-label="Group name"
                  onChange={e => setMaking(m => ({ ...m, name: e.target.value }))} />
                {taken && <p className="gr-why">There’s already a group called {making.name.trim()}. Add to it below.</p>}
                <div className="gr-kinds" role="group" aria-label="What it’s for">
                  <span>For</span>
                  {KINDS.filter(k => k.key !== 'directory' || isAdmin).map(k => (
                    <button key={k.key} type="button" aria-pressed={making.kinds.has(k.key)}
                      className={`mg-pill${making.kinds.has(k.key) ? ' on' : ''}`}
                      onClick={() => setMaking(m => { const kinds = new Set(m.kinds); kinds.has(k.key) ? kinds.delete(k.key) : kinds.add(k.key); return { ...m, kinds }; })}>
                      {k.label}
                    </button>
                  ))}
                </div>
                <div className="gr-new-foot">
                  <button type="button" className="btn-ghost" onClick={() => setMaking(null)} disabled={busy}>Cancel</button>
                  <button type="submit" className="btn-primary" disabled={busy || !making.name.trim() || taken || !making.kinds.size}>
                    {busy ? 'Making…' : 'Make group'}
                  </button>
                </div>
              </form>
            ) : (
              <button type="button" className="mg-pill add gr-new-btn" onClick={() => { setError(''); setMaking({ name: '', kinds: new Set(['email']) }); }}>
                <Icon d={P.plus} size={14} />New group
              </button>
            )}

            {error && <p className="modal-error">{error}</p>}

            {loading ? (
              <p className="mg-empty">Loading groups…</p>
            ) : !groups.length ? (
              <p className="mg-empty">No groups yet.</p>
            ) : (
              <ul className="gr-list">
                {groups.map(g => (
                  <li key={g.name} className="gr-row">
                    <span className="gr-name">{g.name}</span>
                    <span className="gr-parts">
                      {KINDS.map(k => {
                        const part = g[k.key];
                        if (part) {
                          const can = k.key !== 'directory' || isAdmin;
                          return (
                            <button key={k.key} type="button" className="gr-part" disabled={!can || busy}
                              onClick={() => open(g, k.key)} aria-label={`${g.name}: ${k.label}, ${part.count}`}>
                              {k.label}<b>{part.count}</b>
                            </button>
                          );
                        }
                        if (k.key === 'directory' && !isAdmin) return null;
                        if (k.key === 'email' && email?.missing) return null;
                        if (k.key === 'texting' && texting?.missing) return null;
                        return (
                          <button key={k.key} type="button" className="gr-part add" disabled={busy}
                            onClick={() => addKind(g.name, k.key)} aria-label={`Give ${g.name} ${k.label === 'Email' ? 'an' : 'a'} ${k.label.toLowerCase()} list`}>
                            <Icon d={P.plus} size={12} />{k.label}
                          </button>
                        );
                      })}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </>)}
        </div>

        <div className="modal-foot">
          <button className="btn-primary" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}

/* One group's email list: who is on it, adding someone, and deleting the list. */
function EmailList({ name, list, reload, onBack, onDeleted }) {
  const [who, setWho] = useState('');
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const whoRef = useRef(null);
  const sorted = [...list].sort((a, b) => (a.name || a.email || '').localeCompare(b.name || b.email || ''));

  async function add() {
    if (!validEmail(address) || busy) return;
    if (list.some(r => (r.email || '').trim().toLowerCase() === address.trim().toLowerCase())) {
      setError(`${address.trim()} is already on ${name}.`); return;
    }
    setBusy(true); setError('');
    const { error: err } = await addGroupEmail({ group_name: name, email: address, name: who });
    setBusy(false);
    if (err) { setError(`Couldn't add ${address.trim()}: ${err.message}`); return; }
    setWho(''); setAddress('');
    await reload();
    whoRef.current?.focus();
  }
  async function remove(r) {
    setBusy(true); await removeGroupEmail(r.id); await reload(); setBusy(false);
  }
  async function removeList() {
    if (!(await confirmDialog({
      title: `Delete the ${name} email list?`,
      message: `All ${list.length} ${list.length === 1 ? 'address comes' : 'addresses come'} off it. Its texting list and Directory members, if it has them, stay.`,
      confirmLabel: 'Delete email list', danger: true,
    }))) return;
    setBusy(true); await deleteEmailGroup(name); setBusy(false);
    onDeleted();
  }

  return (<>
    <div className="mg-deacon">
      <button type="button" className="mg-back" onClick={onBack}><Icon d={P.chevL} size={16} />All groups</button>
      <h3>{name}</h3>
      <p>Email list · {list.length} {list.length === 1 ? 'address' : 'addresses'}</p>
    </div>

    <form className="gr-add" onSubmit={e => { e.preventDefault(); add(); }}>
      <input ref={whoRef} value={who} onChange={e => setWho(e.target.value)} placeholder="Name" aria-label="Their name" />
      <input type="email" value={address} onChange={e => setAddress(e.target.value)} placeholder="email@example.com" aria-label="Their email" />
      <button type="submit" className="btn-primary" disabled={busy || !validEmail(address)}><Icon d={P.plus} size={14} />Add</button>
    </form>
    {error && <p className="modal-error">{error}</p>}

    {sorted.length === 0 ? (
      <p className="mg-empty">No one on {name}’s email list yet.</p>
    ) : (
      <ul className="mg-list">
        {sorted.map(r => (
          <li key={r.id} className="mg-row">
            <span className="mg-row-main">
              <span className="mg-row-name">{r.name || r.email}</span>
              {r.name && <span className="mg-row-meta">{r.email}</span>}
            </span>
            <button type="button" className="mg-remove" disabled={busy} aria-label={`Take ${r.name || r.email} off ${name}`}
              title="Take off the list" onClick={() => remove(r)}>
              <Icon d={P.close} size={15} />
            </button>
          </li>
        ))}
      </ul>
    )}

    <button type="button" className="gr-delete" onClick={removeList} disabled={busy}>
      <Icon d={P.trash} size={14} />Delete the {name} email list
    </button>
  </>);
}
