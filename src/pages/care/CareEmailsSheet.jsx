import { useEffect, useState } from 'react';
import { P, Icon } from '../../lib/icons';
import { useAuth } from '../../context/AuthContext';
import { fetchEmailGroups } from '../../lib/emailGroups';
import { fetchCareEmails, saveCareEmails, CARE_EMAILS_FROM, CARE_TEAM } from '../../lib/careEmails';
import { tapOpen, tapClose, tapSelect, tapSaved, tapFailed } from '../../lib/haptics';
import { confirmDialog } from '../../lib/dialog';
import '../care/Modal.css';
import '../../styles/sheetForm.css';
import './PrayerListSheet.css';
import './CareEmailsSheet.css';

/*
 * Care emails (user, 2026-10-25: "Anytime there is a care update, can we send
 * a group email?" … "care emails are different from prayer list email"): the
 * care updates as they happen (user, 2026-10-26: "make sure the care emails are
 * sent out as updates actively happen"), to the Care Team email group, and a switch to
 * send them. Each change is kept the moment it is made — there is nothing to
 * save.
 *
 * Care Team only (user, 2026-10-26: "the email doesn't go to prayer list
 * right? It absolutely CANNOT. It goes to a separate care team"): there is no
 * group to pick, so nobody can point them at the Prayer List or any other
 * group. The sheet shows who is on Care Team; the group itself is made and
 * kept on the Groups page. The database and the function hold to
 * Care Team as well.
 *
 * What goes out, and when: supabase/functions/care-emails.
 */
export default function CareEmailsSheet({ onClose }) {
  const { user } = useAuth();
  const [groups, setGroups] = useState(null);          // { name: [{ email, name }] }
  const [missingGroups, setMissingGroups] = useState(false);
  const [state, setState] = useState(null);            // { on, group, missing }
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { tapOpen(); }, []);
  useEffect(() => {
    let live = true;
    (async () => {
      const [g, s] = await Promise.all([fetchEmailGroups(), fetchCareEmails()]);
      if (!live) return;
      setGroups(g.groups || {});
      setMissingGroups(!!g.missing);
      setState(s);
    })();
    return () => { live = false; };
  }, []);

  const team = groups?.[CARE_TEAM] || null;
  const withEmail = (team || []).filter(r => /\S+@\S+\.\S+/.test(r.email || ''));
  const count = withEmail.length;
  const on = !!state?.on;

  async function save(next) {
    setSaving(true); setError('');
    const { error: err } = await saveCareEmails(next, user?.id);
    setSaving(false);
    if (err) { tapFailed(); setError(`Couldn't change the care emails: ${err.message}`); return; }
    setState(s => ({ ...s, ...next }));
    tapSaved();
  }

  /* These are private pastoral details: turning them on says who will get them, and asks first. */
  async function flip() {
    tapSelect();
    if (!on && !(await confirmDialog({
      title: `Email care updates to ${CARE_TEAM}?`,
      message: `${count} ${count === 1 ? 'person' : 'people'} on ${CARE_TEAM} will get every care update in full, as it happens: `
        + 'who was added to care, visit and call notes, and changes. And at 8 AM, today’s surgeries and appointments '
        + 'and who is in hospital, with a reminder 30 minutes before each surgery and appointment.',
      confirmLabel: 'Send them care emails',
    }))) return;
    save({ on: !on });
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
          ) : !team ? (
            <p className="pl-empty">
              They only ever go to an email group called <b>{CARE_TEAM}</b>, and there isn’t one yet. Make it on the Groups
              page, with just the people who should get them.
            </p>
          ) : (<>
            <div className="ce-team">
              <b>{CARE_TEAM}</b>
              <span>{count} {count === 1 ? 'person' : 'people'}{count ? `: ${withEmail.map(r => r.name || r.email).join(', ')}` : ''}</span>
            </div>
            {!count && <p className="sf-note">Nobody on {CARE_TEAM} has an email address yet. Add them on the Groups page.</p>}

            <div className={`ce-auto${on ? ' on' : ''}`}>
              <span className="ce-auto-label">
                Care emails to {CARE_TEAM}
                <span>As care updates happen, 8 AM, and reminders</span>
              </span>
              <button type="button" role="switch" aria-checked={on} aria-label="Care emails as care updates happen, at 8 AM, and reminders"
                className={`ce-switch${on ? ' on' : ''}`} onClick={flip} disabled={saving || (!on && !count)}><i /></button>
            </div>

            <p className="pl-from">
              <Icon d={P.mail} size={15} />
              <span>From {CARE_EMAILS_FROM}, each person on {CARE_TEAM} their own copy. Never the Prayer List or any other group.</span>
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
