import { useEffect, useMemo, useRef, useState } from 'react';
import { P, Icon } from '../../lib/icons';
import { useAuth } from '../../context/AuthContext';
import { fetchMembers } from '../../lib/care';
import { fetchEmailGroups, createGroup, addGroupEmail } from '../../lib/emailGroups';
import { confirmDialog } from '../../lib/dialog';
import { flashSaved } from '../../lib/flash';
import { tapOpen, tapClose, tapSelect, tapConfirm, tapSaved, tapFailed } from '../../lib/haptics';
import { sendCareUpdates } from '../../lib/careUpdates';
import {
  prayerPeople, prayerLine, fetchPrayerNotes, savePrayerNotes, fetchPrayerExtras, prayerExtrasDiff, savePrayerExtras,
  prayerSubject, prayerText, prayerHtml, lastGroup, rememberGroup,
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
 *
 * The list sits in two columns, and the last place in it is a bar to add
 * someone who isn't on the Care List (user, 2026-10-21: "add another
 * horizontal bar with an outline and plus button"). They show a little darker
 * than the people in care, and Save keeps them too. Each column stacks on its
 * own, so a note sliding open moves down only what is under it — no gap
 * beside it (user, 2026-10-21: "Make sure these spaces don't happen").
 *
 * The group can be made right there (user, 2026-10-21: "when selecting a
 * group, allow option to create an email group"): New group asks its name and
 * who is on it, and comes back with it chosen. Settings, under Email Groups,
 * keeps the same groups.
 */
const STEPS = ['The list', 'Send'];
const validEmail = e => /\S+@\S+\.\S+/.test(String(e || '').trim());
const cleanName = s => String(s || '').replace(/\s+/g, ' ').trim();

export default function PrayerListSheet({ members: given, onClose }) {
  const { user, profile } = useAuth();
  const sender = profile?.name || '';
  /* It goes from the church's address; replies come back to whoever sent it. */
  const replyTo = profile?.email || user?.email || '';
  const [members, setMembers] = useState(given || []);
  const [saved, setSaved] = useState({});              // id → their note as saved (people in care)
  const [extras, setExtras] = useState([]);            // people added by hand: [{ id, name }]
  const [savedExtras, setSavedExtras] = useState([]);  // them as saved: [{ id, name, note }]
  const [adding, setAdding] = useState('');            // the name in the add bar
  const [notes, setNotes] = useState({});              // id → their note as it stands here
  const [open, setOpen] = useState({});                // id → their note field showing
  const [notesMissing, setNotesMissing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [step, setStep] = useState(0);
  const [groups, setGroups] = useState(null);          // { name: [{ email, name }] }
  const [missing, setMissing] = useState(false);
  const [group, setGroup] = useState('');
  const [sending, setSending] = useState(false);
  const [progress, setProgress] = useState(null);
  const [result, setResult] = useState(null);          // { sent, failed }
  const [error, setError] = useState('');
  const [draft, setDraft] = useState(null);            // a group being made: { name, people, who, email }
  const [creating, setCreating] = useState(false);
  const whoRef = useRef(null);
  const addRef = useRef(null);

  useEffect(() => { tapOpen(); }, []);
  useEffect(() => {
    let live = true;
    (async () => {
      /* Fresh from the database, so someone added a minute ago is on it. */
      const [fresh, g, pn, px] = await Promise.all([
        fetchMembers(), fetchEmailGroups(), fetchPrayerNotes(), fetchPrayerExtras(),
      ]);
      if (!live) return;
      if (fresh?.length) setMembers(fresh);
      const all = { ...pn.notes, ...Object.fromEntries(px.extras.filter(x => x.note).map(x => [x.id, x.note])) };
      setSaved(pn.notes);
      setExtras(px.extras.map(({ id, name }) => ({ id, name })));
      setSavedExtras(px.extras);
      setNotes(all);
      setOpen(Object.fromEntries(Object.keys(all).map(id => [id, true])));
      setNotesMissing(pn.missing || px.missing);
      setGroups(g.groups || {});
      setMissing(!!g.missing);
      const names = Object.keys(g.groups || {});
      const remembered = lastGroup();
      setGroup(names.includes(remembered) ? remembered : names.find(n => /prayer/i.test(n)) || names[0] || '');
    })();
    return () => { live = false; };
  }, []);

  const people = useMemo(() => prayerPeople(members), [members]);
  /* Everyone on the list: the people in care, then the ones added by hand. */
  const everyone = useMemo(() => [...people, ...extras.map(x => ({ ...x, extra: true }))], [people, extras]);
  const lines = useMemo(() => everyone.map(p => prayerLine(p, notes[p.id])), [everyone, notes]);
  /* What has changed here and not been saved: notes, and who was added or taken off. */
  const unsaved = people.filter(p => (notes[p.id] || '').trim() !== (saved[p.id] || '').trim());
  const extraChanges = prayerExtrasDiff(savedExtras, extras.map(x => ({ ...x, note: notes[x.id] || '' })));
  const changes = unsaved.length + extraChanges.added.length + extraChanges.changed.length + extraChanges.removed.length;
  /* The list as it is laid out: everyone, then the add bar. */
  const cells = [...everyone.map((p, i) => ({ p, i })), { p: null, i: everyone.length }];
  const addName = cleanName(adding);
  const alreadyOn = (addName && everyone.find(p => p.name.toLowerCase() === addName.toLowerCase())) || null;
  const recipients = useMemo(() => (groups?.[group] || []).filter(r => /\S+@\S+\.\S+/.test(r.email || '')), [groups, group]);
  const subject = useMemo(() => prayerSubject(), []);
  const text = useMemo(() => prayerText(lines, { sender }), [lines, sender]);
  const names = Object.keys(groups || {});
  /* Everyone on the group being made, counting an email typed but not yet added. */
  const draftPeople = !draft ? [] : [
    ...draft.people,
    ...(validEmail(draft.email) && !draft.people.some(p => p.email.toLowerCase() === draft.email.trim().toLowerCase())
      ? [{ name: draft.who.trim(), email: draft.email.trim() }] : []),
  ];
  const draftTaken = !!draft && names.some(n => n.toLowerCase() === draft.name.trim().toLowerCase());
  const draftStarted = !!draft && !!(draft.name.trim() || draftPeople.length);

  function addNote(p) {
    tapSelect();
    setOpen(o => ({ ...o, [p.id]: true }));
    /* The field is already there, folded away; into it as it slides open. */
    setTimeout(() => document.getElementById(`pl-note-${p.id}`)?.focus({ preventScroll: true }));
  }
  function removeNote(p) {
    tapSelect();
    setOpen(o => ({ ...o, [p.id]: false }));
    setNotes(n => ({ ...n, [p.id]: '' }));
  }

  /* Someone who isn't on the Care List, onto the end of the list. */
  function addExtra() {
    if (!addName || alreadyOn) return;
    tapSelect();
    setExtras(x => [...x, { id: crypto.randomUUID(), name: addName }]);
    setAdding('');
    /* They take the bar's place, and the bar moves to the other column. */
    setTimeout(() => addRef.current?.focus({ preventScroll: true }));
  }
  function removeExtra(p) {
    tapSelect();
    setExtras(x => x.filter(e => e.id !== p.id));
    setOpen(o => ({ ...o, [p.id]: false }));
    setNotes(n => ({ ...n, [p.id]: '' }));
  }

  async function save() {
    if (!changes || saving) return;
    setSaving(true); setError('');
    const a = unsaved.length
      ? await savePrayerNotes(unsaved.map(p => ({ id: p.id, note: notes[p.id] || '' })), user?.id)
      : { error: null };
    const { error: err } = a.error ? a : await savePrayerExtras(extraChanges, user?.id);
    setSaving(false);
    if (err) { tapFailed(); return setError(`Couldn't save the list: ${err.message}`); }
    setSaved(Object.fromEntries(people.filter(p => (notes[p.id] || '').trim()).map(p => [p.id, notes[p.id].trim()])));
    setSavedExtras(extras.map(x => ({ ...x, note: (notes[x.id] || '').trim() })));
    tapSaved();
    flashSaved('Prayer list saved');
  }

  function startGroup() {
    tapSelect(); setError('');
    setDraft({ name: '', people: [], who: '', email: '' });
  }
  function addPerson() {
    if (!validEmail(draft.email)) return;
    tapSelect();
    setDraft(d => ({ ...d, people: draftPeople, who: '', email: '' }));
    whoRef.current?.focus();     // straight on to the next person
  }
  function removePerson(email) {
    tapSelect();
    setDraft(d => ({ ...d, people: d.people.filter(p => p.email !== email) }));
  }

  async function saveGroup() {
    const name = draft.name.trim();
    if (!name || draftTaken || !draftPeople.length || creating) return;
    setCreating(true); setError('');
    /* email_groups keeps the name (and an empty group); email_config, who is on it. */
    const made = await createGroup(name, user?.id);
    if (made.error && !/relation|does not exist|schema cache/i.test(made.error.message || '')) {
      setCreating(false); tapFailed();
      return setError(`Couldn't create ${name}: ${made.error.message}`);
    }
    let failed = null;
    for (const p of draftPeople) {
      const { error: err } = await addGroupEmail({ group_name: name, email: p.email, name: p.name });
      if (err) { failed = err; break; }
    }
    const g = await fetchEmailGroups();
    setGroups(g.groups || {});
    setCreating(false);
    setDraft(null);
    setGroup(name);
    if (failed) {
      tapFailed();
      return setError(`${name} was made, but not everyone was added: ${failed.message}. Add them in Settings, under Email Groups.`);
    }
    tapSaved();
    flashSaved(`${name} created`);
  }

  async function close() {
    if (sending) return;
    const leaving = [
      changes && `${changes} ${changes === 1 ? 'change has' : 'changes have'} not been saved.`,
      draftStarted && 'The new group has not been created.',
    ].filter(Boolean);
    if (leaving.length && !result && !(await confirmDialog({
      title: 'Leave without saving?', message: leaving.join(' '),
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
        recipients: targets, subject, text, html: prayerHtml(lines, { sender }), replyTo,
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
  const making = step === 1 && !!draft;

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
        <div className="modal-body" key={result ? 'done' : sending ? 'sending' : making ? 'group' : step}>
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
            <p className="sf-note">Everyone on the Care List, by name. Add a note to say more, or add someone who isn’t on it.</p>
            {notesMissing && <p className="pl-why">The list can’t be saved until supabase/care-prayer-notes.sql has been run.</p>}
            {people.length === 0 && <p className="pl-empty">Nobody is on the Care List right now.</p>}
            <div className="pl-list">
              {/* Two columns, filled across (1 2 / 3 4 …), each stacking on its own.
                  On a phone they fold into one, and `order` keeps it 1 2 3 4. */}
              {[0, 1].map(c => (
                <div key={c} className="pl-col">
                  {cells.filter((_, i) => i % 2 === c).map(({ p, i }) => p ? (
                    <div key={p.id} style={{ order: i }} className={`pl-row${p.extra ? ' extra' : ''}${open[p.id] ? ' on' : ''}`}>
                      <div className="pl-row-top">
                        <span className="pl-name">{p.name}</span>
                        <span className="pl-row-tools">
                          {open[p.id] ? (
                            <button type="button" className="pl-note-btn ghost" onClick={() => removeNote(p)}>Remove note</button>
                          ) : (
                            <button type="button" className="pl-note-btn" onClick={() => addNote(p)}>
                              <Icon d={P.plus} size={14} />Add note
                            </button>
                          )}
                          {p.extra && (
                            <button type="button" className="pl-person-x" onClick={() => removeExtra(p)} aria-label={`Take ${p.name} off the prayer list`}>
                              <Icon d={P.close} size={14} />
                            </button>
                          )}
                        </span>
                      </div>
                      {/* Always here, folded away until Add note, so it can slide open and shut. */}
                      <div className="pl-note" inert={!open[p.id]}>
                        <div className="pl-note-clip">
                          <input id={`pl-note-${p.id}`} className="pl-line-input" value={notes[p.id] || ''} maxLength={300}
                            placeholder="e.g. having surgery Thursday"
                            onChange={e => setNotes(n => ({ ...n, [p.id]: e.target.value }))}
                            aria-label={`Note for ${p.name}`} />
                        </div>
                      </div>
                    </div>
                  ) : (
                    /* The last place on the list: add someone who isn't on the Care List. */
                    <form key="add" style={{ order: i }} className={`pl-add${alreadyOn ? ' taken' : ''}`}
                      onSubmit={e => { e.preventDefault(); addExtra(); }}>
                      <input ref={addRef} value={adding} maxLength={80} placeholder="Add someone else" aria-label="Add someone to the prayer list"
                        title={alreadyOn ? `${alreadyOn.name} is already on the list` : undefined}
                        onChange={e => setAdding(e.target.value)} />
                      <button type="submit" className="pl-add-btn" disabled={!addName || !!alreadyOn} aria-label="Add to the prayer list">
                        <Icon d={P.plus} size={18} />
                      </button>
                    </form>
                  ))}
                </div>
              ))}
            </div>
            {alreadyOn && <p className="pl-why">{alreadyOn.name} is already on the list.</p>}
          </>) : making ? (<>
            <p className="gf-q">What’s the group called?</p>
            <input value={draft.name} maxLength={60} autoFocus placeholder="e.g. Prayer Team" aria-label="Group name"
              onChange={e => setDraft(d => ({ ...d, name: e.target.value }))} />
            {draftTaken && <p className="pl-why">There’s already a group called {draft.name.trim()}.</p>}

            <p className="gf-q">Who’s on it?</p>
            {draft.people.length > 0 && (
              <div className="pl-people">
                {draft.people.map(p => (
                  <div key={p.email} className="pl-person">
                    <span className="pl-person-text">
                      <span className="pl-name">{p.name || p.email}</span>
                      {p.name && <span className="pl-person-email">{p.email}</span>}
                    </span>
                    <button type="button" className="pl-person-x" onClick={() => removePerson(p.email)} aria-label={`Take ${p.name || p.email} off`}>
                      <Icon d={P.close} size={14} />
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div className="pl-add-person">
              <input ref={whoRef} className="pl-add-who" value={draft.who} placeholder="Name" aria-label="Their name"
                onChange={e => setDraft(d => ({ ...d, who: e.target.value }))} />
              <input className="pl-add-email" type="email" value={draft.email} placeholder="email@example.com" aria-label="Their email"
                onChange={e => setDraft(d => ({ ...d, email: e.target.value }))}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addPerson(); } }} />
              <button type="button" className="pl-note-btn" onClick={addPerson} disabled={!validEmail(draft.email)}>
                <Icon d={P.plus} size={14} />Add
              </button>
            </div>
          </>) : (<>
            <p className="gf-q">Who gets it?</p>
            {groups === null ? (
              <p className="pl-empty">Loading groups…</p>
            ) : missing ? (
              <p className="pl-empty">Email groups aren’t set up yet. Run supabase/email-recap-schema.sql.</p>
            ) : (
              <div className="pl-groups">
                <div className="pl-group-set" role="radiogroup" aria-label="Email group">
                  {names.map(n => (
                    <button key={n} type="button" role="radio" aria-checked={group === n}
                      className={`pl-group${group === n ? ' on' : ''}`} onClick={() => { tapSelect(); setGroup(n); }}>
                      {n}<span>{(groups[n] || []).length}</span>
                    </button>
                  ))}
                </div>
                <button type="button" className="pl-group new" onClick={startGroup}>
                  <Icon d={P.plus} size={14} />New group
                </button>
              </div>
            )}
            {group && !recipients.length && <p className="sf-note">Nobody on {group} has an email address yet.</p>}
            <p className="pl-from">
              <Icon d={P.mail} size={15} />
              <span>From the church’s address, noreply@bethesdaupdates.org.{replyTo && <> Replies come to {replyTo}.</>}</span>
            </p>

            <p className="gf-q">What they’ll get</p>
            <div className="pl-preview">
              <p className="pl-preview-subject">{subject}</p>
              <p className="pl-preview-lede">Please keep these in your prayers:</p>
              <ul>{lines.map((l, i) => <li key={everyone[i]?.id || i}>{l}</li>)}</ul>
            </div>
          </>)}

          {error && <p className="modal-error">{error}</p>}
        </div>

        <div className="modal-foot">
          {result ? (<>
            {failedEmails.length > 0 && <button className="btn-ghost" onClick={() => send(failedEmails)}>Try those again</button>}
            <button className="btn-primary" onClick={close}>Done</button>
          </>) : step === 0 ? (<>
            <span className="pl-foot-note">{changes ? `${changes} not saved` : ''}</span>
            <button className="btn-ghost" onClick={close} disabled={sending}>Cancel</button>
            <button className="btn-ghost" onClick={save} disabled={!changes || saving || notesMissing}>
              {saving ? 'Saving…' : 'Save'}
            </button>
            <button className="btn-primary" onClick={() => setStep(1)} disabled={!everyone.length}>Next</button>
          </>) : making ? (<>
            <button className="btn-ghost" onClick={() => { tapSelect(); setDraft(null); setError(''); }} disabled={creating}>Cancel</button>
            <button className="btn-primary" onClick={saveGroup} disabled={creating || !draft.name.trim() || draftTaken || !draftPeople.length}
              title={draftPeople.length ? undefined : 'Add at least one email first'}>
              {creating ? 'Creating…' : 'Create group'}
            </button>
          </>) : (<>
            <button className="btn-ghost" onClick={() => setStep(0)} disabled={sending}>Back</button>
            <button className="btn-primary" onClick={() => send()} disabled={sending || !recipients.length || !everyone.length}>
              <Icon d={P.send} size={16} />
              {sending ? 'Sending…' : recipients.length ? `Send to ${recipients.length} ${recipients.length === 1 ? 'person' : 'people'}` : 'Send'}
            </button>
          </>)}
        </div>
      </div>
    </div>
  );
}
