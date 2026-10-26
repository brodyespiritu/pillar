import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import TopNav from '../../components/TopNav';
import { P, Icon } from '../../lib/icons';
import { useAuth } from '../../context/AuthContext';
import { normalizeRole } from '../../lib/admin';
import { confirmDialog } from '../../lib/dialog';
import { flashSaved } from '../../lib/flash';
import { fetchEmailGroups, createGroup as createEmailGroup, addGroupEmail, removeGroupEmail, deleteGroup as deleteEmailGroup } from '../../lib/emailGroups';
import { fetchGroups as fetchTextGroups, fetchMemberships, fetchContacts, addGroup as addTextGroup } from '../../lib/broadcast';
import { NEW_GROUP } from '../../lib/consent';
import { fetchChurchMembers, allGroups, inGroup, initials } from '../../lib/members';
import { formatPhone } from '../../lib/conversations';
import ManageGroupsModal from '../members/ManageGroupsModal';
import './ChurchGroups.css';

/*
 * Groups, a page of its own (user, 2026-10-26: "make 'Groups' a separate page
 * and on the main menu. Instead of email in the big section on the menu,
 * replace it with Groups"), and simpler, to see who is in what group (user:
 * "Change the design of this card to make it more simple and to look at who is
 * in what group").
 *
 * The groups down the left, each with how many people are in it. Pick one and
 * its people fill the right: each person once, with their email and phone, and
 * — when the group is used more than one way — which of its lists they're on
 * (Email, Text, Directory). A group's email list, texting list and Directory
 * members are still kept apart (step 1 of bringing them together), so the
 * same group can hold different people in each; this is where that shows.
 *
 * Groups are made only here. The email list is edited here; texting people are
 * put in a group from their contact in Texting; the Directory's members are
 * edited in the Directory's editor (admins), opened from here. The App's groups
 * (classes and ministries shown in the church app) are a different thing and
 * stay under App.
 */

const lower = s => String(s || '').trim().toLowerCase();
const last10 = p => String(p || '').replace(/\D/g, '').slice(-10);
const validEmail = e => /\S+@\S+\.\S+/.test(String(e || '').trim());
const PARTS = [
  { key: 'email', label: 'Email', tag: 'Email' },
  { key: 'texting', label: 'Texting', tag: 'Text' },
  { key: 'directory', label: 'Directory', tag: 'Directory' },
];

/* Everyone in a group, once each: matched across its lists by email, phone, or name. */
function peopleIn(g, data) {
  const people = [];
  const put = (name, email, phone, on, extra = {}) => {
    const e = lower(email), p = last10(phone), n = lower(name);
    let x = people.find(y => (e && y.emails.has(e)) || (p.length === 10 && y.phones.has(p)) || (n && lower(y.name) === n));
    if (!x) {
      x = { key: `${on}-${people.length}`, name: String(name || '').trim(), emails: new Set(), phones: new Set(), email: '', phone: '', on: new Set() };
      people.push(x);
    }
    if (e) { x.emails.add(e); x.email ||= String(email).trim(); }
    if (p.length === 10) { x.phones.add(p); x.phone ||= phone; }
    if (!x.name && name) x.name = String(name).trim();
    x.on.add(on);
    Object.assign(x, extra);
  };
  if (g.directory) {
    for (const m of data.directory.filter(m => inGroup(m, g.directory.name))) put(m.name, m.email, m.phone, 'directory');
  }
  if (g.texting) {
    const ids = new Set(data.memberships.filter(x => x.group_id === g.texting.id).map(x => x.contact_id));
    for (const c of data.contacts.filter(c => ids.has(c.id))) put(c.name, '', c.phone, 'texting');
  }
  if (g.email) {
    for (const r of data.email.groups[g.email.name] || []) put(r.name, r.email, '', 'email', { emailRow: r });
  }
  for (const x of people) x.name ||= x.email || formatPhone(x.phone) || 'Unknown';
  return people.sort((a, b) => a.name.localeCompare(b.name));
}

