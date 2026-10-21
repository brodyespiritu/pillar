import { useState } from 'react';
import { useAuth } from '../../context/AuthContext';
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
 * No Google button: nobody has ever signed in to Pillar that way. A forgotten
 * password is set again by an admin (Admin → Users → Reset login password), so
 * that is what "Forgot your password?" says.
 */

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
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [forgot, setForgot] = useState(false);

  async function handleSubmit(e) {
    e.preventDefault();
    if (loading) return;
    setError('');
    setLoading(true);
    const { error: err } = await signInWithEmail(email.trim(), password);
    if (err) setError(sayError(err.message));
    setLoading(false);
  }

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

          <h1 className="lg-title">Sign in to <em>Pillar</em></h1>
          <p className="pin-lead">Use your staff email and password.</p>

          <form className="lg-form" onSubmit={handleSubmit} noValidate>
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

            <p className={`pin-error lg-error${error ? ' on' : ''}`} role="alert">{error || ' '}</p>

            <button className="lg-submit" type="submit" disabled={loading || !email.trim() || !password}>
              {loading ? 'Signing in…' : 'Sign in'}
            </button>
          </form>

          <button type="button" className="pin-alt lg-forgot" aria-expanded={forgot} onClick={() => setForgot(f => !f)}>
            Forgot your password?
          </button>
          {forgot && (
            <p className="lg-help">An admin can set a new one for you in Admin → Users. Your username is your email.</p>
          )}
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
