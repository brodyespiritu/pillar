/*
 * Touch ID on the lock screen (user, 2026-10-20: "set up fingerprint for
 * Brody. Instead of a pin pad it should be a large finger print icon").
 *
 * Two ways in, picked by where Pillar is running:
 *
 *  · In the Mac app, the app asks the system itself (src-tauri/src/touchid.rs),
 *    because a web view is only offered the web's fingerprint sign-in when
 *    Apple has entitled the app as a browser.
 *  · In a browser, WebAuthn: a passkey made on this computer's own sensor
 *    (Touch ID on a Mac, Windows Hello, Face ID on an iPhone), asked for with
 *    the person's own verification required every time.
 *
 * It only ever stands in for the PIN on the lock screen — someone already
 * signed in, unlocking. Turning it on needs the PIN first, so a stranger at an
 * unlocked-but-asleep computer cannot enrol their own finger. What is kept is
 * per computer and per person, in this browser's storage: which way was set
 * up, and for WebAuthn the passkey's id (an identifier, not a secret).
 */

const KEY = userId => `pillar.touchid.${userId}`;

export const inApp = () => typeof window !== 'undefined'
  && !!(window.__TAURI__ || window.__TAURI_INTERNALS__ || window.isTauri);

async function native(cmd, args) {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke(cmd, args);
}

const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf)))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const challenge = () => crypto.getRandomValues(new Uint8Array(32));

/* What the system calls it here — an iPhone or iPad reads a face, not a finger. */
export const touchIdName = () => (typeof navigator !== 'undefined' && /iPhone|iPad/.test(navigator.userAgent) ? 'Face ID' : 'Touch ID');

/** Can this computer read a fingerprint at all? */
export async function touchIdAvailable() {
  if (inApp()) {
    try { return (await native('touch_id_available')) === true; } catch { return false; }   // an app from before Touch ID
  }
  try {
    return !!(window.PublicKeyCredential
      && await window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
  } catch { return false; }
}

function saved(userId) {
  try {
    const s = JSON.parse(localStorage.getItem(KEY(userId)) || 'null');
    /* Set up in the app, it is the app's to answer; in a browser, the browser's. */
    return s && (s.kind === 'app') === inApp() ? s : null;
  } catch { return null; }
}

/** Has this person turned Touch ID on, on this computer? */
export const touchIdOn = userId => !!(userId && saved(userId));

export function touchIdOff(userId) {
  try { localStorage.removeItem(KEY(userId)); } catch { /* storage blocked */ }
}

/*
 * Turn it on: one read of the finger, which makes the passkey in a browser.
 * The caller has just checked the PIN. Resolves true when it is on.
 */
export async function touchIdTurnOn(user) {
  if (!user?.id) return false;
  try {
    if (inApp()) {
      if ((await native('touch_id', { reason: 'turn on Touch ID' })) !== true) return false;
      localStorage.setItem(KEY(user.id), JSON.stringify({ kind: 'app' }));
      return true;
    }
    const cred = await navigator.credentials.create({
      publicKey: {
        challenge: challenge(),
        rp: { name: 'Pillar' },
        user: {
          id: new TextEncoder().encode(user.id),
          name: user.email || user.id,
          displayName: user.user_metadata?.full_name || user.email || 'Pillar',
        },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
        attestation: 'none',
        timeout: 60000,
      },
    });
    if (!cred) return false;
    localStorage.setItem(KEY(user.id), JSON.stringify({ kind: 'web', id: b64url(cred.rawId) }));
    return true;
  } catch { return false; }
}

/*
 * Ask for the finger. Resolves 'ok', 'no' (read but not accepted, or turned
 * down), 'tap' — a browser that will only ask in answer to a click — or 'pin',
 * someone who chose "Use PIN" in the Mac app's own window.
 */
export async function touchIdCheck(userId) {
  const s = saved(userId);
  if (!s) return 'no';
  try {
    if (s.kind === 'app') {
      try {
        return (await native('touch_id', { reason: 'sign you in' })) === true ? 'ok' : 'no';
      } catch (e) {
        /* "Use PIN" in the Mac's own window: off to the keypad. */
        return String(e).includes('cancelled') ? 'pin' : 'no';
      }
    }
    const cred = await navigator.credentials.get({
      publicKey: {
        challenge: challenge(),
        allowCredentials: [{ type: 'public-key', id: fromB64url(s.id), transports: ['internal'] }],
        userVerification: 'required',
        timeout: 60000,
      },
    });
    return cred ? 'ok' : 'no';
  } catch (e) {
    /* Turned down, or a browser that will only ask in answer to a click
       (Safari, or any page not in front): either way, a click tries again. */
    return e?.name === 'NotAllowedError' ? 'tap' : 'no';
  }
}
