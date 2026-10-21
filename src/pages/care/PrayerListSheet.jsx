import { useEffect, useMemo, useState } from 'react';
import { P, Icon } from '../../lib/icons';
import { useAuth } from '../../context/AuthContext';
import { fetchMembers } from '../../lib/care';
import { fetchAccounts } from '../../lib/email';
import { fetchEmailGroups } from '../../lib/emailGroups';
import { confirmDialog } from '../../lib/dialog';
import { flashSaved } from '../../lib/flash';
import { tapOpen, tapClose, tapSelect, tapConfirm, tapSaved, tapFailed } from '../../lib/haptics';
import { sendCareUpdates } from '../../lib/careUpdates';
import {
  prayerPeople, prayerLine, fetchPrayerNotes, savePrayerNotes, prayerSubject, prayerText, prayerHtml, lastGroup, rememberGroup,
} from '../../lib/prayerList';
import '../care/Modal.css';
import '../../styles/sheetForm.css';
import './PrayerListSheet.css';

/*
 * Email Prayer List (user, 2026-10-21): everyone on the Care List, one line
 * each, emailed to one of the email groups.
 *
 * Two questions, a card each. First the list (user, 2026-10-21: "just list
 * their names. No note. Make a button to add a note. Add button next to 'Next'
 * called 'Save'"): everyone by name, an Add note on each, and Save to keep the
 * notes for next time. Then who gets it, with the email as it will read. One
 * message per person, so nobody sees the rest of the list.
 */
const STEPS = ['The list', 'Send'];