export default function ChurchGroupsPage() {
  const { user, profile } = useAuth();
  const isAdmin = normalizeRole(profile?.role) === 'Admin';
  const [data, setData] = useState(null);
  const [picked, setPicked] = useState('');
  const [making, setMaking] = useState(null);          // { name, kinds: Set } while a group is being made
  const [directoryGroup, setDirectoryGroup] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function load() {
    const [email, texting, memberships, contacts, directory] = await Promise.all([
      fetchEmailGroups(), fetchTextGroups(), fetchMemberships(), fetchContacts(), fetchChurchMembers(),
    ]);
    setData({ email, texting, memberships, contacts: contacts.rows || [], directory: directory.rows || [] });
  }
  useEffect(() => { load(); }, []);

  /* One row per name, whatever the case it was typed in. New is a sign-up state that Texting
     keeps, not a group anyone makes, so it isn't here. */
  const groups = useMemo(() => {
    if (!data) return [];
    const by = new Map();
    const at = name => {
      const k = lower(name);
      if (!by.has(k)) by.set(k, { name: String(name).trim(), email: null, texting: null, directory: null });
      return by.get(k);
    };
    for (const n of Object.keys(data.email.groups || {})) at(n).email = { name: n };
    for (const g of data.texting.rows || []) if (g.name !== NEW_GROUP) at(g.name).texting = { id: g.id, name: g.name };
    for (const n of allGroups(data.directory)) at(n).directory = { name: n };
    return [...by.values()].sort((a, b) => a.name.localeCompare(b.name))
      .map(g => ({ ...g, people: peopleIn(g, data) }));
  }, [data]);

  const group = groups.find(g => g.name === picked) || null;
  /* A wide screen opens on the first group; a phone starts on the list. */
  useEffect(() => {
    if (!picked && groups.length && window.matchMedia?.('(min-width: 901px)').matches) setPicked(groups[0].name);
  }, [groups, picked]);

  const taken = making && groups.some(g => lower(g.name) === lower(making.name));

  /* Gives a group a list it doesn't have yet. */
  async function addPart(name, kind) {
    setError('');
    if (kind === 'directory') { setDirectoryGroup(name); return true; }
    setBusy(true);
    const { error: err } = kind === 'email' ? await createEmailGroup(name, user?.id) : await addTextGroup({ owner: user?.id, name });
    setBusy(false);
    if (err) { setError(`Couldn't add ${kind === 'email' ? 'an email' : 'a texting'} list to ${name}: ${err.message}`); return false; }
    await load();
    if (kind === 'texting') flashSaved('Texting list added');
    return true;
  }

  async function create(e) {
    e.preventDefault();
    const name = making.name.trim();
    if (!name || taken || !making.kinds.size || busy) return;
    for (const k of ['email', 'texting']) {
      if (making.kinds.has(k) && !(await addPart(name, k))) return;
    }
    setMaking(null);
    setPicked(name);
    if (making.kinds.has('directory')) setDirectoryGroup(name);
    else flashSaved(`${name} made`);
  }

  return (
    <div className="cg-wrap">
      <TopNav />
      <main className="cg-scroll">
        <div className={`cg-container${group ? ' picked' : ''}`}>
          <header className="cg-hero">
            <span className="cg-pill">My Church</span>
            <h1 className="cg-title">Church <em>Groups</em></h1>
          </header>

          {error && <p className="cg-error" role="alert">{error}</p>}

          <div className="cg-body">
            {/* ── The groups ── */}
            <aside className="cg-list" aria-label="Groups">
              {making ? (
                <form className="cg-new" onSubmit={create}>
                  <input value={making.name} maxLength={60} autoFocus placeholder="Group name" aria-label="Group name"
                    onChange={e => setMaking(m => ({ ...m, name: e.target.value }))} />
                  {taken && <p className="cg-why">There’s already a group called {making.name.trim()}.</p>}
                  <div className="cg-kinds" role="group" aria-label="What it’s for">
                    {PARTS.filter(k => k.key !== 'directory' || isAdmin).map(k => (
                      <button key={k.key} type="button" aria-pressed={making.kinds.has(k.key)}
                        className={`cg-kind${making.kinds.has(k.key) ? ' on' : ''}`}
                        onClick={() => setMaking(m => {
                          const kinds = new Set(m.kinds);
                          if (kinds.has(k.key)) kinds.delete(k.key); else kinds.add(k.key);
                          return { ...m, kinds };
                        })}>
                        {k.label}
                      </button>
                    ))}
                  </div>
                  <div className="cg-new-foot">
                    <button type="button" className="cg-btn ghost" onClick={() => setMaking(null)} disabled={busy}>Cancel</button>
                    <button type="submit" className="cg-btn" disabled={busy || !making.name.trim() || taken || !making.kinds.size}>
                      {busy ? 'Making…' : 'Make group'}
                    </button>
                  </div>
                </form>
              ) : (
                <button type="button" className="cg-new-btn" onClick={() => { setError(''); setMaking({ name: '', kinds: new Set(['email']) }); }}>
                  <Icon d={P.plus} size={16} />New group
                </button>
              )}

              {!data ? (
                <p className="cg-muted">Loading groups…</p>
              ) : !groups.length ? (
                <p className="cg-muted">No groups yet.</p>
              ) : (
                <ul className="cg-groups">
                  {groups.map(g => (
                    <li key={g.name}>
                      <button type="button" className={`cg-group${g.name === picked ? ' on' : ''}`} onClick={() => setPicked(g.name)}
                        aria-current={g.name === picked ? 'true' : undefined}>
                        <span className="cg-group-name">{g.name}</span>
                        <span className="cg-group-n">{g.people.length}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </aside>

            {/* ── Who is in it ── */}
            {group && (
              <section className="cg-detail" aria-label={group.name}>
                <GroupDetail key={group.name} group={group} isAdmin={isAdmin} busy={busy} reload={load}
                  onBack={() => setPicked('')} onAddPart={kind => addPart(group.name, kind)}
                  onEditDirectory={() => setDirectoryGroup(group.directory?.name || group.name)} />
              </section>
            )}
          </div>
        </div>
      </main>

      {directoryGroup && isAdmin && data && (
        <ManageGroupsModal rows={data.directory} initial={directoryGroup}
          onClose={() => { setDirectoryGroup(null); load(); }} onChanged={load} />
      )}
    </div>
  );
}

function GroupDetail({ group, isAdmin, busy, reload, onBack, onAddPart, onEditDirectory }) {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [who, setWho] = useState('');
  const [address, setAddress] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const whoRef = useRef(null);

  const has = PARTS.filter(p => group[p.key]);
  const missing = PARTS.filter(p => !group[p.key] && (p.key !== 'directory' || isAdmin));
  const several = has.length > 1;
  const needle = lower(q);
  const shown = needle
    ? group.people.filter(p => [p.name, p.email, p.phone].some(v => lower(v).includes(needle)))
    : group.people;
  const count = kind => group.people.filter(p => p.on.has(kind)).length;

  async function addEmail(e) {
    e.preventDefault();
    if (!validEmail(address) || working) return;
    if (group.people.some(p => p.on.has('email') && p.emails.has(lower(address)))) {
      setError(`${address.trim()} is already on the ${group.name} email list.`); return;
    }
    setWorking(true); setError('');
    const { error: err } = await addGroupEmail({ group_name: group.email.name, email: address, name: who });
    setWorking(false);
    if (err) { setError(`Couldn't add ${address.trim()}: ${err.message}`); return; }
    setWho(''); setAddress('');
    await reload();
    whoRef.current?.focus();
  }
  async function takeOff(p) {
    if (!(await confirmDialog({
      title: `Take ${p.name} off the ${group.name} email list?`,
      confirmLabel: 'Take off',
    }))) return;
    setWorking(true); await removeGroupEmail(p.emailRow.id); await reload(); setWorking(false);
  }
  async function deleteList() {
    if (!(await confirmDialog({
      title: `Delete the ${group.name} email list?`,
      confirmLabel: 'Delete email list', danger: true,
    }))) return;
    setWorking(true); await deleteEmailGroup(group.email.name); await reload(); setWorking(false);
  }

  return (<>
    <div className="cg-detail-head">
      <button type="button" className="cg-back" onClick={onBack}><Icon d={P.chevL} size={16} />All groups</button>
      <h2>{group.name}</h2>
      <p className="cg-sub">
        {group.people.length} {group.people.length === 1 ? 'person' : 'people'}
        {has.length > 0 && <> · {has.map(p => `${p.label}${several ? ` ${count(p.key)}` : ''}`).join(' · ')}</>}
      </p>
    </div>

    {/* What can be done with this group, plainly */}
    <div className="cg-actions">
      {group.texting && (
        <button type="button" className="cg-btn ghost" onClick={() => navigate('/sms', { state: { tab: 'contacts' } })}>
          <Icon d={P.chat} size={15} />Add people to texting
        </button>
      )}
      {group.directory && isAdmin && (
        <button type="button" className="cg-btn ghost" onClick={onEditDirectory}><Icon d={P.person} size={15} />Edit Directory members</button>
      )}
      {missing.map(p => (
        <button key={p.key} type="button" className="cg-btn add" disabled={busy || working} onClick={() => onAddPart(p.key)}>
          <Icon d={P.plus} size={14} />Use for {p.label === 'Directory' ? 'the Directory' : p.label.toLowerCase()}
        </button>
      ))}
    </div>

    {group.email && (
      <form className="cg-add" onSubmit={addEmail}>
        <input ref={whoRef} value={who} onChange={e => setWho(e.target.value)} placeholder="Name" aria-label="Their name" />
        <input type="email" value={address} onChange={e => setAddress(e.target.value)} placeholder="email@example.com" aria-label="Their email" />
        <button type="submit" className="cg-btn" disabled={working || !validEmail(address)}><Icon d={P.plus} size={14} />Add to email list</button>
      </form>
    )}
    {error && <p className="cg-error" role="alert">{error}</p>}

    {group.people.length > 8 && (
      <div className="cg-search">
        <Icon d={P.search} size={16} />
        <input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder={`Search ${group.name}`} aria-label={`Search ${group.name}`} />
      </div>
    )}

    {group.people.length === 0 ? (
      <p className="cg-muted">No one yet</p>
    ) : shown.length === 0 ? (
      <p className="cg-muted">No matches</p>
    ) : (
      <ul className="cg-people">
        {shown.map(p => (
          <li key={p.key} className="cg-person">
            <span className="cg-avatar" aria-hidden>{initials(p.name)}</span>
            <span className="cg-person-text">
              <b>{p.name}</b>
              {(p.email || p.phone) && <span>{[p.email, p.phone && formatPhone(p.phone)].filter(Boolean).join(' · ')}</span>}
            </span>
            {several && (
              <span className="cg-tags">
                {PARTS.filter(k => group[k.key]).map(k => (
                  <span key={k.key} className={`cg-tag${p.on.has(k.key) ? ' on' : ''}`} title={p.on.has(k.key) ? `On the ${k.label.toLowerCase()} list` : `Not on the ${k.label.toLowerCase()} list`}>
                    {k.tag}
                  </span>
                ))}
              </span>
            )}
            {p.emailRow && (
              <button type="button" className="cg-remove" disabled={working} onClick={() => takeOff(p)}
                aria-label={`Take ${p.name} off the ${group.name} email list`} title="Take off the email list">
                <Icon d={P.close} size={15} />
              </button>
            )}
          </li>
        ))}
      </ul>
    )}

    {group.email && (
      <button type="button" className="cg-delete" onClick={deleteList} disabled={working}>
        <Icon d={P.trash} size={14} />Delete the {group.name} email list
      </button>
    )}
  </>);
}
