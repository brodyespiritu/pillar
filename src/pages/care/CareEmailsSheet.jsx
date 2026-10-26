import { useEffect, useState } from 'react';
import { P, Icon } from '../../lib/icons';
import { useAuth } from '../../context/AuthContext';
import { fetchEmailGroups } from '../../lib/emailGroups';
import { fetchCareEmails, saveCareEmails, CARE_EMAILS_FROM } from '../../lib/careEmails';
import { tapOpen, tapClose, tapSelect, tapSaved, tapFailed } from '../../lib/haptics';
import { confirmDialog } from '../../lib/dialog';
import '../care/Modal.css';
import '../../styles/sheetForm.css';
import './PrayerListSheet.css';
import './CareEmailsSheet.css';

/*
 * Care emails (user, 2026-10-25: "Anytime there is a care update, can we send
 * a group email?" … "care emails are different from prayer list email"): which
 * email group gets the care updates at 8 AM and 4 PM, and a switch to send
 * them. Each change is kept the moment it is made — there is nothing to save.
 * The groups are the same ones as everywhere else (Settings, under Email
 * Groups); the pills are the prayer list card's, so the two read alike.
 *
 * What goes out, and when: supabase/functions/care-emails.
 */
export default function CareEmailsSheet({ onClose }) {
  const { user } = useAuth();
  const [groups, setGroups] = useState(null);          // { name: [{ email, name }] }
  const [missingGroups, setMissingGroups] = useState(false);
  const [state, setState] = useState(null);            // { on, group, missing }
  const [group, setGroup] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { tapOpen(); }, []);
  useEffect(() => {
    let live = true;
    (async () => {
      const [g, s] = await Promise.all([fetchEmailGroups(), fetchCareEmails()]);
      if (!live) return;
      const names = Object.keys(g.groups || {});
      setGroups(g.groups || {});
      setMissingGroups(!!g.missing);
      setState(s);
      setGroup(names.includes(s.group) ? s.group : names.find(n => /care/i.test(n)) || names[0] || '');
    })();
    return () => { live = false; };
  }, []);

  const names = Object.keys(groups || {});
  const on = !!state?.on;
  const count = (groups?.[group] || []).filter(r => /\S+@\S+\.\S+/.test(r.email || '')).length;

  async function save(next) {
    setSaving(true); setError('');
    const { error: err } = await saveCareEmails(next, user?.id);
    setSaving(false);
    if (err) { tapFailed(); setError(`Couldn't change the care emails: ${err.message}`); return false; }
    setState(s => ({ ...s, ...next }));
    tapSaved();
    return true;
  }

  /* These are private pastoral details: turning them on, or moving them to
     another group, says who will get them and how many, and asks first. */
  function sure(n) {
    const people = (groups?.[n] || []).filter(r => /\S+@\S+\.\S+/.test(r.email || '')).length;
    return confirmDialog({
      title: `Email care updates to ${n}?`,
      message: `${people} ${people === 1 ? 'person' : 'people'} on ${n} will get every care update in full at 8 AM and 4 PM: `
        + 'who was added to care, visit and call notes, and changes.',
      confirmLabel: 'Send them care emails',
    });
  }

  /* While they are on, picking another group moves them to it. */
  async function pick(n) {
    if (n === group || saving) return;
    tapSelect();
    if (on && !(await sure(n))) return;
    const was = group;
    setGroup(n);
    if (on && !(await save({ on: true, group: n }))) setGroup(was);
  }

  function close() {
    if (saving) return;
    tapClose();
    onClose();
  }

  return (
    <div className="modal-overlay" onClick={close}>
      <div className="modal sheet sf ce-sheet" onClick={e => e.stopPropagation()} role="dialog" aria-label="Care emails">
        <div className="modal-grab" />
        <div className="modal-head">
          <h2>Care <em>emails</em></h2>
          <button className="modal-x" onClick={close} disabled={saving} aria-label="Close"><Icon d={P.close} size={20} /></button>
        </div>

        <div className="modal-body">
          <p className="gf-q">Who gets them?</p>
          {groups === null || state === null ? (
            <p className="pl-empty">Loading…</p>
          ) : state.missing ? (
            <p className="pl-empty">Care emails aren’t set up yet. Run supabase/care-emails.sql.</p>
          ) : missingGroups ? (
            <p className="pl-empty">Email groups aren’t set up yet. Run supabase/email-recap-schema.sql.</p>
          ) : !names.length ? (
            <p className="pl-empty">No email groups yet. Make one in Settings, under Email Groups.</p>
          ) : (<>
            <div className="pl-group-set" role="radiogroup" aria-label="Email group">
              {names.map(n => (
                <button key={n} type="button" role="radio" aria-checked={group === n} disabled={saving}
                  className={`pl-group${group === n ? ' on' : ''}`} onClick={() => pick(n)}>
                  {n}<span>{(groups[n] || []).length}</span>
                </button>
              ))}
            </div>
            {group && !count && <p className="sf-note">Nobody on {group} has an email address yet.</p>}

            <div className={`ce-auto${on ? ' on' : ''}`}>
              <span className="ce-auto-label">
                Care emails to {group}
                <span>8 AM and 4 PM</span>
              </span>
              <button type="button" role="switch" aria-checked={on} aria-label="Care emails at 8 AM and 4 PM"
                className={`ce-switch${on ? ' on' : ''}`}
                onClick={async () => { tapSelect(); if (!on && !(await sure(group))) return; save({ on: !on, group }); }}
                disabled={saving || !group}><i /></button>
            </div>

            <p className="pl-from">
              <Icon d={P.mail} size={15} />
              <span>From {CARE_EMAILS_FROM}, one email to everyone on {group || 'the group'}.</span>
            </p>
          </>)}

          {error && <p className="modal-error">{error}</p>}
        </div>

        <div className="modal-foot">
          <button className="btn-primary" onClick={close} disabled={saving}>Done</button>
        </div>
      </div>
    </div>
  );
}
