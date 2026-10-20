import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { initials as initialsOf } from '../../lib/members';
import { tapSelect, tapSaved, tapFailed } from '../../lib/haptics';
import { touchIdAvailable, touchIdOn, touchIdTurnOn, touchIdCheck, touchIdName, inApp } from '../../lib/touchId';
/* Someone at a laptop with Pillar's Home on the screen — the screen swapped in
   for the photo's own, at its angle, so it reads as the real thing. */
import laptopPhoto from '../../assets/pin-laptop.jpg';
import './PINPage.css';

/*
 * The PIN screen.
 *
 * On a phone, a sheet from the bottom, like everything else there, with the
 * lock as the whole of the identity — no heading, no instruction line. A
 * keypad under a padlock does not need to be told what it is for.
 *
 * On a computer, a page of its own in two halves: on the left a sign-in column
 * — the lock, "Welcome back", the dots and the keypad, down its centre — and
 * on the right a photograph of someone at a laptop with Pillar open, with
 * the name and a line about what it is for set over it. The
 * phone-only and computer-only parts are both in the markup; PINPage.css shows
 * the ones that belong.
 *
 * The lock is the two Material icons, with the closed one's shackle redrawn as
 * a stroked arc so it can move on its own: it presses down, and only then does
 * the icon swap to the open one.
 */

/*
 * The lock, in pieces so the shackle can move on its own.
 *
 * The icon cannot simply be split to get there: its first sub-path is the body
 * AND the outer arch as one outline, and the third is the arch's inner hole,
 * relying on fill-rule to punch it through. Filling that third path alone draws
 * a solid dome, not a shackle.
 *
 * So the shackle is redrawn as a stroked arc, using the icon's own geometry —
 * outer radius 208.5 and inner 102.5 about x=480, which is a 106-wide band on a
 * 155.5 centreline, springing from y=-724.5 with legs down to the body at
 * -660.9. Stroking it also makes it far easier to animate than a fill.
 */
const BODY = 'M246.78-62.48q-43.72 0-74.86-31.14-31.14-31.13-31.14-74.86v-386.43q0-43.73 31.14-74.87 31.14-31.13 74.86-31.13h466.44q43.72 0 74.86 31.13 31.14 31.14 31.14 74.87v386.43q0 43.73-31.14 74.86-31.14 31.14-74.86 31.14H246.78Z';
const KEYHOLE = 'M536.5-305.2q23.5-23.5 23.5-56.5t-23.5-56.5Q513-441.7 480-441.7t-56.5 23.5Q400-394.7 400-361.7t23.5 56.5q23.5 23.5 56.5 23.5t56.5-23.5Z';
const SHACKLE = 'M324.52-660.91V-724.52A155.48 155.48 0 0 1 635.48-724.52V-660.91';

/* Open padlock — the shackle has swung left and merged into the body. */
const OPEN_BODY = 'M246.78-62.48q-43.72 0-74.86-31.14-31.14-31.13-31.14-74.86v-386.43q0-43.73 31.14-74.87 31.14-31.13 74.86-31.13h335.7v-63.61q0-43.41-29.63-73.79Q523.22-828.7 480-828.7q-33.18 0-58.07 18.44-24.89 18.43-35.89 46.26-7.95 17.96-24.97 28.72-17.03 10.76-36.8 10.76-22.4 0-36.73-16.65-14.32-16.66-8.5-37.87 12.13-62.92 68.48-109.29Q403.86-934.7 480-934.7q86.96 0 147.72 61.33 60.76 61.33 60.76 148.85v63.61h24.74q43.72 0 74.86 31.13 31.14 31.14 31.14 74.87v386.43q0 43.73-31.14 74.86-31.14 31.14-74.86 31.14H246.78Z';

const KEYS = [['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9'], ['', '0', '⌫']];

/* Press, then pop. Kept here so the hold on the unmount and the CSS cannot
 * drift apart. */
const PRESS_MS = 190;
const POP_MS = 430;

/*
 * The fingerprint, as separate ridges so each can light on its own (Lucide's
 * "fingerprint", ISC). RIDGE_ORDER is when each one turns red once a finger is
 * recognised — from the centre outwards, the way a reader sweeps.
 */
const RIDGES = [
  'M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4',
  'M14 13.12c0 2.38 0 6.38-1 8.88',
  'M17.29 21.02c.12-.6.43-2.3.5-3.02',
  'M2 12a10 10 0 0 1 18-6',
  'M2 16h.01',
  'M21.8 16c.2-2 .131-5.354 0-6',
  'M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 .34-2',
  'M8.65 22c.21-.66.45-1.32.57-2',
  'M9 6.8a6 6 0 0 1 9 5.2v2',
];
const RIDGE_ORDER = [0, 1, 5, 7, 8, 6, 3, 4, 2];
/* How long the red sweep plays before the lock opens. */
const READ_MS = 1200;

