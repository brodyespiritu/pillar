import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { askResetCode, checkResetCode, setNewPassword, MIN_PASSWORD } from '../../lib/passwordReset';
import { tapSelect, tapFailed, tapSaved } from '../../lib/haptics';
import { BODY, KEYHOLE, SHACKLE } from './lockPaths';
/* The PIN screen's photograph: someone at a laptop with Pillar open. */
import laptopPhoto from '../../assets/pin-laptop.jpg';
import './PINPage.css';
import './LoginPage.css';

/*
 * Signing in (user, 2026-10-21: "Change this screen (the logged out screen) to
 * match the pinpad screen but ask for username and password").
 *
 * The PIN screen's own layout and parts (PINPage.css): on a computer, a page in
 * two halves — the lock, the heading and the form down the centre of the left,
 * the photograph with the name and its line on the right; on a phone, a sheet
 * from the bottom, here over navy. In place of the dots and keypad, the email
 * that is a staff member's username and their password, then Sign in.
 *
 * Forgot your password? resets it here (2026-10-21: "do self serve password
 * reset. Maybe a unique way of confirming?"): their email, then a 6-digit code
 * texted to the phone on their staff record, typed on the PIN screen's own
 * keypad, then a new password — and they are signed in with it. The server
 * side is the staff-password-reset edge function.
 *
 * No Google button: nobody has ever signed in to Pillar that way.
 */
const KEYS = [['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9'], ['', '0', '⌫']];
const CODE_LEN = 6;
const RESEND_S = 30;

/* Supabase's words, in ours. */
function sayError(message) {
  const m = String(message || '');
  if (/invalid login credentials/i.test(m)) return 'That email and password don’t match.';
  if (/email not confirmed/i.test(m)) return 'This account hasn’t been confirmed yet. Ask an admin to send the invite again.';
  if (/network|fetch/i.test(m)) return 'Pillar can’t be reached. Check the connection and try again.';
  return m || 'That didn’t work. Try again.';
}

