import { useEffect, useRef, useState } from 'react';
import { P, Icon } from '../../lib/icons';
import FloatingList from '../../components/FloatingList';
import { formatAsTyped } from '../../lib/phone';
import { infoCall, photoFromFile } from '../../lib/infoUpdate';
import {
  FIELDS, cleanValue, sameValue, showValue, photoWanted, NOTE_MAX,
} from '../../../supabase/functions/_shared/infoUpdate.ts';
import './rsvp.css';
import './infoupdate.css';

/*
 * Update your info — bethesda.rsvp/update (user, 2026-12-08: "church members ... type in their phone
 * number, our texting service sends them a code that they enter to confirm their account. THEN,
 * information about their account in Pillar show up. Everything. Picture included. Try and prompt the
 * user to upload a recent photo. The user has the ability to hit "Edit" next to a line to edit the
 * information then hit Submit. That information then goes to homepage of pillar for us to see and
 * approve the changes.").
 *
 * Public, no sign-in, in the RSVP forms' look: one card, large type, one thing to do at a time.
 *   1. their mobile number
 *   2. "Before we begin": their first name, then one question from their record, as a dropdown, in place of
 *      a texted code (user, 2026-12-08: "ask them a question about their account but only in dropdown box
 *      form"; "question only but dont do deacon question") — the member-info-update function builds and checks them
 *   2b. a number the church doesn't have, or "My name isn't here": their first and last name, then two questions
 *      (user, 2026-12-08: "If someone types in a phone number that we don't have, ask them their name ... ask
 *      questions about their family (if they have) (If not, then their account like DOB)"); the number they typed
 *      is filled in as their mobile
 *   3. everything Pillar has on them, photo first; Edit beside each line changes it in place; Submit
 * Submit changes nothing on their record: staff approve it on Pillar's home page.
 */

const firstName = n => String(n || '').trim().split(/\s+/)[0] || '';
const initials = n => String(n || '').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('') || '?';
const longDate = iso => new Date(iso).toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
const monthYear = iso => new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

/* A birthday typed as MM/DD/YYYY: the slashes go in by themselves (as on the sign-up forms). */
const typedDate = s => {
  const d = String(s).replace(/\D/g, '').slice(0, 8);
  return [d.slice(0, 2), d.slice(2, 4), d.slice(4)].filter(Boolean).join('/');
};
/* What the edit box starts with: the line as it reads, a birthday as MM/DD/YYYY. */
const draftOf = (key, v) => {
  if (v == null) return '';
  if (key === 'birthday') { const [y, m, d] = String(v).split('-'); return y && m && d ? `${m}/${d}/${y}` : String(v); }
  if (key === 'phone') return showValue('phone', v);
  return String(v);
};

/* The keyboard and autofill each line should get on a phone. */
function inputProps(key) {
  if (key === 'name') return { autoComplete: 'name', autoCapitalize: 'words' };
  if (key === 'phone') return { type: 'tel', inputMode: 'tel', autoComplete: 'tel', placeholder: '(000) 000-0000' };
  if (key === 'email') return { type: 'email', inputMode: 'email', autoComplete: 'email', autoCapitalize: 'off', placeholder: 'you@email.com' };
  if (key === 'address') return { autoComplete: 'street-address', autoCapitalize: 'words', placeholder: 'Street, city, state, ZIP' };
  if (key === 'birthday') return { type: 'tel', inputMode: 'numeric', autoComplete: 'bday', placeholder: 'MM/DD/YYYY' };
  return {};
}