export default function PrayerListSheet({ members: given, onClose }) {
  const { user, profile } = useAuth();
  const sender = profile?.name || '';
  const [members, setMembers] = useState(given || []);
  const [saved, setSaved] = useState({});              // id → their note as saved
  const [notes, setNotes] = useState({});              // id → their note as it stands here
  const [open, setOpen] = useState({});                // id → their note field showing
  const [notesMissing, setNotesMissing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [step, setStep] = useState(0);
  const [groups, setGroups] = useState(null);          // { name: [{ email, name }] }
  const [missing, setMissing] = useState(false);
  const [account, setAccount] = useState(null);
  const [group, setGroup] = useState('');
  const [sending, setSending] = useState(false);
  const [progress, setProgress] = useState(null);
  const [result, setResult] = useState(null);          // { sent, failed }
  const [error, setError] = useState('');

  useEffect(() => { tapOpen(); }, []);
  useEffect(() => {
    let live = true;
    (async () => {
      /* Fresh from the database, so someone added a minute ago is on it. */
      const [fresh, g, accts, pn] = await Promise.all([fetchMembers(), fetchEmailGroups(), fetchAccounts(), fetchPrayerNotes()]);
      if (!live) return;
      if (fresh?.length) setMembers(fresh);
      setSaved(pn.notes);
      setNotes(pn.notes);
      setOpen(Object.fromEntries(Object.keys(pn.notes).map(id => [id, true])));
      setNotesMissing(pn.missing);
      setGroups(g.groups || {});
      setMissing(!!g.missing);
      setAccount(accts.find(a => a.app_password) || accts[0] || null);
      const names = Object.keys(g.groups || {});
      const remembered = lastGroup();
      setGroup(names.includes(remembered) ? remembered : names.find(n => /prayer/i.test(n)) || names[0] || '');
    })();
    return () => { live = false; };
  }, []);

  const people = useMemo(() => prayerPeople(members), [members]);
  const lines = useMemo(() => people.map(p => prayerLine(p, notes[p.id])), [people, notes]);
  /* Notes changed here and not yet saved. */
  const unsaved = people.filter(p => (notes[p.id] || '').trim() !== (saved[p.id] || '').trim());
  const recipients = useMemo(() => (groups?.[group] || []).filter(r => /\S+@\S+\.\S+/.test(r.email || '')), [groups, group]);
  const subject = useMemo(() => prayerSubject(), []);
  const text = useMemo(() => prayerText(lines, { sender }), [lines, sender]);

  function addNote(p) {
    tapSelect();
    setOpen(o => ({ ...o, [p.id]: true }));
  }
  function removeNote(p) {
    tapSelect();
    setOpen(o => ({ ...o, [p.id]: false }));
    setNotes(n => ({ ...n, [p.id]: '' }));
  }

  async function save() {
    if (!unsaved.length || saving) return;
    setSaving(true); setError('');
    const { error: err } = await savePrayerNotes(unsaved.map(p => ({ id: p.id, note: notes[p.id] || '' })), user?.id);
    setSaving(false);
    if (err) { tapFailed(); return setError(`Couldn't save the notes: ${err.message}`); }
    setSaved(Object.fromEntries(people.filter(p => (notes[p.id] || '').trim()).map(p => [p.id, notes[p.id].trim()])));
    tapSaved();
    flashSaved(unsaved.length === 1 ? 'Note saved' : `${unsaved.length} notes saved`);
  }

  async function close() {
    if (sending) return;
    if (unsaved.length && !result && !(await confirmDialog({
      title: 'Leave without saving?',
      message: `${unsaved.length} ${unsaved.length === 1 ? 'note has' : 'notes have'} not been saved.`,
      confirmLabel: 'Leave', danger: true,
    }))) return;
    tapClose();
    onClose();
  }

  async function send(targets = recipients.map(r => r.email)) {
    if (!targets.length || sending) return;
    const ok = await confirmDialog({
      title: 'Email the prayer list?',
      message: `${lines.length} ${lines.length === 1 ? 'person' : 'people'} on the list, sent to ${targets.length} ${targets.length === 1 ? 'person' : 'people'} on ${group}.`,
      confirmLabel: `Send to ${targets.length}`,
    });
    if (!ok) return;
    tapConfirm();
    setSending(true); setError(''); setResult(null);
    setProgress({ done: 0, total: targets.length, sent: 0, failed: 0 });
    try {
      const res = await sendCareUpdates({
        account, recipients: targets, subject, text, html: prayerHtml(lines, { sender }),
        senderName: sender, createdBy: user?.id, onProgress: setProgress,
      });
      rememberGroup(group);
      setResult(res);
      if (res.failed.length) tapFailed(); else tapSaved();
    } catch (e) {
      setError(String(e?.message || e));
      tapFailed();
    }
    setSending(false);
  }

  const failedEmails = (result?.failed || []).map(f => f.email);
  const names = Object.keys(groups || {});

  return (
    <div className="modal-overlay" onClick={close}>
      <div className="modal sheet sf pl-sheet" onClick={e => e.stopPropagation()} role="dialog" aria-label="Email prayer list">
        <div className="modal-grab" />
        <div className="modal-head">
          <h2>Email prayer <em>list</em></h2>
          <button className="modal-x" onClick={close} disabled={sending} aria-label="Close"><Icon d={P.close} size={20} /></button>
        </div>

        {!result && !sending && (
          <div className="gf-steps">
            {STEPS.map((label, i) => (
              <button key={label} type="button" className={`gf-step ${step === i ? 'active' : ''} ${step > i ? 'done' : ''}`}
                onClick={() => setStep(i)} aria-current={step === i ? 'step' : undefined}>
                <span className="gf-step-num">{step > i ? <Icon d={P.check} size={13} /> : i + 1}</span>
                <span>{label}</span>
              </button>
            ))}
          </div>
        )}

        {/* Keyed by what is showing, so each card comes in fresh. */}
        <div className="modal-body" key={result ? 'done' : sending ? 'sending' : step}>
          {result ? (
            <div className={`pl-done${failedEmails.length ? ' warn' : ''}`}>
              <div className="pl-done-ic"><Icon d={failedEmails.length ? P.shield : P.check} size={26} /></div>
              <p className="pl-done-title">{result.sent ? `Sent to ${result.sent} ${result.sent === 1 ? 'person' : 'people'}` : 'Nothing was sent'}</p>
              {failedEmails.length > 0 && (<>
                <p className="pl-done-sub">These did not go out: {failedEmails.join(', ')}</p>
                <p className="pl-done-sub">{result.failed[0].error}</p>
              </>)}
            </div>
          ) : sending ? (
            <div className="pl-sending">
              <p className="pl-sending-title">Sending {Math.min((progress?.done || 0) + 1, progress?.total || 1)} of {progress?.total || 0}…</p>
              <div className="pl-bar"><span style={{ width: `${progress?.total ? (progress.done / progress.total) * 100 : 0}%` }} /></div>
              <p className="pl-done-sub">Keep this open until it finishes.</p>
            </div>
          ) : step === 0 ? (<>
            <p className="gf-q">Who are we praying for?</p>
            <p className="sf-note">Everyone on the Care List, by name. Add a note to say more about anyone.</p>
            {notesMissing && <p className="pl-why">Notes can’t be saved until supabase/care-prayer-notes.sql has been run.</p>}
            {people.length === 0 ? (
              <p className="pl-empty">Nobody is on the Care List right now.</p>
            ) : (
              <div className="pl-list">
                {people.map(p => (
                  <div key={p.id} className={`pl-row${open[p.id] ? ' on' : ''}`}>
                    <div className="pl-row-top">
                      <span className="pl-name">{p.name}{p.category && <em>{p.category}</em>}</span>
                      {open[p.id] ? (
                        <button type="button" className="pl-note-btn ghost" onClick={() => removeNote(p)}>Remove note</button>
                      ) : (
                        <button type="button" className="pl-note-btn" onClick={() => addNote(p)}>
                          <Icon d={P.plus} size={14} />Add note
                        </button>
                      )}
                    </div>
                    {open[p.id] && (
                      <input className="pl-line-input" value={notes[p.id] || ''} maxLength={300} autoFocus={!saved[p.id]}
                        placeholder="e.g. having surgery Thursday"
                        onChange={e => setNotes(n => ({ ...n, [p.id]: e.target.value }))}
                        aria-label={`Note for ${p.name}`} />
                    )}
                  </div>
                ))}
              </div>
            )}
          </>) : (<>
            <p className="gf-q">Who gets it?</p>
            {groups === null ? (
              <p className="pl-empty">Loading lists…</p>
            ) : missing || !names.length ? (
              <p className="pl-empty">No email lists yet. Add one in Settings, under Email Groups.</p>
            ) : (
              <div className="pl-groups" role="radiogroup" aria-label="Email list">
                {names.map(n => (
                  <button key={n} type="button" role="radio" aria-checked={group === n}
                    className={`pl-group${group === n ? ' on' : ''}`} onClick={() => { tapSelect(); setGroup(n); }}>
                    {n}<span>{(groups[n] || []).length}</span>
                  </button>
                ))}
              </div>
            )}
            {group && (
              <p className="sf-note">
                {recipients.length
                  ? recipients.map(r => r.name || r.email).join(', ')
                  : `Nobody on ${group} has an email address yet.`}
              </p>
            )}

            <p className="gf-q">What they’ll get</p>
            <div className="pl-preview">
              <p className="pl-preview-subject">{subject}</p>
              <p className="pl-preview-lede">Please keep these in your prayers:</p>
              <ul>{lines.map((l, i) => <li key={people[i]?.id || i}>{l}</li>)}</ul>
            </div>
          </>)}

          {error && <p className="modal-error">{error}</p>}
        </div>

        <div className="modal-foot">
          {result ? (<>
            {failedEmails.length > 0 && <button className="btn-ghost" onClick={() => send(failedEmails)}>Try those again</button>}
            <button className="btn-primary" onClick={close}>Done</button>
          </>) : step === 0 ? (<>
            <span className="pl-foot-note">{unsaved.length ? `${unsaved.length} not saved` : ''}</span>
            <button className="btn-ghost" onClick={close} disabled={sending}>Cancel</button>
            <button className="btn-ghost" onClick={save} disabled={!unsaved.length || saving || notesMissing}>
              {saving ? 'Saving…' : 'Save'}
            </button>
            <button className="btn-primary" onClick={() => setStep(1)} disabled={!people.length}>Next</button>
          </>) : (<>
            <button className="btn-ghost" onClick={() => setStep(0)} disabled={sending}>Back</button>
            <button className="btn-primary" onClick={() => send()} disabled={sending || !recipients.length || !people.length}>
              <Icon d={P.send} size={16} />
              {sending ? 'Sending…' : recipients.length ? `Send to ${recipients.length} ${recipients.length === 1 ? 'person' : 'people'}` : 'Send'}
            </button>
          </>)}
        </div>
      </div>
    </div>
  );
}
