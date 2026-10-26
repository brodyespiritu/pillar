import { useEffect, useMemo, useRef, useState } from 'react';
import TopNav from '../../components/TopNav';
import { P, Icon } from '../../lib/icons';
import { useAuth } from '../../context/AuthContext';
import { normalizeRole } from '../../lib/admin';
import { confirmDialog, alertDialog } from '../../lib/dialog';
import { flashSaved } from '../../lib/flash';
import {
  fetchEmailGroups, createGroup as createEmailGroup, addGroupEmail, removeGroupEmail,
  renameGroup as renameEmailGroup, deleteGroup as deleteEmailGroup,
} from '../../lib/emailGroups';
import {
  fetchGroups as fetchTextGroups, fetchMemberships, fetchContacts, addGroup as addTextGroup,
  renameGroup as renameTextGroup, deleteGroup as deleteTextGroup, addToTextGroup, removeFromTextGroup,
} from '../../lib/broadcast';
import { NEW_GROUP } from '../../lib/consent';
import {
  fetchChurchMembers, allGroups, inGroup, initials, addToGroup, removeFromGroup, renameDirectoryGroup, clearDirectoryGroup, DEACON_GROUP,
} from '../../lib/members';
import { CARE_TEAM } from '../../lib/careEmails';
import { fetchScheduledPrayer, whenLabel } from '../../lib/scheduledEmails';
import { lastGroup, rememberGroup } from '../../lib/prayerList';
import { formatPhone } from '../../lib/conversations';
import ManageGroupsModal from '../members/ManageGroupsModal';
import EditGroupSheet from './EditGroupSheet';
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
 * Groups are made only here, and members added to them in Edit. Pointing at
 * anyone shows an × that takes them out of the group — off every one of its
 * lists they're on (user, 2026-10-26: "this is for all church groups. Its not
 * just for emails"). The App's groups
 * (classes and ministries shown in the church app) are a different thing and
 * stay under App.
 *
 * Everything else a group can do is in the round ⋯ beside its name (user,
 * 2026-10-26: "Can we streamline this and put everything in the three dot
 * icon?"): Edit (EditGroupSheet — rename it, add members) and Delete group. And everything moves (user: "make sure everything is animated"):
 * the navy slides to the group picked, the group's people rise in, someone
 * taken off folds away, and on a phone the group slides in over the list.
 */

const lower = s => String(s || '').trim().toLowerCase();
const last10 = p => String(p || '').replace(/\D/g, '').slice(-10);
const validEmail = e => /\S+@\S+\.\S+/.test(String(e || '').trim());
const wait = ms => new Promise(r => setTimeout(r, ms));
const FOLD_MS = 360;   // a row folding away, as .cg-person.leaving
const GLIDE_MS = 380;  // the navy sliding between groups, as .cg-group's colour
const PARTS = [
  { key: 'email', label: 'Email', tag: 'Email' },
  { key: 'texting', label: 'Texting', tag: 'Text' },
  { key: 'directory', label: 'Directory', tag: 'Directory' },
];
/* Groups Pillar itself sends to or reads by name — care emails, the greeter
   recap, deacons' households. They keep their name and can't be deleted here. */
const KEPT = new Set([lower(CARE_TEAM), 'greeters', lower(DEACON_GROUP)]);
const nPeople = n => `${n} ${n === 1 ? 'person' : 'people'}`;
const and = xs => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/* Everyone in a group, once each: matched across its lists by email, phone, or
   name, with what puts them on each list — their email rows, their texting
   contacts, their Directory entries — so they can be taken off again. */
function peopleIn(g, data) {
  const people = [];
  const put = (name, email, phone, on, from = {}) => {
    const e = lower(email), p = last10(phone), n = lower(name);
    let x = people.find(y => (e && y.emails.has(e)) || (p.length === 10 && y.phones.has(p)) || (n && lower(y.name) === n));
    if (!x) {
      /* Keyed by who they are, not where they fall, so adding someone doesn't
         make everyone after them look new. */
      const key = e ? `e:${e}` : p.length === 10 ? `p:${p}` : n ? `n:${n}` : `${on}-${people.length}`;
      x = {
        key, name: String(name || '').trim(), emails: new Set(), phones: new Set(), email: '', phone: '', on: new Set(),
        emailRows: [], contactIds: [], members: [],
      };
      people.push(x);
    }
    if (e) { x.emails.add(e); x.email ||= String(email).trim(); }
    if (p.length === 10) { x.phones.add(p); x.phone ||= phone; }
    if (!x.name && name) x.name = String(name).trim();
    x.on.add(on);
    if (from.emailRow) x.emailRows.push(from.emailRow);
    if (from.contactId) x.contactIds.push(from.contactId);
    if (from.member) x.members.push(from.member);
  };
  if (g.directory) {
    for (const m of data.directory.filter(m => inGroup(m, g.directory.name))) put(m.name, m.email, m.phone, 'directory', { member: m });
  }
  if (g.texting) {
    const ids = new Set(data.memberships.filter(x => x.group_id === g.texting.id).map(x => x.contact_id));
    for (const c of data.contacts.filter(c => ids.has(c.id))) put(c.name, '', c.phone, 'texting', { contactId: c.id });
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
  const [editing, setEditing] = useState('');          // the group whose Edit sheet is open
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [cameBack, setCameBack] = useState(false);     // on a phone, back to the list: it slides in from the left
  const listRef = useRef(null);
  const glideRef = useRef(null);                       // the navy that slides from one group to the next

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
  const editGroup = editing ? groups.find(g => g.name === editing) || null : null;
  /* A wide screen opens on the first group, and goes back to it when the one
     open is gone (its last member taken out); a phone starts on the list. Not
     while a save is still landing (a renamed group is briefly under neither
     name), nor while a new Directory group waits in its editor for its first
     member. */
  useEffect(() => {
    if (!groups.length || busy || directoryGroup || !window.matchMedia?.('(min-width: 901px)').matches) return;
    if (!picked || !groups.some(g => g.name === picked)) setPicked(groups[0].name);
  }, [groups, picked, busy, directoryGroup]);

  const taken = making && groups.some(g => lower(g.name) === lower(making.name));

  /* The group picked wears the navy. Picking another, a navy shape slides
     there from the one before (both measured as they are on screen at that
     moment), and the new one takes it over when it lands. */
  function pick(name) {
    setCameBack(false);
    const list = listRef.current, shape = glideRef.current;
    const from = list?.querySelector('.cg-group.on');
    const to = [...(list?.querySelectorAll('.cg-group') || [])].find(b => b.dataset.name === name);
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (from && to && from !== to && from.offsetHeight && to.offsetHeight && shape?.animate && !still) {
      list.classList.add('gliding');
      const run = shape.animate([
        { transform: `translateY(${from.offsetTop}px)`, height: `${from.offsetHeight}px` },
        { transform: `translateY(${to.offsetTop}px)`, height: `${to.offsetHeight}px` },
      ], { duration: GLIDE_MS, easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)' });
      const landed = () => list.classList.remove('gliding');
      run.onfinish = run.oncancel = landed;
      setTimeout(landed, GLIDE_MS + 120);           // lands even if the slide never gets to finish
    }
    setPicked(name);
  }

  /* Gives a group an email or texting list it doesn't have yet. */
  async function addPart(name, kind) {
    setError('');
    setBusy(true);
    const { error: err } = kind === 'email' ? await createEmailGroup(name, user?.id) : await addTextGroup({ owner: user?.id, name });
    setBusy(false);
    if (err) { setError(`Couldn't add ${kind === 'email' ? 'an email' : 'a texting'} list to ${name}: ${err.message}`); return false; }
    await load();
    if (kind === 'texting') flashSaved('Texting list added');
    return true;
  }

  /* A prayer list waiting to go to this email list would go to no one if the
     list were renamed or removed first. */
  async function emailWaiting(list, doing) {
    const { rows } = await fetchScheduledPrayer();
    const w = rows.find(r => r.group_name === list);
    if (!w) return false;
    await alertDialog({
      title: `${list} has a prayer list scheduled`,
      message: `It goes ${whenLabel(w.send_at)}. Cancel it in Email Prayer List before ${doing}, or wait until it has gone.`,
    });
    return true;
  }

  /* Who can be added to a group, from the Directory and Texting's contacts —
     one person each, matched by phone — and which of its lists each would go
     on: the email list with their email, the texting list as a contact, the
     Directory group (admins) as a member. Only those who'd go on one. */
  function joinable(g) {
    if (!data) return [];
    const onEmail = new Set((g.email ? data.email.groups[g.email.name] || [] : []).map(r => lower(r.email)));
    const inText = new Set(g.texting ? data.memberships.filter(m => m.group_id === g.texting.id).map(m => m.contact_id) : []);
    const byPhone = new Map(data.contacts.filter(c => last10(c.phone).length === 10).map(c => [last10(c.phone), c]));
    const out = [], paired = new Set();
    const put = (member, contact) => {
      const email = String(member?.email || '').trim();
      const adds = [
        g.email && validEmail(email) && !onEmail.has(lower(email)) && 'email',
        g.texting && contact && !contact.opted_out && !inText.has(contact.id) && 'texting',
        g.directory && isAdmin && member && !inGroup(member, g.directory.name) && 'directory',
      ].filter(Boolean);
      if (!adds.length) return;
      out.push({
        key: member ? `m:${member.id}` : `c:${contact.id}`, name: String(member?.name || contact?.name || '').trim(),
        email, phone: member?.phone || contact?.phone || '', member, contact, adds,
      });
    };
    for (const m of data.directory) {
      const c = byPhone.get(last10(m.phone)) || null;
      if (c) paired.add(c.id);
      put(m, c);
    }
    for (const c of data.contacts) if (!paired.has(c.id)) put(null, c);
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  /* Edit's Save: the new name first, then everyone picked goes on each list
     they can, under it. */
  async function saveEdit(g, { name, adding }) {
    const renamed = name !== g.name;
    if (renamed && g.email && await emailWaiting(g.email.name, 'renaming it')) return '';
    const listName = part => (renamed ? name : g[part].name);

    setBusy(true);
    const steps = [];
    if (renamed) {
      if (g.email && g.email.name !== name) steps.push(await renameEmailGroup(g.email.name, name));
      if (g.texting && g.texting.name !== name) steps.push(await renameTextGroup(g.texting.id, name));
      if (g.directory && g.directory.name !== name) steps.push(await renameDirectoryGroup(data.directory, g.directory.name, name));
    }
    for (const p of adding) {
      if (p.adds.includes('email')) steps.push(await addGroupEmail({ group_name: listName('email'), email: p.email, name: p.name }));
      if (p.adds.includes('texting')) steps.push(await addToTextGroup(g.texting.id, p.contact.id));
      if (p.adds.includes('directory')) steps.push(await addToGroup(p.member, listName('directory')));
    }
    await load();
    const failed = steps.find(r => r?.error)?.error;
    if (failed) { setBusy(false); return `Not everything saved: ${failed.message}`; }

    if (renamed && g.email && lastGroup() === g.email.name) rememberGroup(name);
    setEditing('');
    pick(name);
    setBusy(false);
    flashSaved(adding.length ? `${adding.length} added to ${name}` : 'Saved');
    return null;
  }

  async function removeGroup(g) {
    if (g.email && await emailWaiting(g.email.name, 'deleting it')) return;
    const count = key => g.people.filter(p => p.on.has(key)).length;
    const lists = [
      g.email && `its email list (${nPeople(count('email'))})`,
      g.texting && `its texting list (${nPeople(count('texting'))})`,
      g.directory && `its Directory group (${nPeople(count('directory'))})`,
    ].filter(Boolean);
    if (!(await confirmDialog({
      title: `Delete ${g.name}?`,
      message: `This removes ${and(lists)}. Everyone in it stays in Pillar.`,
      confirmLabel: 'Delete group', danger: true,
    }))) return;
    setBusy(true); setError('');
    const steps = [
      g.email && await deleteEmailGroup(g.email.name),
      g.texting && await deleteTextGroup(g.texting.id),
      g.directory && await clearDirectoryGroup(data.directory, g.directory.name),
    ];
    setBusy(false);
    await load();
    const failed = steps.find(r => r?.error)?.error;
    if (failed) { setError(`Couldn't delete all of ${g.name}: ${failed.message}`); return; }
    setPicked('');
    flashSaved(`${g.name} deleted`);
  }

  async function create(e) {
    e.preventDefault();
    const name = making.name.trim();
    if (!name || taken || !making.kinds.size || busy) return;
    for (const k of ['email', 'texting']) {
      if (making.kinds.has(k) && !(await addPart(name, k))) return;
    }
    setMaking(null);
    pick(name);
    if (making.kinds.has('directory')) setDirectoryGroup(name);
    else flashSaved(`${name} made`);
  }

  return (
    <div className="cg-wrap">
      <TopNav />
      <main className="cg-scroll">
        <div className={`cg-container${group ? ' picked' : ''}${cameBack ? ' came-back' : ''}`}>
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
                <div className="cg-groups-wrap" ref={listRef}>
                  <span className="cg-glide" ref={glideRef} aria-hidden />
                  <ul className="cg-groups">
                    {groups.map((g, i) => (
                      <li key={g.name} style={{ '--i': Math.min(i, 12) }}>
                        <button type="button" className={`cg-group${g.name === picked ? ' on' : ''}`} data-name={g.name} onClick={() => pick(g.name)}
                          aria-current={g.name === picked ? 'true' : undefined}>
                          <span className="cg-group-name">{g.name}</span>
                          <span className="cg-group-n">{g.people.length}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </aside>

            {/* ── Who is in it ── */}
            {group && (
              <section className="cg-detail" aria-label={group.name}>
                <GroupDetail key={group.name} group={group} isAdmin={isAdmin} busy={busy} reload={load}
                  onBack={() => { setCameBack(true); setPicked(''); }}
                  onEdit={() => setEditing(group.name)}
                  onDelete={!KEPT.has(lower(group.name)) && (!group.directory || isAdmin) ? () => removeGroup(group) : null} />
              </section>
            )}
          </div>
        </div>
      </main>

      {editGroup && (
        <EditGroupSheet group={editGroup} names={groups.map(g => g.name)} kept={KEPT.has(lower(editGroup.name))}
          people={joinable(editGroup)} byEmail={!!editGroup.email}
          onSave={draft => saveEdit(editGroup, draft)} onClose={() => setEditing('')}
          onHouseholds={isAdmin && lower(editGroup.name) === lower(DEACON_GROUP) ? () => setDirectoryGroup(editGroup.directory?.name || editGroup.name) : null} />
      )}

      {directoryGroup && isAdmin && data && (
        <ManageGroupsModal rows={data.directory} initial={directoryGroup}
          onClose={() => { setDirectoryGroup(null); load(); }} onChanged={load} />
      )}
    </div>
  );
}

function GroupDetail({ group, isAdmin, busy, reload, onBack, onEdit, onDelete }) {
  const [q, setQ] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [leaving, setLeaving] = useState('');          // the person folding away as they're taken off
  /* The first rows rise in one after another when the group opens; anyone
     who turns up after that (added, or found by the search) just rises in. */
  const intro = useRef(true);
  useEffect(() => { const id = setTimeout(() => { intro.current = false; }, 700); return () => clearTimeout(id); }, []);

  const has = PARTS.filter(p => group[p.key]);
  const several = has.length > 1;
  const needle = lower(q);
  const shown = needle
    ? group.people.filter(p => [p.name, p.email, p.phone].some(v => lower(v).includes(needle)))
    : group.people;
  const count = kind => group.people.filter(p => p.on.has(kind)).length;

  /* The lists someone can be taken off here: all of them, but the Directory
     group only by an admin, as only an admin adds to it. */
  const removable = p => [...p.on].filter(k => k !== 'directory' || isAdmin);

  async function takeOff(p) {
    if (!(await confirmDialog({ title: `Remove ${p.name} from ${group.name}?`, confirmLabel: 'Remove' }))) return;
    const lists = removable(p);
    const gone = lists.length === p.on.size;            // out of the group altogether: the row folds away
    setWorking(true); setError('');
    if (gone) setLeaving(p.key);
    const [results] = await Promise.all([
      Promise.all([
        ...(lists.includes('email') ? p.emailRows.map(r => removeGroupEmail(r.id)) : []),
        ...(lists.includes('texting') ? p.contactIds.map(id => removeFromTextGroup(group.texting.id, id)) : []),
        ...(lists.includes('directory') ? p.members.map(m => removeFromGroup(m, group.directory.name)) : []),
      ]),
      wait(gone ? FOLD_MS : 0),
    ]);
    const err = results.find(r => r?.error)?.error;
    if (err) { setLeaving(''); setWorking(false); setError(`Couldn't remove ${p.name}: ${err.message}`); await reload(); return; }
    await reload(); setLeaving(''); setWorking(false);
  }
  /* Everything else the group can do, in the ⋯ */
  const menu = [
    { key: 'edit', icon: P.edit, label: 'Edit', onSelect: onEdit },
    onDelete && { key: 'sep', sep: true },
    onDelete && { key: 'del', icon: P.trash, label: 'Delete group', danger: true, onSelect: onDelete },
  ];

  return (<div className="cg-detail-in">
    <div className="cg-detail-head">
      <div className="cg-detail-title">
        <button type="button" className="cg-back" onClick={onBack}><Icon d={P.chevL} size={16} />All groups</button>
        <h2>{group.name}</h2>
        <p className="cg-sub">
          {group.people.length} {group.people.length === 1 ? 'person' : 'people'}
          {has.length > 0 && <> · {has.map(p => `${p.label}${several ? ` ${count(p.key)}` : ''}`).join(' · ')}</>}
        </p>
      </div>
      <GroupMenu label={`More for ${group.name}`} items={menu} disabled={busy || working} />
    </div>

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
        {shown.map((p, i) => (
          <li key={p.key} className={`cg-person${p.key === leaving ? ' leaving' : ''}`}
            style={intro.current && i < 14 ? { animationDelay: `${120 + i * 22}ms` } : undefined}>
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
            {removable(p).length > 0 && (
              <button type="button" className="cg-remove" disabled={working} onClick={() => takeOff(p)}
                aria-label={`Remove ${p.name} from ${group.name}`} title={`Remove from ${group.name}`}>
                <Icon d={P.close} size={15} />
              </button>
            )}
          </li>
        ))}
      </ul>
    )}
  </div>);
}

/* The round ⋯ and its short list. It opens from the button's corner and
   folds back into it. items: [{ key, label, icon, onSelect, danger } | { key, sep }];
   a falsy entry is skipped. */
function GroupMenu({ label, items, disabled }) {
  const [state, setState] = useState('shut');          // shut | open | closing
  const btn = useRef(null);
  const list = useRef(null);
  const shown = items.filter(Boolean);
  const close = () => setState(s => (s === 'open' ? 'closing' : s));

  useEffect(() => {
    if (state === 'closing') { const id = setTimeout(() => setState('shut'), 140); return () => clearTimeout(id); }
    if (state !== 'open') return undefined;
    list.current?.querySelector('[role="menuitem"]')?.focus();
    const key = e => {
      const els = [...(list.current?.querySelectorAll('[role="menuitem"]:not(:disabled)') || [])];
      const i = els.indexOf(document.activeElement);
      if (e.key === 'Escape') { e.preventDefault(); close(); btn.current?.focus(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); els[(i + 1) % els.length]?.focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); els[(i - 1 + els.length) % els.length]?.focus(); }
      else if (e.key === 'Tab') close();
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [state]);

  return (
    <div className="cg-menu-wrap">
      <button ref={btn} type="button" className={`cg-more${state === 'open' ? ' open' : ''}`} aria-label={label}
        aria-haspopup="menu" aria-expanded={state === 'open'} onClick={() => (state === 'open' ? close() : setState('open'))}>
        <Icon d={P.more} size={20} />
      </button>
      {state !== 'shut' && (<>
        <div className="cg-menu-backdrop" onClick={close} />
        <div ref={list} className={`cg-menu${state === 'closing' ? ' closing' : ''}`} role="menu" aria-label={label}>
          {shown.map(it => (it.sep ? <div key={it.key} className="cg-menu-sep" role="separator" /> : (
            <button key={it.key} type="button" role="menuitem" className={it.danger ? 'danger' : ''} disabled={disabled}
              onClick={() => { close(); it.onSelect(); }}>
              <Icon d={it.icon} size={16} />{it.label}
            </button>
          )))}
        </div>
      </>)}
    </div>
  );
}