/* One line of their record: as it reads, with Edit beside it — or, while editing, the box itself. */
function Line({ f, original, value, changed, editing, draft, err, onEdit, onDraft, onDone, onCancel, onUndo }) {
  const id = `iu-${f.key}`;
  const shown = showValue(f.key, value);
  if (editing) {
    return (
      <div className="iu-line editing">
        <label className="iu-label" htmlFor={id}>{f.label}</label>
        {f.type === 'choice' ? (
          <div className="rsvp-picks iu-picks" id={id} role="radiogroup" aria-label={f.label}>
            {f.options.map(o => (
              <button type="button" role="radio" key={o} aria-checked={draft === o}
                className={`rsvp-pick${draft === o ? ' on' : ''}`} onClick={() => onDraft(o)}>{o}</button>
            ))}
          </div>
        ) : (
          <input id={id} className={`rsvp-input${err ? ' bad' : ''}`} value={draft} autoFocus
            aria-invalid={!!err} aria-describedby={err ? `${id}-err` : undefined} enterKeyHint="done"
            onChange={e => onDraft(f.key === 'phone' ? formatAsTyped(e.target.value) : f.key === 'birthday' ? typedDate(e.target.value) : e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); onDone(); } if (e.key === 'Escape') onCancel(); }}
            {...inputProps(f.key)} />
        )}
        {err && <p className="rsvp-field-error" id={`${id}-err`}>{err}</p>}
        <div className="iu-line-actions">
          <button type="button" className="iu-btn dark" onClick={onDone}>Done</button>
          <button type="button" className="iu-btn" onClick={onCancel}>Cancel</button>
        </div>
      </div>
    );
  }
  return (
    <div className={`iu-line${changed ? ' changed' : ''}`}>
      <div className="iu-line-main">
        <p className="iu-label">{f.label}{changed && <span className="iu-tag">Changed</span>}</p>
        <p className={`iu-value${shown ? '' : ' empty'}`}>{shown || 'Not on file'}</p>
        {changed && <p className="iu-was">Was: {showValue(f.key, original) || 'not on file'}</p>}
      </div>
      <div className="iu-line-btns">
        <button type="button" className="iu-btn" onClick={onEdit} aria-label={`Edit ${f.label.toLowerCase()}`}>Edit</button>
        {changed && <button type="button" className="iu-btn quiet" onClick={onUndo} aria-label={`Undo the change to ${f.label.toLowerCase()}`}>Undo</button>}
      </div>
    </div>
  );
}

/* A dropdown on "Before we begin", in Pillar's own design (user, 2026-12-08: "make sure we use our own dropdown
   design"): a field-sized button with one arrow, and the choices in Pillar's floating list (components/FloatingList,
   as on Reports), large enough for a thumb. Nothing slides or turns as it opens. Arrow keys move through the
   choices, Escape closes. */
