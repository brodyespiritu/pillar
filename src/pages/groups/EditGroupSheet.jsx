import { useRef, useState } from 'react';
import { P, Icon } from '../../lib/icons';
import { confirmDialog } from '../../lib/dialog';
import { initials } from '../../lib/members';
import { formatPhone } from '../../lib/conversations';
import '../care/Modal.css';
import '../../styles/sheetForm.css';
import './ChurchGroups.css';

/*
 * Edit a group (user, 2026-10-26: "Change options in three dot to Edit and
 * Delete Group … Edit allows user to add members and rename the group").
 *
 * Its name, then Add members: search the Directory and Texting's contacts, or
 * type an email ("Jane Doe jane@example.com" keeps the name too). Whoever is
 * picked waits in a list under the search, and Save puts them in and renames
 * the group together; Cancel leaves the group as it was.
 *
 * `people` are those who can join (the page works out which of the group's
 * lists each would go on — its email list, texting list, Directory group);
 * `byEmail` says whether someone can be added by email address alone. A group
 * Pillar itself sends to or reads by name (Care Team, greeters, Deacons) keeps
 * its name. The Deacons also open their households from here.
 */
const lower = s => String(s || '').trim().toLowerCase();
const EMAIL = /[^\s<>(),;]+@[^\s<>(),;]+\.[^\s<>(),;]+/;

export default function EditGroupSheet({ group, names, kept, people, byEmail, onSave, onClose, onHouseholds }) {
  const [name, setName] = useState(group.name);
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const findRef = useRef(null);

  const renamed = name.trim() !== group.name;
  const dirty = renamed || adding.length > 0;
  const taken = renamed && names.some(n => n !== group.name && lower(n) === lower(name));
  const canAdd = byEmail || people.length > 0;

  /* What the search turns up: people not yet picked, and an email typed in full. */
  const needle = lower(q);
  const picked = new Set(adding.map(a => a.key));
  const matches = needle
    ? people.filter(p => !picked.has(p.key) && [p.name, p.email, p.phone].some(v => lower(v).includes(needle))).slice(0, 6)
    : [];
  const typed = q.match(EMAIL)?.[0];
  const typedRow = byEmail && typed && !matches.some(m => lower(m.email) === lower(typed))
    && !adding.some(a => lower(a.email) === lower(typed))
    && !group.people.some(p => p.on.has('email') && p.emails.has(lower(typed)))
    ? { key: `typed:${lower(typed)}`, name: q.replace(typed, '').replace(/[<>]/g, '').trim(), email: typed, phone: '', adds: ['email'] }
    : null;
  const shown = typedRow ? [typedRow, ...matches] : matches;

  function pick(p) {
    setAdding(a => [...a, p]);
    setQ('');
    findRef.current?.focus();
  }

  async function close() {
    if (saving) return;
    if (dirty && !(await confirmDialog({ title: 'Discard your changes?', confirmLabel: 'Discard', danger: true }))) return;
    onClose();
  }
  /* onSave closes the sheet when it's done; it hands back a message when it
     couldn't, and '' when it stopped to ask and the answer was no. */
  async function save(e) {
    e.preventDefault();
    if (!dirty || saving || taken || !name.trim()) return;
    setSaving(true); setError('');
    const err = await onSave({ name: name.trim(), adding });
    setSaving(false);
    if (err) setError(err);
  }

  return (
    <div className="modal-overlay" onClick={close}>
      <div className="modal sheet sf eg-sheet" onClick={e => e.stopPropagation()} role="dialog" aria-label={`Edit ${group.name}`}>
        <div className="modal-grab" />
        <div className="modal-head">
          <h2>Edit <em>group</em></h2>
          <button className="modal-x" onClick={close} disabled={saving} aria-label="Close"><Icon d={P.close} size={20} /></button>
        </div>

        <form id="eg-form" className="modal-body" onSubmit={save}>
          <label className="field-group">
            <span>Name</span>
            <input value={name} maxLength={60} disabled={!!kept || saving} onChange={e => setName(e.target.value)} aria-label="Group name" />
          </label>
          {taken && <p className="modal-error">There’s already a group called {name.trim()}.</p>}

          {canAdd && (
            <div className="field-group">
              <span>Add members</span>
              <div className="eg-search">
                <Icon d={P.search} size={17} />
                <input ref={findRef} value={q} onChange={e => setQ(e.target.value)} disabled={saving}
                  placeholder={byEmail ? 'Search people, or type an email' : 'Search people'} aria-label="Add members"
                  onKeyDown={e => {
                    if (e.key === 'Enter') { e.preventDefault(); if (shown[0]) pick(shown[0]); }
                    else if (e.key === 'Escape' && q) { e.stopPropagation(); setQ(''); }
                  }} />
              </div>
              {needle && (
                <div className="eg-matches" role="listbox" aria-label="Matches">
                  {shown.length === 0 && <p className="eg-none">No one to add</p>}
                  {shown.map(p => (
                    <button key={p.key} type="button" role="option" aria-selected={false} className="eg-match" onClick={() => pick(p)}>
                      <span className="cg-avatar" aria-hidden>{p.name ? initials(p.name) : <Icon d={P.mail} size={16} />}</span>
                      <span className="cg-person-text">
                        <b>{p.name || p.email}</b>
                        {(p.name ? [p.email, p.phone && formatPhone(p.phone)] : []).filter(Boolean).length > 0 && (
                          <span>{[p.email, p.phone && formatPhone(p.phone)].filter(Boolean).join(' · ')}</span>
                        )}
                      </span>
                      <Icon d={P.plus} size={16} />
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {adding.length > 0 && (
            <ul className="eg-adding" aria-label="Adding">
              {adding.map(p => (
                <li key={p.key} className="eg-add-row">
                  <span className="cg-avatar" aria-hidden>{p.name ? initials(p.name) : <Icon d={P.mail} size={16} />}</span>
                  <span className="cg-person-text">
                    <b>{p.name || p.email}</b>
                    {p.name && (p.email || p.phone) && <span>{[p.email, p.phone && formatPhone(p.phone)].filter(Boolean).join(' · ')}</span>}
                  </span>
                  <button type="button" className="cg-remove" disabled={saving} onClick={() => setAdding(a => a.filter(x => x.key !== p.key))}
                    aria-label={`Don’t add ${p.name || p.email}`}>
                    <Icon d={P.close} size={15} />
                  </button>
                </li>
              ))}
            </ul>
          )}

          {onHouseholds && (
            <button type="button" className="eg-households" onClick={onHouseholds}>
              <Icon d={P.home} size={17} />Households<Icon d={P.chevR} size={16} />
            </button>
          )}

          {error && <p className="modal-error">{error}</p>}
        </form>

        <div className="modal-foot">
          <button type="button" className="btn-ghost" onClick={close} disabled={saving}>Cancel</button>
          <button type="submit" form="eg-form" className="btn-primary" disabled={!dirty || saving || taken || !name.trim()}>
            {saving ? 'Saving…' : adding.length ? `Save · add ${adding.length}` : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}
