import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { P, Icon } from '../../lib/icons';
import { useAuth } from '../../context/AuthContext';
import { fetchMembers } from '../../lib/care';
import { useNavigate } from 'react-router-dom';
import { fetchEmailGroups } from '../../lib/emailGroups';
import { confirmDialog } from '../../lib/dialog';
import { flashSaved } from '../../lib/flash';
import { tapOpen, tapClose, tapSelect, tapConfirm, tapSaved, tapFailed } from '../../lib/haptics';
import { sendCareUpdates } from '../../lib/careUpdates';
import { fetchScheduledPrayer, schedulePrayerEmail, cancelScheduledEmail, whenLabel } from '../../lib/scheduledEmails';
import DateField from '../../components/DateField';
import TimeField from '../../components/TimeField';
import DocPreviewModal from '../../components/DocPreviewModal';
import {
  prayerPeople, prayerLine, fetchPrayerNotes, savePrayerNotes, fetchPrayerExtras, prayerExtrasDiff, savePrayerExtras, PRAYER_NOTE_MAX,
  fetchPrayerHidden, savePrayerHidden,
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
 * Groups are made in one place, the Groups page (user, 2026-10-26: "How can
 * we minimize the different routes of creating groups"); beside the groups
 * here, Manage groups goes there, asking first if anything here is unsaved.
 */
const STEPS = ['The list', 'Send'];

/* Sending later starts on tomorrow at 8 AM; it has to be at least a few minutes off. */
const pad2 = n => String(n).padStart(2, '0');
const dayOf = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
function tomorrowMorning() {
  const d = new Date(); d.setDate(d.getDate() + 1);
  return { date: dayOf(d), time: '08:00' };
}
const SOONEST_MS = 5 * 60 * 1000;
const cleanName = s => String(s || '').replace(/\s+/g, ' ').trim();

export default function PrayerListSheet({ members: given, onClose }) {
  const { user, profile } = useAuth();
  const navigate = useNavigate();
  const sender = profile?.name || '';
  /* It goes from the church's address; replies come back to whoever sent it. */
  const replyTo = profile?.email || user?.email || '';
  const [members, setMembers] = useState(given || []);
  const [saved, setSaved] = useState({});              // id → their note as saved (people in care)
  const [extras, setExtras] = useState([]);            // people added by hand: [{ id, name }]
  const [savedExtras, setSavedExtras] = useState([]);  // them as saved: [{ id, name, note }]
  /* People in care left off the prayer list — off the email only, never out of care (user,
     2026-10-26: "add the ability to delete people from tbe prayer list but it SHOULD NOT remove
     them from care system"). Taken off with the × like anyone added by hand, put back from
     under the list, and kept with Save like the rest. */
  const [hidden, setHidden] = useState(() => new Set());         // member ids, as it stands here
  const [savedHidden, setSavedHidden] = useState(() => new Set());
  const [hiddenMissing, setHiddenMissing] = useState(false);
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
  /* Sending it later (user, 2026-10-26: "Add a circle with a clock next to the send button. User
     should be able to schedule a date and time for the email to go out"): the clock opens a date and
     a time; Send becomes Schedule. The email is kept as shown, and goes out from the server then. */
  const [later, setLater] = useState(false);           // choosing when, in the clock's pill
  const [when, setWhen] = useState(tomorrowMorning);   // { date, time }
  const [scheduled, setScheduled] = useState({ rows: [], missing: false });
  const [booked, setBooked] = useState(null);          // { at, group, count } once scheduled
  /* The list on paper (user, 2026-10-28: "Allow user to print prayer list. Have print button next to
     schedule clock button"): the same page the email is, in Pillar's print preview, which prints —
     or in the desktop app, which can't, saves a PDF. As it reads here, saved or not. */
  const [printing, setPrinting] = useState(false);
  const addRef = useRef(null);

  useEffect(() => { tapOpen(); }, []);
  useEffect(() => {
    let live = true;
    (async () => {
      /* Fresh from the database, so someone added a minute ago is on it. */
      const [fresh, g, pn, px, sc, ph] = await Promise.all([
        fetchMembers(), fetchEmailGroups(), fetchPrayerNotes(), fetchPrayerExtras(), fetchScheduledPrayer(), fetchPrayerHidden(),
      ]);
      if (!live) return;
      setScheduled(sc);
      if (fresh?.length) setMembers(fresh);
      const all = { ...pn.notes, ...Object.fromEntries(px.extras.filter(x => x.note).map(x => [x.id, x.note])) };
      setSaved(pn.notes);
      setExtras(px.extras.map(({ id, name }) => ({ id, name })));
      setSavedExtras(px.extras);
      /* Every note starts folded away, its row marked. Anything typed while the list was
         still loading stays as typed. */
      setNotes(n => ({ ...all, ...Object.fromEntries(Object.entries(n).filter(([, v]) => String(v).trim())) }));
      setNotesMissing(pn.missing || px.missing);
      setHidden(new Set(ph.ids));
      setSavedHidden(new Set(ph.ids));
      setHiddenMissing(ph.missing);
      setGroups(g.groups || {});
      setMissing(!!g.missing);
      const names = Object.keys(g.groups || {});
      const remembered = lastGroup();
      setGroup(names.includes(remembered) ? remembered : names.find(n => /prayer/i.test(n)) || names[0] || '');
    })();
    return () => { live = false; };
  }, []);

  const inCare = useMemo(() => prayerPeople(members), [members]);
  const people = useMemo(() => inCare.filter(p => !hidden.has(p.id)), [inCare, hidden]);
  const leftOff = useMemo(() => inCare.filter(p => hidden.has(p.id)), [inCare, hidden]);
  /* Everyone on the list, alphabetical — the people added by hand among the people in care, each
     in their place the moment they're added (user, 2026-10-26: "make sure it immediately falls into
     the right spot alphabetically"). The email goes in the same order. */
  const everyone = useMemo(() => [...people, ...extras.map(x => ({ ...x, extra: true }))]
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })), [people, extras]);
  /* When the list changes — someone added, taken off or put back — the names already on it
     slide to their new places rather than jump (FLIP), measured against the list itself so
     scrolling the sheet doesn't count as moving. */
  const listRef = useRef(null);
  const rowEls = useRef(new Map());
  const rowAt = useRef({ order: '', at: new Map() });
  const order = everyone.map(p => p.id).join(',');
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const box = list.getBoundingClientRect();
    const was = rowAt.current;
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const at = new Map();
    for (const [id, el] of rowEls.current) {
      if (!el.isConnected) continue;
      const r = el.getBoundingClientRect();
      const now = { x: r.left - box.left, y: r.top - box.top };
      at.set(id, now);
      const before = was.at.get(id);
      if (was.order && was.order !== order && before && !still && el.animate
        && (before.x !== now.x || before.y !== now.y)) {
        el.animate([{ transform: `translate(${before.x - now.x}px, ${before.y - now.y}px)` }, { transform: 'none' }],
          { duration: 340, easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)' });
      }
    }
    rowAt.current = { order, at };
  });
  const lines = useMemo(() => everyone.map(p => prayerLine(p, notes[p.id])), [everyone, notes]);
  const hasNote = p => !!(notes[p.id] || '').trim();
  /* What has changed here and not been saved: notes, and who was added or taken off. */
  const unsaved = inCare.filter(p => (notes[p.id] || '').trim() !== (saved[p.id] || '').trim());
  const extraChanges = prayerExtrasDiff(savedExtras, extras.map(x => ({ ...x, note: notes[x.id] || '' })));
  const hiddenChanges = {
    hide: [...hidden].filter(id => !savedHidden.has(id)),
    show: [...savedHidden].filter(id => !hidden.has(id)),
  };
  const changes = unsaved.length + extraChanges.added.length + extraChanges.changed.length + extraChanges.removed.length
    + hiddenChanges.hide.length + hiddenChanges.show.length;
  /* The list as it is laid out: everyone, then the add bar. */
  const cells = [...everyone.map((p, i) => ({ p, i })), { p: null, i: everyone.length }];
  const addName = cleanName(adding);
  const alreadyOn = (addName && everyone.find(p => p.name.toLowerCase() === addName.toLowerCase())) || null;
  const recipients = useMemo(() => (groups?.[group] || []).filter(r => /\S+@\S+\.\S+/.test(r.email || '')), [groups, group]);
  const subject = useMemo(() => prayerSubject(), []);
  const text = useMemo(() => prayerText(lines, { sender }), [lines, sender]);
  const names = Object.keys(groups || {});
  const sendAt = later ? new Date(`${when.date}T${when.time || '00:00'}`) : null;
  const laterOk = !!sendAt && !Number.isNaN(sendAt.getTime()) && sendAt.getTime() - Date.now() >= SOONEST_MS;
  /* Dated for the day it goes, when it goes later. */
  const shownSubject = laterOk ? prayerSubject(sendAt) : subject;

  /* A note's box as tall as what is in it. */
  const fitNote = el => { el.style.height = 'auto'; el.style.height = `${el.scrollHeight + 2}px`; };
  function addNote(p) {
    tapSelect();
    setOpen(o => ({ ...o, [p.id]: true }));
    /* The field is already there, folded away; into it as it slides open. */
    setTimeout(() => document.getElementById(`pl-note-${p.id}`)?.focus({ preventScroll: true }));
  }
  /* Clicking away from a note folds it back into its row (user, 2026-10-26: "when user
     types a care note, and clicks out of the box, minimize it back to original horizontal
     box but have a icon present"); the row, or its note mark, opens it again. */
  function foldNote(p) {
    setOpen(o => ({ ...o, [p.id]: false }));
  }
  /* Pressing the row toggles its note: open, it folds (user, 2026-10-26: "if box is extended and
     user clicks the same box that it collapses"); folded with a note, it opens. Whether it was open
     is taken at the press, because the press itself takes the cursor out of the note and folds it
     before the click arrives — without this, that click would open it straight back up. */
  const pressed = useRef(null);
  function pressRow(e, p) {
    pressed.current = e.target.closest('button, input, textarea') ? null : { id: p.id, open: !!open[p.id] };
  }
  function clickRow(e, p) {
    const was = pressed.current;
    pressed.current = null;
    if (!was || was.id !== p.id || e.target.closest('button, input, textarea')) return;
    if (was.open) { foldNote(p); document.getElementById(`pl-note-${p.id}`)?.blur(); }
    else if (hasNote(p)) addNote(p);
  }
  function removeNote(p) {
    tapSelect();
    setOpen(o => ({ ...o, [p.id]: false }));
    setNotes(n => ({ ...n, [p.id]: '' }));
  }

  /* Someone who isn't on the Care List, into their place on the list. */
  function addExtra() {
    if (!addName || alreadyOn) return;
    tapSelect();
    setExtras(x => [...x, { id: crypto.randomUUID(), name: addName }]);
    setAdding('');
    /* The bar stays at the end, ready for the next name. */
    setTimeout(() => addRef.current?.focus({ preventScroll: true }));
  }
  /* Off the prayer list: someone added by hand is gone from it; someone in care
     is only left off, and stays in care. */
  function takeOff(p) {
    if (p.extra) return removeExtra(p);
    tapSelect();
    setHidden(h => new Set(h).add(p.id));
  }
  function putBack(p) {
    tapSelect();
    setHidden(h => { const n = new Set(h); n.delete(p.id); return n; });
  }
  function removeExtra(p) {
    tapSelect();
    setExtras(x => x.filter(e => e.id !== p.id));
    setOpen(o => ({ ...o, [p.id]: false }));
    setNotes(n => ({ ...n, [p.id]: '' }));
  }

  /* true once nothing is left unsaved. */
  async function save({ quiet = false } = {}) {
    if (!changes) return true;
    if (saving || notesMissing) return false;
    setSaving(true); setError('');
    const a = unsaved.length
      ? await savePrayerNotes(unsaved.map(p => ({ id: p.id, note: notes[p.id] || '' })), user?.id)
      : { error: null };
    const b = a.error ? a : await savePrayerExtras(extraChanges, user?.id);
    const { error: err } = b.error || hiddenMissing ? b : await savePrayerHidden(hiddenChanges, user?.id);
    setSaving(false);
    if (err) { tapFailed(); setError(`Couldn't save the list: ${err.message}`); return false; }
    setSaved(Object.fromEntries(inCare.filter(p => (notes[p.id] || '').trim()).map(p => [p.id, notes[p.id].trim()])));
    setSavedHidden(new Set(hidden));
    setSavedExtras(extras.map(x => ({ ...x, note: (notes[x.id] || '').trim() })));
    if (!quiet) { tapSaved(); flashSaved('Prayer list saved'); }
    return true;
  }

  /* Kept as it reads now, dated for the day it goes; one email to each person on the group then. */
  async function schedule() {
    if (!laterOk || !recipients.length || !everyone.length || sending) return;
    const at = sendAt.toISOString();
    const ok = await confirmDialog({
      title: 'Schedule the prayer list?',
      message: `${lines.length} ${lines.length === 1 ? 'person' : 'people'} on the list, to ${recipients.length} `
        + `${recipients.length === 1 ? 'person' : 'people'} on ${group}, ${whenLabel(at)}. You can cancel it here until then.`,
      confirmLabel: 'Schedule',
    });
    if (!ok) return;
    tapConfirm();
    /* The list goes as it is here, and is kept that way: someone taken off stays off next time. */
    if (!notesMissing && !(await save({ quiet: true }))) return;
    setSending(true); setError('');
    const { error: err } = await schedulePrayerEmail({
      sendAt: at, group, subject: prayerSubject(sendAt), text, html: prayerHtml(lines, { sender }),
      replyTo, senderName: sender, createdBy: user?.id,
    });
    setSending(false);
    if (err) { tapFailed(); return setError(`Couldn't schedule it: ${err.message}`); }
    rememberGroup(group);
    setScheduled(await fetchScheduledPrayer());
    setBooked({ at, group, count: recipients.length });
    tapSaved();
  }
  async function unschedule(row) {
    if (!(await confirmDialog({
      title: 'Cancel this prayer list?',
      message: `It won’t go to ${row.group_name} ${whenLabel(row.send_at)}.`,
      confirmLabel: 'Cancel it', cancelLabel: 'Keep it', danger: true,
    }))) return;
    const { error: err } = await cancelScheduledEmail(row.id);
    if (err) { tapFailed(); setError(`Couldn't cancel it: ${err.message}`); }
    else { tapSaved(); flashSaved('Scheduled prayer list cancelled'); }
    setScheduled(await fetchScheduledPrayer());
  }

  async function close() {
    if (sending) return false;
    const leaving = [
      changes && `${changes} ${changes === 1 ? 'change has' : 'changes have'} not been saved.`,
    ].filter(Boolean);
    if (leaving.length && !result && !booked && !(await confirmDialog({
      title: 'Leave without saving?', message: leaving.join(' '),
      confirmLabel: 'Leave', danger: true,
    }))) return false;
    tapClose();
    onClose();
    return true;
  }

  /* To the Groups page — where groups are made — once the sheet has closed. */
  async function toGroups() {
    if (await close()) navigate('/groups');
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
    /* The list goes as it is here, and is kept that way: someone taken off stays off next time. */
    if (!notesMissing && !(await save({ quiet: true }))) return;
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
        <div className="modal-body" key={booked ? 'booked' : result ? 'done' : sending ? 'sending' : step}>
          {booked ? (
            <div className="pl-done">
              <div className="pl-done-ic"><Icon d={P.clock} size={26} /></div>
              <p className="pl-done-title">Scheduled for {whenLabel(booked.at)}</p>
              <p className="pl-done-sub">
                To {booked.count} {booked.count === 1 ? 'person' : 'people'} on {booked.group}, from noreply@bethesdaupdates.org.
                You can cancel it here until then.
              </p>
            </div>
          ) : result ? (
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
            {inCare.length === 0 && <p className="pl-empty">Nobody is on the Care List right now.</p>}
            <div className="pl-list" ref={listRef}>
              {/* Two columns, filled across (1 2 / 3 4 …), each stacking on its own.
                  On a phone they fold into one, and `order` keeps it 1 2 3 4. */}
              {[0, 1].map(c => (
                <div key={c} className="pl-col">
                  {cells.filter((_, i) => i % 2 === c).map(({ p, i }) => p ? (
                    <div key={p.id} style={{ order: i }}
                      className={`pl-row${p.extra ? ' extra' : ''}${open[p.id] ? ' on' : ''}${!open[p.id] && hasNote(p) ? ' noted' : ''}`}
                      ref={el => { if (el) rowEls.current.set(p.id, el); else rowEls.current.delete(p.id); }}
                      onMouseDown={e => pressRow(e, p)} onClick={e => clickRow(e, p)}>
                      <div className="pl-row-top">
                        <span className="pl-name">{p.name}</span>
                        <span className="pl-row-tools">
                          {open[p.id] ? (
                            /* Pressing these keeps the note's focus, so it doesn't fold away under the press. */
                            <button type="button" className="pl-note-btn ghost" onMouseDown={e => e.preventDefault()} onClick={() => removeNote(p)}>Remove note</button>
                          ) : hasNote(p) ? (
                            <button type="button" className="pl-note-mark" onClick={() => addNote(p)}
                              aria-label={`Note for ${p.name}: ${notes[p.id].trim()}`} title={notes[p.id].trim()}>
                              <Icon d={P.doc} size={15} />
                            </button>
                          ) : (
                            <button type="button" className="pl-note-btn" onClick={() => addNote(p)}>
                              <Icon d={P.plus} size={14} />Add note
                            </button>
                          )}
                          {(p.extra || !hiddenMissing) && (
                            <button type="button" className="pl-person-x" onMouseDown={e => e.preventDefault()} onClick={() => takeOff(p)}
                              aria-label={`Take ${p.name} off the prayer list`} title="Take off the prayer list">
                              <Icon d={P.close} size={14} />
                            </button>
                          )}
                        </span>
                      </div>
                      {/* Always here, folded away until Add note, so it can slide open and shut. */}
                      <div className="pl-note" inert={!open[p.id]}>
                        <div className="pl-note-clip">
                          {/* Grows with the note, a line at a time; Enter still finishes it. */}
                          <textarea id={`pl-note-${p.id}`} className="pl-line-input" rows={1} value={notes[p.id] || ''}
                            maxLength={PRAYER_NOTE_MAX}
                            placeholder="e.g. having surgery Thursday"
                            onChange={e => { setNotes(n => ({ ...n, [p.id]: e.target.value })); fitNote(e.currentTarget); }}
                            onFocus={e => fitNote(e.currentTarget)}
                            onBlur={() => foldNote(p)}
                            onKeyDown={e => {
                              if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); e.currentTarget.blur(); }
                            }}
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
            {leftOff.length > 0 && (
              <div className="pl-off">
                <span className="pl-off-label">Left off the list</span>
                <div className="pl-off-set">
                  {leftOff.map(p => (
                    <button key={p.id} type="button" className="pl-off-pill" onClick={() => putBack(p)}
                      aria-label={`Put ${p.name} back on the prayer list`} title="Put back on the prayer list">
                      {p.name}<Icon d={P.plus} size={14} />
                    </button>
                  ))}
                </div>
              </div>
            )}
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
                <button type="button" className="pl-group new" onClick={toGroups}>
                  <Icon d={P.users} size={14} />Manage groups
                </button>
              </div>
            )}
            {group && !recipients.length && <p className="sf-note">Nobody on {group} has an email address yet.</p>}
            <p className="pl-from">
              <Icon d={P.mail} size={15} />
              <span>From the church’s address, noreply@bethesdaupdates.org.{replyTo && <> Replies come to {replyTo}.</>}</span>
            </p>

            {scheduled.rows.length > 0 && (
              <div className="pl-scheduled">
                <p className="pl-scheduled-title">Scheduled</p>
                {scheduled.rows.map(r => (
                  <div key={r.id} className="pl-scheduled-row">
                    <Icon d={P.clock} size={15} />
                    <span>{whenLabel(r.send_at)} to <b>{r.group_name}</b>{r.sender_name ? `, by ${r.sender_name}` : ''}</span>
                    <button type="button" className="pl-note-btn ghost" onClick={() => unschedule(r)}>Cancel</button>
                  </div>
                ))}
              </div>
            )}

            <p className="gf-q">What they’ll get</p>
            <div className="pl-preview">
              <p className="pl-preview-subject">{shownSubject}</p>
              <p className="pl-preview-lede">Please keep these in your prayers:</p>
              <ul>{lines.map((l, i) => <li key={everyone[i]?.id || i}>{l}</li>)}</ul>
            </div>
          </>)}

          {error && <p className="modal-error">{error}</p>}
        </div>

        <div className="modal-foot">
          {booked ? (
            <button className="btn-primary" onClick={close}>Done</button>
          ) : result ? (<>
            {failedEmails.length > 0 && <button className="btn-ghost" onClick={() => send(failedEmails)}>Try those again</button>}
            <button className="btn-primary" onClick={close}>Done</button>
          </>) : step === 0 ? (<>
            <span className="pl-foot-note">{changes ? `${changes} not saved` : ''}</span>
            <button className="btn-ghost" onClick={close} disabled={sending}>Cancel</button>
            <button className="btn-ghost" onClick={() => save()} disabled={!changes || saving || notesMissing}>
              {saving ? 'Saving…' : 'Save'}
            </button>
            <button className="btn-primary" onClick={() => setStep(1)} disabled={!everyone.length}>Next</button>
          </>) : (<>
            <button className="btn-ghost" onClick={() => setStep(0)} disabled={sending}>Back</button>
            {/* The clock grows into a pill, and the date and time are chosen inside it (user,
                2026-10-26: "make the button animate extend and user can choose date and time from
                within that button"), with Pillar's own calendar and time list, never the browser's (user:
                "Make sure we use our own calendar when selecting time and date"). The clock again closes it. */}
            <button type="button" className="pl-print" disabled={sending || !everyone.length}
              onClick={() => { tapSelect(); setPrinting(true); }} aria-label="Print the prayer list" title="Print">
              <Icon d={P.print} size={20} />
            </button>
            {!scheduled.missing && (
              <div className={`pl-when${later ? ' open' : ''}${later && !laterOk ? ' bad' : ''}`}>
                <button type="button" className="pl-when-clock" disabled={sending}
                  onClick={() => { tapSelect(); setError(''); if (!later) setWhen(tomorrowMorning()); setLater(l => !l); }}
                  aria-expanded={later} aria-label={later ? 'Send now instead' : 'Send it later'} title={later ? 'Send now instead' : 'Send it later'}>
                  <Icon d={P.clock} size={20} />
                </button>
                <div className="pl-when-fields" inert={!later}>
                  <div className="pl-when-clip">
                    <DateField value={when.date} min={dayOf(new Date())} required float
                      onChange={v => setWhen(w => ({ ...w, date: v || w.date }))} />
                    <TimeField value={when.time} placeholder="Time" onChange={v => setWhen(w => ({ ...w, time: v }))} />
                  </div>
                </div>
              </div>
            )}
            {later ? (
              <button className="btn-primary" onClick={schedule} disabled={sending || !laterOk || !recipients.length || !everyone.length}
                title={laterOk ? undefined : 'At least five minutes from now'}>
                {sending ? 'Scheduling…' : 'Schedule'}
              </button>
            ) : (
              <button className="btn-primary" onClick={() => send()} disabled={sending || !recipients.length || !everyone.length}>
                <Icon d={P.send} size={16} />
                {sending ? 'Sending…' : recipients.length ? `Send to ${recipients.length} ${recipients.length === 1 ? 'person' : 'people'}` : 'Send'}
              </button>
            )}
          </>)}
        </div>
      </div>
      {/* Over the sheet; a click in it stays in it, not on the backdrop that closes the sheet. */}
      {printing && (
        <div onClick={e => e.stopPropagation()}>
          <DocPreviewModal html={prayerHtml(lines, { columns: 2 })} filename={`prayer-list-${dayOf(new Date())}`} title="Prayer list"
            onClose={() => setPrinting(false)} />
        </div>
      )}
    </div>
  );
}