function Pick({ id, label, placeholder, value, options, disabled, onChange }) {
  const [open, setOpen] = useState(false);
  const fieldRef = useRef(null);
  const buttonRef = useRef(null);
  const listRef = useRef(null);
  const optionRefs = useRef([]);
  const focusOnShow = useRef(false);

  /* The list is placed a moment after it opens; when it shows, the picked choice (or the first) takes focus, so the
     keys work at once. */
  const listShown = el => {
    listRef.current = el;
    if (!el || !focusOnShow.current) return;
    focusOnShow.current = false;
    const it = optionRefs.current[Math.max(0, options.indexOf(value))];
    it?.focus({ preventScroll: true });
    it?.scrollIntoView({ block: 'nearest' });
  };

  useEffect(() => {
    if (!open) return undefined;
    const away = e => {
      if (!fieldRef.current?.contains(e.target) && !listRef.current?.contains(e.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);

  const close = () => { setOpen(false); buttonRef.current?.focus(); };
  const choose = o => { close(); onChange(o); };
  const onListKey = e => {
    const i = optionRefs.current.indexOf(document.activeElement);
    const go = n => { e.preventDefault(); optionRefs.current[Math.max(0, Math.min(options.length - 1, n))]?.focus(); };
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(options.length - 1);
    else if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'Tab') setOpen(false);
  };

  return (
    <div className="rsvp-field">
      <span className="rsvp-label" id={`${id}-label`}>{label}</span>
      <div ref={fieldRef}>
        <button ref={buttonRef} type="button" id={id} disabled={disabled}
          className={`rsvp-input iu-pick${open ? ' open' : ''}${value ? '' : ' empty'}`}
          aria-haspopup="listbox" aria-expanded={open} aria-labelledby={`${id}-label ${id}`}
          onClick={() => { focusOnShow.current = !open; setOpen(!open); }}
          onKeyDown={e => { if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); focusOnShow.current = true; setOpen(true); } }}>
          <span className="iu-pick-text">{value || placeholder}</span>
          <Icon d={P.chevron} size={28} className="iu-pick-arrow" />
        </button>
      </div>
      {open && (
        <FloatingList anchor={fieldRef} open className="iu-list" role="listbox" aria-labelledby={`${id}-label`} maxHeight={380}>
          <div ref={listShown} onKeyDown={onListKey}>
            {options.map((o, i) => (
              <button key={o} type="button" role="option" aria-selected={o === value} ref={el => { optionRefs.current[i] = el; }}
                className={`iu-opt${o === value ? ' selected' : ''}`} onClick={() => choose(o)}>
                {o}
              </button>
            ))}
          </div>
        </FloatingList>
      )}
    </div>
  );
}

/* A line the church office keeps: shown, never edited here. */
function Kept({ label, children }) {
  return (
    <div className="iu-line kept">
      <div className="iu-line-main">
        <p className="iu-label">{label}</p>
        <div className="iu-value">{children}</div>
      </div>
    </div>
  );
}

export default function InfoUpdatePage() {
  const [step, setStep] = useState('phone');      // phone · check · name · namecheck · review · done
  const [phone, setPhone] = useState('');
  const [names, setNames] = useState([]);         // the first dropdown
  const [name, setName] = useState('');
  /* a number the church doesn't have (or "My name isn't here"): they type their name instead */
  const [notOnFile, setNotOnFile] = useState(false);
  const [first, setFirst] = useState('');
  const [last, setLast] = useState('');
  const [via, setVia] = useState('phone');
  const [questions, setQuestions] = useState(null);
  const [answers, setAnswers] = useState({});
  const [locked, setLocked] = useState(false);
  const [session, setSession] = useState('');
  const [profile, setProfile] = useState(null);
  const [edits, setEdits] = useState({});         // line → its new value (only lines that differ)
  const [editing, setEditing] = useState({});     // line → what's in its box
  const [lineErrors, setLineErrors] = useState({});
  const [photo, setPhoto] = useState(null);       // a new photo, as a data URL
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState('');           // saved · withdrawn
  const fileRef = useRef(null);
  const topRef = useRef(null);

  /* each step starts at the top of the page */
  useEffect(() => { topRef.current?.scrollTo?.({ top: 0 }); }, [step]);

  const go = (s) => { setError(''); setStep(s); };

  /* 1 → 2: their number, then the first dropdown */
  async function begin(e) {
    e?.preventDefault();
    if (busy) return;
    if (String(phone).replace(/\D/g, '').length < 10) { setError('Type the 10-digit mobile number the church has for you.'); return; }
    setBusy(true); setError('');
    try {
      const r = await infoCall({ action: 'start', phone });
      setName(''); setQuestions(null); setAnswers({}); setLocked(false);
      if (r.ask_name) { setNames([]); toName(true); return; }
      setNames(r.names || []);
      go('check');
    } catch (err) {
      setError(err.message);
    } finally { setBusy(false); }
  }

  /* their name picked: the question for it */
  async function pickName(value) {
    setName(value); setQuestions(null); setAnswers({}); setError('');
    if (!value) return;
    setBusy(true);
    try {
      const r = await infoCall({ action: 'questions', phone, name: value });
      setQuestions(r.questions || []);
    } catch (err) {
      if (err.code === 'start_over') go('phone');
      setError(err.message);
    } finally { setBusy(false); }
  }

  /* 2b. Found by name: a number the church doesn't have, or someone whose name isn't on the number */
  function toName(missing) {
    setNotOnFile(missing);
    setQuestions(null); setAnswers({}); setLocked(false);
    go('name');
  }
  async function findMe(e) {
    e?.preventDefault();
    if (busy) return;
    if (!first.trim() || !last.trim()) { setError('Type your first and last name.'); return; }
    setBusy(true); setError('');
    try {
      const r = await infoCall({ action: 'find', phone, first, last });
      setQuestions(r.questions || []); setAnswers({}); setLocked(false);
      go('namecheck');
    } catch (err) {
      setError(err.message);
    } finally { setBusy(false); }
  }
  async function confirmByName(e) {
    e?.preventDefault();
    if (busy || locked) return;
    if (!questions?.length || questions.some(q => !answers[q.id])) { setError('Please answer each question.'); return; }
    setBusy(true); setError('');
    try {
      opened(await infoCall({ action: 'confirm', phone, first, last, answers }));
    } catch (err) {
      if (err.code === 'too_many_attempts') setLocked(true);
      setError(err.message);
    } finally { setBusy(false); }
  }

  /* A verified visit: their record, with whatever they sent before and haven't had looked at yet put back in. */
  function opened(r) {
    const p = r.profile || {};
    const again = profile && profile.member_id === p.member_id;   // back after a long pause: keep what they did
    setSession(r.session);
    setProfile(p);
    setVia(r.via === 'name' ? 'name' : 'phone');
    if (!again) {
      const pending = p.pending || null;
      const fromBefore = {};
      for (const c of pending?.changes || []) if (!sameValue(c.field, p[c.field], c.after)) fromBefore[c.field] = c.after;
      /* found by name: the number they typed goes in as their mobile, ready to Submit (user: "to get them into their
         profile to set up a phone number") */
      const typed = cleanValue('phone', phone).value;
      if (r.via === 'name' && typed && !sameValue('phone', p.phone, typed)) fromBefore.phone = typed;
      setEdits(fromBefore);
      setPhoto(pending?.photo || null);
      setNote(pending?.note || '');
      setEditing({});
      setLineErrors({});
    }
    go('review');
  }

  async function confirm(e) {
    e?.preventDefault();
    if (busy || locked) return;
    if (!name || !questions?.length || questions.some(q => !answers[q.id])) { setError('Please pick your name and an answer.'); return; }
    setBusy(true); setError('');
    try {
      opened(await infoCall({ action: 'answer', phone, name, answers }));
    } catch (err) {
      if (err.code === 'start_over') go('phone');
      if (err.code === 'too_many_attempts') setLocked(true);
      setError(err.message);
    } finally { setBusy(false); }
  }

  /* ── Editing a line ── */
  const valueOf = key => (key in edits ? edits[key] : profile?.[key] ?? null);
  const startEdit = key => {
    setEditing(m => ({ ...m, [key]: draftOf(key, valueOf(key)) }));
    setLineErrors(m => { const n = { ...m }; delete n[key]; return n; });
  };
  const setDraft = (key, v) => {
    setEditing(m => ({ ...m, [key]: v }));
    if (lineErrors[key]) setLineErrors(m => { const n = { ...m }; delete n[key]; return n; });
  };
  const cancelEdit = key => {
    setEditing(m => { const n = { ...m }; delete n[key]; return n; });
    setLineErrors(m => { const n = { ...m }; delete n[key]; return n; });
  };
  /* Done: the box's value replaces the line, or says what's wrong with it. Putting back what was on file is no change. */
  function finishEdit(key) {
    const c = cleanValue(key, editing[key]);
    if (c.error) { setLineErrors(m => ({ ...m, [key]: c.error })); return false; }
    setEdits(m => {
      const n = { ...m };
      if (sameValue(key, profile?.[key], c.value)) delete n[key]; else n[key] = c.value ?? null;
      return n;
    });
    cancelEdit(key);
    return true;
  }
  const undo = key => setEdits(m => { const n = { ...m }; delete n[key]; return n; });

  async function onPhoto(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError('');
    try { setPhoto(await photoFromFile(file)); }
    catch (err) { setError(err.message || 'That photo could not be used. Please choose another.'); }
  }

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    /* a box still open counts as Done */
    const open = Object.keys(editing);
    const results = open.map(k => [k, cleanValue(k, editing[k])]);
    const bad = results.filter(([, c]) => c.error);
    if (bad.length) {
      setLineErrors(m => ({ ...m, ...Object.fromEntries(bad.map(([k, c]) => [k, c.error])) }));
      setError('Please fix the lines marked in red.');
      return;
    }
    const values = { ...edits };
    for (const [k, c] of results) {
      if (sameValue(k, profile?.[k], c.value)) delete values[k]; else values[k] = c.value ?? null;
    }
    setEdits(values);
    setEditing({});

    setBusy(true); setError('');
    try {
      const r = await infoCall({ action: 'submit', session, values, photo, note });
      if (r.status === 'nothing') { setError("You haven't changed anything yet. Tap Edit beside a line to change it."); return; }
      setDone(r.status);
      go('done');
    } catch (err) {
      if (err.code === 'session_expired') { go('phone'); setError(err.message); return; }
      if (err.fields) {
        /* a line the server refused opens again, with what's wrong under it */
        const keys = Object.keys(err.fields).filter(k => FIELDS.some(f => f.key === k));
        setEditing(m => ({ ...m, ...Object.fromEntries(keys.map(k => [k, draftOf(k, values[k])])) }));
        setLineErrors(err.fields);
      }
      setError(err.message);
    } finally { setBusy(false); }
  }

  /* ── 1. Their number ── */
  if (step === 'phone') {
    return (
      <div className="rsvp-wrap" ref={topRef}>
        <form className="rsvp-card" onSubmit={begin} noValidate>
          <h1 className="rsvp-title">Update your <em>info</em></h1>
          <p className="rsvp-sub">Type the mobile number the church has for you.</p>
          <div className="rsvp-field">
            <label className="rsvp-label" htmlFor="iu-phone">Mobile number</label>
            <input id="iu-phone" className="rsvp-input" type="tel" inputMode="tel" autoComplete="tel" enterKeyHint="go"
              placeholder="(000) 000-0000" value={phone} onChange={e => setPhone(formatAsTyped(e.target.value))} autoFocus />
          </div>
          {error && <p className="rsvp-error" role="alert">{error}</p>}
          <button className="rsvp-go" type="submit" disabled={busy}>{busy ? 'One moment…' : 'Continue'}</button>
        </form>
      </div>
    );
  }

  /* ── 2. Before we begin ── */
  if (step === 'check') {
    const ready = name && questions?.length && questions.every(q => answers[q.id]);
    return (
      <div className="rsvp-wrap" ref={topRef}>
        <form className="rsvp-card" onSubmit={confirm} noValidate>
          <h1 className="rsvp-title">Before we <em>begin</em></h1>
          <p className="rsvp-sub">Let's make sure it's you. Pick your name, then the answer that matches your church record.</p>
          <Pick id="iu-name" label="Your first name" placeholder="Choose your name" value={name} options={names}
            disabled={busy && !questions} onChange={pickName} />
          {(questions || []).map(q => (
            <Pick key={q.id} id={`iu-q-${q.id}`} label={q.label} placeholder="Choose one" value={answers[q.id] || ''} options={q.options}
              disabled={locked} onChange={v => { setAnswers(a => ({ ...a, [q.id]: v })); if (!locked) setError(''); }} />
          ))}
          {error && <p className="rsvp-error" role="alert">{error}</p>}
          <button className="rsvp-go" type="submit" disabled={busy || locked || !ready}>{busy && questions ? 'Checking…' : 'Continue'}</button>
          <div className="iu-row">
            <button type="button" className="iu-btn" onClick={() => toName(false)}>My name isn't here</button>
            <button type="button" className="iu-btn" onClick={() => go('phone')}>Use a different number</button>
          </div>
        </form>
      </div>
    );
  }

  /* ── 2b. Their name, when the number isn't the church's ── */
  if (step === 'name') {
    return (
      <div className="rsvp-wrap" ref={topRef}>
        <form className="rsvp-card" onSubmit={findMe} noValidate>
          <h1 className="rsvp-title">Let's find <em>you</em></h1>
          <p className="rsvp-sub">
            {notOnFile ? "We don't have that number yet. Type your name the way the church has it." : 'Type your name the way the church has it.'}
          </p>
          <div className="rsvp-field">
            <label className="rsvp-label" htmlFor="iu-first">First name</label>
            <input id="iu-first" className="rsvp-input" autoComplete="given-name" autoCapitalize="words" value={first}
              onChange={e => { setFirst(e.target.value); setError(''); }} autoFocus />
          </div>
          <div className="rsvp-field">
            <label className="rsvp-label" htmlFor="iu-last">Last name</label>
            <input id="iu-last" className="rsvp-input" autoComplete="family-name" autoCapitalize="words" enterKeyHint="go" value={last}
              onChange={e => { setLast(e.target.value); setError(''); }} />
          </div>
          {error && <p className="rsvp-error" role="alert">{error}</p>}
          <button className="rsvp-go" type="submit" disabled={busy}>{busy ? 'One moment…' : 'Continue'}</button>
          <div className="iu-row">
            <button type="button" className="iu-btn" onClick={() => go('phone')}>Use a different number</button>
          </div>
        </form>
      </div>
    );
  }

  /* ── 2c. Two questions, found by name ── */
  if (step === 'namecheck') {
    const ready = questions?.length && questions.every(q => answers[q.id]);
    return (
      <div className="rsvp-wrap" ref={topRef}>
        <form className="rsvp-card" onSubmit={confirmByName} noValidate>
          <h1 className="rsvp-title">Before we <em>begin</em></h1>
          <p className="rsvp-sub">Let's make sure it's you, {first.trim()}. Pick the answers that match your church record.</p>
          {(questions || []).map(q => (
            <Pick key={q.id} id={`iu-nq-${q.id}`} label={q.label} placeholder="Choose one" value={answers[q.id] || ''} options={q.options}
              disabled={locked} onChange={v => { setAnswers(a => ({ ...a, [q.id]: v })); if (!locked) setError(''); }} />
          ))}
          {error && <p className="rsvp-error" role="alert">{error}</p>}
          <button className="rsvp-go" type="submit" disabled={busy || locked || !ready}>{busy ? 'Checking…' : 'Continue'}</button>
          <div className="iu-row">
            <button type="button" className="iu-btn" onClick={() => go('name')}>Change your name</button>
            <button type="button" className="iu-btn" onClick={() => go('phone')}>Use a different number</button>
          </div>
        </form>
      </div>
    );
  }

  /* ── 4. Sent ── */
  if (step === 'done') {
    return (
      <div className="rsvp-wrap" ref={topRef}>
        <main className="rsvp-card rsvp-done">
          <div className="rsvp-tick"><Icon d={P.check} size={34} /></div>
          <h1 className="rsvp-title">{firstName(profile?.name) ? <>Thank you, <em>{firstName(profile.name)}</em></> : <>Thank <em>you</em></>}</h1>
          <p className="rsvp-sub">
            {done === 'withdrawn'
              ? "We'll leave your record as it is."
              : 'The church office will look over your changes and put them on your record.'}
          </p>
        </main>
      </div>
    );
  }

  /* ── 3. Everything Pillar has on them ── */
  const p = profile || {};
  const showPhoto = photo || p.photo_url;
  const wanted = photo ? null : photoWanted(p.photo_url, p.photo_updated_at);
  const ask = {
    none: "We don't have a picture of you yet.",
    unknown: 'Is this picture of you recent?',
    old: 'This picture is a few years old.',
  }[wanted];
  const family = Array.isArray(p.family) ? p.family : [];
  const groups = Array.isArray(p.groups) ? p.groups : [];

  return (
    <div className="rsvp-wrap" ref={topRef}>
      <form className="rsvp-card iu-card" onSubmit={submit} noValidate>
        <h1 className="rsvp-title">Hi, <em>{firstName(p.name) || 'friend'}</em></h1>
        <p className="rsvp-sub">This is what the church has for you. Tap Edit to change a line, then Submit.</p>
        {via === 'name' && 'phone' in edits && (
          <p className="iu-pending">We put in the number you typed as your mobile. Look everything over, then Submit.</p>
        )}

        {p.pending && (
          <p className="iu-pending">
            You sent changes on {longDate(p.pending.submitted_at)}. The church office hasn't looked them over yet, so they're filled in below. What you submit now takes their place.
          </p>
        )}

        <section className={`iu-photo${wanted ? ' ask' : ''}`} aria-label="Your photo">
          <div className="iu-avatar">
            {showPhoto ? <img src={showPhoto} alt={photo ? 'Your new photo' : 'Your photo on file'} /> : <span>{initials(p.name)}</span>}
          </div>
          <div className="iu-photo-text">
            {photo ? (<>
              <p className="iu-photo-head">Your new photo<span className="iu-tag">Changed</span></p>
              <p className="iu-photo-sub">The church office will put it on your record.</p>
            </>) : ask ? (<>
              <p className="iu-photo-head">{ask}</p>
              <p className="iu-photo-sub">Please add a recent photo of just you, so the church family can put a name to your face.</p>
            </>) : (
              <p className="iu-photo-head">Your photo</p>
            )}
            <input ref={fileRef} type="file" accept="image/*" hidden onChange={onPhoto} />
            <div className="iu-row left">
              <button type="button" className={`iu-btn${wanted ? ' dark' : ''}`} onClick={() => fileRef.current?.click()}>
                <Icon d={P.person} size={18} />{showPhoto ? 'Choose a new photo' : 'Add a photo'}
              </button>
              {photo && <button type="button" className="iu-btn quiet" onClick={() => setPhoto(null)}>Undo</button>}
            </div>
          </div>
        </section>

        <div className="iu-lines">
          {FIELDS.map(f => (
            <Line key={f.key} f={f} original={p[f.key]} value={valueOf(f.key)} changed={f.key in edits}
              editing={f.key in editing} draft={editing[f.key] ?? ''} err={lineErrors[f.key]}
              onEdit={() => startEdit(f.key)} onDraft={v => setDraft(f.key, v)}
              onDone={() => finishEdit(f.key)} onCancel={() => cancelEdit(f.key)} onUndo={() => undo(f.key)} />
          ))}
        </div>

        <h2 className="iu-h">Kept by the church office</h2>
        <div className="iu-lines">
          <Kept label="Family">
            {family.length
              ? <ul className="iu-list">{family.map((m, i) => <li key={i}>{m.name}{m.position ? <span className="iu-soft"> · {m.position}</span> : null}</li>)}</ul>
              : <span className="iu-soft">No one else on your family record</span>}
          </Kept>
          <Kept label="Your deacon">{p.deacon || <span className="iu-soft">None listed</span>}</Kept>
          <Kept label="Groups">{groups.length ? groups.join(', ') : <span className="iu-soft">None listed</span>}</Kept>
          {p.member_since && <Kept label="Member since">{monthYear(p.member_since)}</Kept>}
        </div>

        <div className="rsvp-field iu-note">
          <label className="rsvp-label" htmlFor="iu-note">Anything else we should change?<span className="rsvp-optional"> (optional)</span></label>
          <textarea id="iu-note" className={`rsvp-input rsvp-textarea${lineErrors.note ? ' bad' : ''}`} rows={4} maxLength={NOTE_MAX}
            placeholder="A new baby, a family member who moved, a group you joined" value={note} onChange={e => setNote(e.target.value)} />
          {lineErrors.note && <p className="rsvp-field-error">{lineErrors.note}</p>}
          {lineErrors.photo && <p className="rsvp-field-error">{lineErrors.photo}</p>}
        </div>

        {error && <p className="rsvp-error" role="alert">{error}</p>}
        <button className="rsvp-go" type="submit" disabled={busy}>{busy ? 'Sending…' : 'Submit'}</button>
      </form>
    </div>
  );
}