export default function LoginPage() {
  const { signInWithEmail } = useAuth();
  const [mode, setMode] = useState('signin');     // signin | email | code | password
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');           // a quiet line, e.g. "Password changed"
  const [loading, setLoading] = useState(false);
  /* The reset */
  const [code, setCode] = useState('');
  const [shake, setShake] = useState(false);
  const [ticket, setTicket] = useState('');
  const [pw1, setPw1] = useState('');
  const [pw2, setPw2] = useState('');
  const [resendIn, setResendIn] = useState(0);
  const codeRef = useRef('');

  function go(next) { setMode(next); setError(''); setNote(''); }

  async function handleSignIn(e) {
    e.preventDefault();
    if (loading) return;
    setError(''); setNote('');
    setLoading(true);
    const { error: err } = await signInWithEmail(email.trim(), password);
    if (err) setError(sayError(err.message));
    setLoading(false);
  }

  /* ── The reset ── */
  async function sendCode(e) {
    e?.preventDefault();
    if (loading || !email.trim()) return;
    setLoading(true); setError('');
    const res = await askResetCode(email);
    setLoading(false);
    if (res.error) { tapFailed(); return setError(res.error); }
    tapSelect();
    codeRef.current = ''; setCode('');
    setResendIn(RESEND_S);
    go('code');
  }

  /* "Text a new code" waits half a minute between asks. */
  useEffect(() => {
    if (!resendIn) return;
    const t = setTimeout(() => setResendIn(s => Math.max(0, s - 1)), 1000);
    return () => clearTimeout(t);
  }, [resendIn]);

  async function checkCode(c) {
    setLoading(true); setError('');
    const res = await checkResetCode(email, c);
    setLoading(false);
    if (res.error || !res.ticket) {
      tapFailed();
      setShake(true); setTimeout(() => setShake(false), 420);
      codeRef.current = ''; setCode('');
      return setError(res.error || 'That code isn’t right.');
    }
    tapSaved();
    setTicket(res.ticket);
    setPw1(''); setPw2('');
    go('password');
  }

  function press(k) {
    if (loading || !k) return;
    setError('');
    if (k === '⌫') { codeRef.current = codeRef.current.slice(0, -1); setCode(codeRef.current); return; }
    if (codeRef.current.length >= CODE_LEN) return;
    tapSelect();
    codeRef.current += k;
    setCode(codeRef.current);
    if (codeRef.current.length === CODE_LEN) checkCode(codeRef.current);
  }

  /* The keyboard works on the keypad too. */
  useEffect(() => {
    if (mode !== 'code') return;
    const onKey = e => {
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === 'Backspace') press('⌫');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  async function savePassword(e) {
    e.preventDefault();
    if (loading) return;
    if (pw1.length < MIN_PASSWORD) return setError(`Use at least ${MIN_PASSWORD} characters.`);
    if (pw1 !== pw2) return setError('The two passwords don’t match.');
    setLoading(true); setError('');
    const res = await setNewPassword(email, ticket, pw1);
    if (res.error) {
      setLoading(false); tapFailed();
      if (/start again/i.test(res.error)) { go('email'); setError(res.error); return; }
      return setError(res.error);
    }
    tapSaved();
    /* Straight in with it; if that fails for any reason, back to sign in. */
    const { error: err } = await signInWithEmail(email.trim(), pw1);
    setLoading(false);
    if (err) { setPassword(''); go('signin'); setNote('Your password is changed. Sign in with it.'); }
  }

  const heading = {
    signin: <>Sign in to <em>Pillar</em></>,
    email: <>Reset your <em>password</em></>,
    code: <>Enter the <em>code</em></>,
    password: <>Choose a new <em>password</em></>,
  }[mode];

  return (
    <div className="pin-wrap lg-wrap">
      <div className="pin-sheet lg-sheet">
        <div className="pin-col">
          <div className="pin-lock lg-lock" aria-hidden="true">
            <svg viewBox="0 -960 960 960" width="96" height="96" className="pin-lock-svg">
              <path className="pin-shackle" d={SHACKLE} />
              <path d={BODY} />
              <path d={KEYHOLE} />
            </svg>
          </div>

          <h1 className="lg-title" key={`h-${mode}`}>{heading}</h1>

          {mode === 'signin' && (<>
            <p className="pin-lead">Use your staff email and password.</p>
            <form className="lg-form" onSubmit={handleSignIn} noValidate>
              <label className="lg-field">
                <span>Email</span>
                <input type="email" inputMode="email" autoComplete="username" autoCapitalize="none" spellCheck={false}
                  value={email} onChange={e => { setEmail(e.target.value); setError(''); }}
                  placeholder="you@example.com" required />
              </label>
              <label className="lg-field">
                <span>Password</span>
                <input type="password" autoComplete="current-password"
                  value={password} onChange={e => { setPassword(e.target.value); setError(''); }}
                  placeholder="Your password" required />
              </label>
              {note && !error && <p className="lg-note" role="status">{note}</p>}
              <p className={`pin-error lg-error${error ? ' on' : ''}`} role="alert">{error || ' '}</p>
              <button className="lg-submit" type="submit" disabled={loading || !email.trim() || !password}>
                {loading ? 'Signing in…' : 'Sign in'}
              </button>
            </form>
            <button type="button" className="pin-alt lg-forgot" onClick={() => go('email')}>Forgot your password?</button>
          </>)}

          {mode === 'email' && (<>
            <p className="lg-lead">We’ll text a code to the phone on your staff record.</p>
            <form className="lg-form" onSubmit={sendCode} noValidate>
              <label className="lg-field">
                <span>Email</span>
                <input type="email" inputMode="email" autoComplete="username" autoCapitalize="none" spellCheck={false} autoFocus
                  value={email} onChange={e => { setEmail(e.target.value); setError(''); }} placeholder="you@example.com" required />
              </label>
              <p className={`pin-error lg-error${error ? ' on' : ''}`} role="alert">{error || ' '}</p>
              <button className="lg-submit" type="submit" disabled={loading || !email.trim()}>
                {loading ? 'Sending…' : 'Text me a code'}
              </button>
            </form>
            <button type="button" className="pin-alt lg-forgot" onClick={() => go('signin')}>Back to sign in</button>
          </>)}

          {mode === 'code' && (<>
            <p className="lg-lead">If {email.trim()} is a staff email with a phone on file, a {CODE_LEN}-digit code is on its way.</p>
            <div className={`pin-dots lg-dots ${shake ? 'shake' : ''}`} aria-label={`${code.length} of ${CODE_LEN} digits`}>
              {Array.from({ length: CODE_LEN }, (_, i) => (
                <span key={i} className={`pin-dot ${code.length > i ? 'filled' : ''} ${error ? 'error' : ''}`} />
              ))}
            </div>
            <p className={`pin-error ${error ? 'on' : ''}`} role="alert">{error || (loading ? 'Checking…' : ' ')}</p>
            <div className="pin-keypad">
              {KEYS.map((row, r) => (
                <div key={r} className="pin-row">
                  {row.map((k, i) => (
                    <button key={i} type="button" onClick={() => press(k)} disabled={!k || loading}
                      className={`pin-key ${!k ? 'invisible' : ''} ${k === '⌫' ? 'back' : ''}`}
                      aria-label={k === '⌫' ? 'Delete' : k || undefined}>
                      {k}
                    </button>
                  ))}
                </div>
              ))}
            </div>
            <div className="lg-links">
              <button type="button" className="pin-alt" onClick={() => sendCode()} disabled={loading || resendIn > 0}>
                {resendIn ? `Text a new code in ${resendIn}s` : 'Text a new code'}
              </button>
              <button type="button" className="pin-alt" onClick={() => go('signin')}>Back to sign in</button>
            </div>
          </>)}

          {mode === 'password' && (<>
            <p className="lg-lead">At least {MIN_PASSWORD} characters.</p>
            <form className="lg-form" onSubmit={savePassword} noValidate>
              {/* For a password manager: whose password this is. */}
              <input type="email" autoComplete="username" value={email} readOnly hidden />
              <label className="lg-field">
                <span>New password</span>
                <input type="password" autoComplete="new-password" autoFocus value={pw1}
                  onChange={e => { setPw1(e.target.value); setError(''); }} placeholder="New password" />
              </label>
              <label className="lg-field">
                <span>Again</span>
                <input type="password" autoComplete="new-password" value={pw2}
                  onChange={e => { setPw2(e.target.value); setError(''); }} placeholder="The same again" />
              </label>
              <p className={`pin-error lg-error${error ? ' on' : ''}`} role="alert">{error || ' '}</p>
              <button className="lg-submit" type="submit" disabled={loading || !pw1 || !pw2}>
                {loading ? 'Saving…' : 'Save and sign in'}
              </button>
            </form>
          </>)}
        </div>
        <p className="pin-foot">Pillar for Bethesda Baptist Church</p>
      </div>

      {/* Computer only: the right half, as on the PIN screen. */}
      <aside className="pin-art" aria-hidden="true">
        <img src={laptopPhoto} alt="" />
        <span className="pin-art-brand">
          <svg viewBox="0 0 62 48" width="36" height="28">
            <rect x="8"  y="5" width="15" height="38" rx="7.5" transform="rotate(18 15.5 24)" fill="currentColor" />
            <rect x="29" y="5" width="15" height="38" rx="7.5" transform="rotate(18 36.5 24)" fill="currentColor" />
          </svg>
          pillar
        </span>
        <span className="pin-art-copy">
          <span className="pin-art-big">Care for <em>every</em> member.<br />Welcome <em>every</em> guest.</span>
          <span className="pin-art-chips">
            <span className="pin-art-chip">Care, guests and texting in one place</span>
            <span className="pin-art-chip">Bethesda Baptist Church</span>
          </span>
        </span>
      </aside>
    </div>
  );
}
