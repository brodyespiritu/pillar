import { useEffect, useRef, useState } from 'react';
import { P, Icon } from '../../lib/icons';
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
 *   1. their mobile number → a code by text (the member-info-update function)
 *   2. the code (and, when a family shares the number, which one of them it is)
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
  const [step, setStep] = useState('phone');      // phone · code · choose · review · done
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [people, setPeople] = useState([]);
  const [ticket, setTicket] = useState('');
  const [session, setSession] = useState('');
  const [profile, setProfile] = useState(null);
  const [edits, setEdits] = useState({});         // line → its new value (only lines that differ)
  const [editing, setEditing] = useState({});     // line → what's in its box
  const [lineErrors, setLineErrors] = useState({});
  const [photo, setPhoto] = useState(null);       // a new photo, as a data URL
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [canResend, setCanResend] = useState(false);
  const [done, setDone] = useState('');           // saved · withdrawn
  const fileRef = useRef(null);
  const resendTimer = useRef(null);
  const topRef = useRef(null);

  useEffect(() => () => clearTimeout(resendTimer.current), []);
  /* each step starts at the top of the page */
  useEffect(() => { topRef.current?.scrollTo?.({ top: 0 }); }, [step]);

  const go = (s) => { setError(''); setStep(s); };

  async function sendCode(e) {
    e?.preventDefault();
    if (busy) return;
    if (String(phone).replace(/\D/g, '').length < 10) { setError('Type the 10-digit mobile number the church has for you.'); return; }
    setBusy(true); setError('');
    try {
      const r = await infoCall({ action: 'request', phone });
      setCode('');
      setCanResend(false);
      clearTimeout(resendTimer.current);
      resendTimer.current = setTimeout(() => setCanResend(true), (r?.resend_after || 60) * 1000);
      go('code');
    } catch (err) {
      setError(err.message);
    } finally { setBusy(false); }
  }

  /* A verified visit: their record, with whatever they sent before and haven't had looked at yet put back in. */
  function opened(r) {
    const p = r.profile || {};
    const again = profile && profile.member_id === p.member_id;   // back after a long pause: keep what they did
    setSession(r.session);
    setProfile(p);
    if (!again) {
      const pending = p.pending || null;
      const fromBefore = {};
      for (const c of pending?.changes || []) if (!sameValue(c.field, p[c.field], c.after)) fromBefore[c.field] = c.after;
      setEdits(fromBefore);
      setPhoto(pending?.photo || null);
      setNote(pending?.note || '');
      setEditing({});
      setLineErrors({});
    }
    go('review');
  }

  async function checkCode(e) {
    e?.preventDefault();
    if (busy) return;
    if (code.replace(/\D/g, '').length !== 6) { setError('Type the 6-digit code from the text.'); return; }
    setBusy(true); setError('');
    try {
      const r = await infoCall({ action: 'verify', phone, code });
      if (r.status === 'ready') opened(r);
      else if (r.status === 'choose') { setTicket(r.ticket); setPeople(r.people || []); go('choose'); }
      else setError("We couldn't find a church record we can update with this number. Please call the church office.");
    } catch (err) {
      setError(err.message);
    } finally { setBusy(false); }
  }

  async function choose(choice) {
    if (busy) return;
    setBusy(true); setError('');
    try {
      opened(await infoCall({ action: 'choose', phone, ticket, choice }));
    } catch (err) {
      if (err.code === 'ticket_expired') { setCode(''); go('phone'); }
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
      if (err.code === 'session_expired') { setCode(''); go('phone'); setError(err.message); return; }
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
        <form className="rsvp-card" onSubmit={sendCode} noValidate>
          <h1 className="rsvp-title">Update your <em>info</em></h1>
          <p className="rsvp-sub">Type the mobile number the church has for you. We'll text you a code.</p>
          <div className="rsvp-field">
            <label className="rsvp-label" htmlFor="iu-phone">Mobile number</label>
            <input id="iu-phone" className="rsvp-input" type="tel" inputMode="tel" autoComplete="tel" enterKeyHint="send"
              placeholder="(000) 000-0000" value={phone} onChange={e => setPhone(formatAsTyped(e.target.value))} autoFocus />
          </div>
          {error && <p className="rsvp-error" role="alert">{error}</p>}
          <button className="rsvp-go" type="submit" disabled={busy}>{busy ? 'Sending…' : 'Text me a code'}</button>
          <p className="iu-fine">One text with a code. Message and data rates may apply.</p>
        </form>
      </div>
    );
  }

  /* ── 2. The code ── */
  if (step === 'code') {
    return (
      <div className="rsvp-wrap" ref={topRef}>
        <form className="rsvp-card" onSubmit={checkCode} noValidate>
          <h1 className="rsvp-title">Enter your <em>code</em></h1>
          <p className="rsvp-sub">We texted a 6-digit code to <strong className="iu-strong">{phone}</strong>.</p>
          <div className="rsvp-field">
            <label className="rsvp-label" htmlFor="iu-code">Code</label>
            <input id="iu-code" className="rsvp-input iu-code" type="text" inputMode="numeric" autoComplete="one-time-code"
              pattern="[0-9]*" maxLength={6} enterKeyHint="go" value={code} autoFocus
              onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} />
          </div>
          {error && <p className="rsvp-error" role="alert">{error}</p>}
          <button className="rsvp-go" type="submit" disabled={busy}>{busy ? 'Checking…' : 'Continue'}</button>
          <div className="iu-row">
            <button type="button" className="iu-btn" onClick={sendCode} disabled={!canResend || busy}>Send a new code</button>
            <button type="button" className="iu-btn" onClick={() => { setCode(''); go('phone'); }}>Use a different number</button>
          </div>
          <p className="iu-fine">No text after a few minutes? The church may not have this number for you. Please call the church office.</p>
        </form>
      </div>
    );
  }

  /* ── 2b. A family that shares the number ── */
  if (step === 'choose') {
    return (
      <div className="rsvp-wrap" ref={topRef}>
        <main className="rsvp-card">
          <h1 className="rsvp-title">Which one is <em>you</em>?</h1>
          <p className="rsvp-sub">This number is on more than one person's record.</p>
          <div className="iu-people">
            {people.map(p => (
              <button type="button" key={p.choice} className="iu-person" disabled={busy} onClick={() => choose(p.choice)}>{p.name}</button>
            ))}
          </div>
          {error && <p className="rsvp-error" role="alert">{error}</p>}
        </main>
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
