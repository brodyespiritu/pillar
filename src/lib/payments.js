/*
 * Taking a payment (user, 2026-10-29: "create a separate page for payment
 * processing. Almost like a cash app interface users can tap to pay from
 * iphone app. This will be used later and we will connect it to Stripe").
 *
 * The page (pages/pay) asks charge() for a payment and shows what comes back.
 * Nothing takes money yet: until Stripe is connected every charge answers
 * 'unavailable', and nothing is charged.
 *
 * When it is: tap to pay on iPhone needs the phone's NFC reader, which a web
 * page cannot reach. Stripe Terminal's Tap to Pay will run in the phone app
 * (mobile/App.js), and charge() will hand it the amount and wait for its
 * answer — 'paid', 'failed' or 'canceled' — which the page already shows.
 */

/* The most one charge can be: $10,000. */
export const MAX_CENTS = 1_000_000;

/* What a payment is for. */
export const PURPOSES = [
  { key: 'dinner', label: 'Dinner' },
  { key: 'giving', label: 'Giving' },
  { key: 'other', label: 'Other' },
];

/* Whether payments can be taken here yet. */
export const connected = () => false;

/*
 * Ask for a payment of `cents`. Resolves to { status } — 'paid' (with an id),
 * 'failed' (with a message), 'canceled', or 'unavailable' while nothing is
 * connected.
 */
export async function charge({ cents, purpose, name } = {}) {
  if (!Number.isInteger(cents) || cents <= 0 || cents > MAX_CENTS) return { status: 'failed', message: 'Check the amount.' };
  void purpose; void name;
  return { status: 'unavailable' };
}

/* ── The keypad ── */

/*
 * The amount as typed — "", "25", "25.", "25.5" — after one more key: a digit,
 * '.' or 'back'. A key that would make no sense is ignored: a second point, a
 * third figure of cents, a leading zero, or anything over the most one charge
 * can be.
 */
export function pressKey(entry, key) {
  const s = String(entry ?? '');
  if (key === 'back') return s.slice(0, -1);
  if (key === '.') return s.includes('.') ? s : `${s || '0'}.`;
  if (!/^\d$/.test(key)) return s;
  if (s.includes('.') && s.split('.')[1].length >= 2) return s;
  const next = s === '0' ? key : s + key;
  if (next === '00') return s;
  return centsOf(next) > MAX_CENTS ? s : next;
}

/* The amount typed, in whole cents. */
export function centsOf(entry) {
  const n = Number.parseFloat(String(entry || '0'));
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

/* "$1,250.5" — the amount as typed, with the thousands marked. */
export function shownAmount(entry) {
  const [whole, part] = String(entry || '0').split('.');
  const marked = Number(whole || 0).toLocaleString('en-US');
  return `$${marked}${part === undefined ? '' : `.${part}`}`;
}

/* "$25.00": an amount in cents, in full. */
export const dollars = cents => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