export default function PINPage({ overlay = false }) {
  const { user, profile, verifyPin, checkPin: pinIsRight, unlock, signOut } = useAuth();
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [shake, setShake] = useState(false);
  const [phase, setPhase] = useState('locked');   // locked | pressing | open

  /*
   * Touch ID (lib/touchId.js). `touch` is what this computer can do for this
   * person: 'unknown' while asking, 'none' (no sensor), 'offer' (a sensor, not
   * turned on yet) or 'on'. Turning it on takes the PIN first (`enrol` asked
   * for, then `enrolling` once the PIN was right); `usePin` is someone who
   * would rather type. `read` is the fingerprint's own state: idle, reading
   * (the system prompt is up), ok (the red sweep) or fail.
   */
  const name = touchIdName();
  const [touch, setTouch] = useState('unknown');
  const [usePin, setUsePin] = useState(false);
  const [enrol, setEnrol] = useState(false);
  const [enrolling, setEnrolling] = useState(false);
  const [read, setRead] = useState('idle');
  const [fpMsg, setFpMsg] = useState('');
  const fingerView = enrolling || (touch === 'on' && !usePin);

  /* The key last typed on a keyboard, lit on the keypad for a moment so the
     press shows where a tap would have. */
  const [lit, setLit] = useState('');
  const litTimer = useRef(null);

  const initials = initialsOf(profile?.name || '');
  const first = String(profile?.name || '').trim().split(/\s+/)[0] || 'there';
  const busy = phase !== 'locked';

  function pressKey(k) {
    if (busy || enrolling || read === 'ok') return;
    /* Typing a digit over the fingerprint means the PIN, so bring the keypad. */
    if (fingerView) setUsePin(true);
    if (k === '⌫') { tapSelect(); setPin(p => p.slice(0, -1)); setError(''); return; }
    if (!k || pin.length >= 4) return;
    tapSelect();
    const next = pin + k;
    setPin(next);
    if (next.length === 4) checkPin(next);
  }

  /*
   * The keyboard works the keypad: the number keys (and the number pad) type a
   * digit, Backspace or Delete takes one off. Listened for before anything
   * else on the page, and kept from it — when Pillar locks while someone is
   * mid-sentence in a box, the PIN must not land in that box underneath.
   * Shortcuts with Cmd, Ctrl or Alt are left alone.
   */
  const pressRef = useRef(pressKey);
  pressRef.current = pressKey;
  useEffect(() => {
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur?.();
    const onKey = e => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const k = /^[0-9]$/.test(e.key) ? e.key
        : (e.key === 'Backspace' || e.key === 'Delete') ? '⌫' : null;
      if (!k) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat && k !== '⌫') return;
      pressRef.current(k);
      setLit(k);
      clearTimeout(litTimer.current);
      litTimer.current = setTimeout(() => setLit(''), 140);
    };
    window.addEventListener('keydown', onKey, true);
    return () => { window.removeEventListener('keydown', onKey, true); clearTimeout(litTimer.current); };
  }, []);

  async function checkPin(entered) {
    /* Turning Touch ID on: the PIN first, then the finger, then the lock. */
    const ok = enrol ? await pinIsRight(entered) : await verifyPin(entered, PRESS_MS + POP_MS);
    if (!ok) {
      tapFailed();
      setError('Incorrect PIN');
      setShake(true);
      setTimeout(() => { setShake(false); setPin(''); setError(''); }, 700);
      return;
    }
    tapSaved();
    if (enrol) {
      setEnrolling(true);
      /* A browser asks only in answer to a click; the app asks straight away. */
      setFpMsg(inApp() ? '' : 'Click the fingerprint, then touch the sensor.');
      return;
    }
    openLock();
  }

  /* Hold the screen long enough for the lock to finish. */
  function openLock() {
    setPhase('pressing');
    unlock(PRESS_MS + POP_MS);
    setTimeout(() => setPhase('open'), PRESS_MS);
  }

  /* The finger was read and accepted: the ridges light red, then the lock opens. */
  function recognised() {
    tapSaved();
    setRead('ok');
    setFpMsg('');
    setTimeout(openLock, READ_MS);
  }

  function notRecognised(message) {
    tapFailed();
    setRead('fail');
    setFpMsg(message);
    setTimeout(() => setRead('idle'), 600);
  }

  async function tryFinger() {
    if (read === 'reading' || read === 'ok' || busy) return;
    setRead('reading');
    setFpMsg('');
    const r = await touchIdCheck(user?.id);
    if (r === 'ok') recognised();
    else if (r === 'tap') { setRead('idle'); setFpMsg(`Click the fingerprint to use ${name}.`); }
    else if (r === 'pin') { setRead('idle'); setFpMsg(''); setUsePin(true); }
    else notRecognised('That didn’t work. Click the fingerprint to try again.');
  }

  async function turnOn() {
    if (read === 'reading' || read === 'ok') return;
    setRead('reading');
    setFpMsg('');
    if (await touchIdTurnOn(user)) { setTouch('on'); recognised(); }
    else { setRead('idle'); setFpMsg(`${name} wasn’t turned on. Click the fingerprint to try again, or skip.`); }
  }

  /* Can this computer read a finger, and has this person turned it on here? */
  useEffect(() => {
    let live = true;
    touchIdAvailable().then(can => {
      if (!live) return;
      setTouch(!can ? 'none' : touchIdOn(user?.id) ? 'on' : 'offer');
    });
    return () => { live = false; };
  }, [user?.id]);

  /* Once it's on, ask straight away — the Mac app's prompt and most browsers
     need no click; Safari answers 'tap', and the line says to click. */
  const asked = useRef(false);
  useEffect(() => {
    if (touch !== 'on' || usePin || asked.current) return;
    asked.current = true;
    const t = setTimeout(tryFinger, 350);
    return () => clearTimeout(t);
  }, [touch, usePin]);   // eslint-disable-line react-hooks/exhaustive-deps

  /* The app asks the system itself, which needs no click, so enrolling starts at once there. */
  useEffect(() => {
    if (enrolling && read === 'idle' && inApp()) turnOn();
  }, [enrolling]);   // eslint-disable-line react-hooks/exhaustive-deps

  const lead = enrolling ? `One touch to turn on ${name}.`
    : fingerView ? `Use ${name} to unlock Pillar.`
    : enrol ? `Enter your PIN, then touch the sensor to turn on ${name}.`
    : 'Type or tap your PIN to unlock Pillar.';

  return (
    <div className={`pin-wrap ${overlay ? 'overlay' : ''}`}>
      <div className={`pin-sheet ${phase}`}>
        <div className="pin-col">

          <div className="pin-lock" aria-hidden="true">
            <svg viewBox="0 -960 960 960" width="96" height="96" className="pin-lock-svg">
              {phase === 'open' ? (
                <>
                  <path d={OPEN_BODY} />
                  <path d={KEYHOLE} />
                </>
              ) : (
                <>
                  <path className="pin-shackle" d={SHACKLE} />
                  <path d={BODY} />
                  <path d={KEYHOLE} />
                </>
              )}
            </svg>
            {/* Whose lock it is, badged onto the corner the way the care tiles
                badge their category. */}
            <span className="pin-initials">{initials}</span>
          </div>

          <p className="pin-name">{profile?.name ?? 'Staff'}</p>
          {/* Computer only: the column's heading and the line under it. */}
          <h1 className="pin-hello">Welcome back, {first}</h1>
          <p className="pin-lead">{lead}</p>

          {fingerView ? (
            <div className="pin-fp-wrap">
              <button type="button" className={`pin-fp ${read}`} onClick={enrolling ? turnOn : tryFinger}
                aria-label={enrolling ? `Turn on ${name}` : `Unlock with ${name}`} disabled={busy}>
                <svg viewBox="0 0 24 24" className="pin-fp-svg" aria-hidden="true">
                  <g className="pin-fp-base">{RIDGES.map((d, i) => <path key={i} d={d} />)}</g>
                  <g className="pin-fp-red">
                    {RIDGES.map((d, i) => <path key={i} d={d} pathLength="1" style={{ '--n': RIDGE_ORDER[i] }} />)}
                  </g>
                </svg>
              </button>
              <p className="pin-fp-msg" role="status">{fpMsg || ' '}</p>
              {enrolling ? (
                <button type="button" className="pin-alt" onClick={openLock} disabled={busy || read === 'ok'}>Skip for now</button>
              ) : (
                <button type="button" className="pin-alt" onClick={() => { setUsePin(true); setFpMsg(''); }} disabled={busy || read === 'ok'}>Use PIN instead</button>
              )}
            </div>
          ) : (
          <>
          <div className={`pin-dots ${shake ? 'shake' : ''}`}>
            {[0, 1, 2, 3].map(i => (
              <span key={i} className={`pin-dot ${pin.length > i ? 'filled' : ''} ${error ? 'error' : ''}`} />
            ))}
          </div>

          <p className={`pin-error ${error ? 'on' : ''}`}>{error || ' '}</p>

          <div className="pin-keypad">
            {KEYS.map((row, r) => (
              <div key={r} className="pin-row">
                {row.map((k, i) => (
                  <button
                    key={i}
                    className={`pin-key ${!k ? 'invisible' : ''} ${k === '⌫' ? 'back' : ''} ${k && lit === k ? 'lit' : ''}`}
                    onClick={() => pressKey(k)}
                    disabled={!k || busy}
                  >
                    {k}
                  </button>
                ))}
              </div>
            ))}
          </div>

          {touch === 'on' && (
            <button type="button" className="pin-alt" onClick={() => { setUsePin(false); tryFinger(); }}>Use {name} instead</button>
          )}
          {touch === 'offer' && (
            <button type="button" className={`pin-alt${enrol ? ' on' : ''}`} aria-pressed={enrol}
              onClick={() => setEnrol(e => !e)}>
              {enrol ? `${name} turns on after your PIN` : `Unlock with ${name} next time`}
            </button>
          )}
          </>
          )}

          <p className="pin-switch">
            <span className="pin-notme">Not {first}? </span>
            <button className="pin-signout" onClick={signOut}>Sign out</button>
          </p>
        </div>
        <p className="pin-foot">Pillar for Bethesda Baptist Church</p>
      </div>

      {/* Computer only: the right half. */}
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
