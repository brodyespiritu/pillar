/*
 * The Information Update form (bethesda.rsvp/update; user, 2026-12-08: "church members ... type in
 * their phone number, our texting service sends them a code ... THEN, information about their account
 * in Pillar show up ... The user has the ability to hit "Edit" next to a line ... then hit Submit. That
 * information then goes to homepage of pillar for us to see and approve the changes").
 *
 * Which lines of their church record a member may change, how each is checked, and how a change reads.
 * One copy for all three places that need it, so they agree: the page (src/pages/rsvp/InfoUpdatePage.jsx),
 * the member-info-update function, and the card on Pillar's home page. supabase/member-info-update.sql
 * checks the same rules again when it saves.
 *
 * Plain TypeScript with nothing but type annotations, so the page (Vite), the function (Deno) and the
 * tests (Node) can all load it.
 */
import { normEmail, normPhone } from './memberContact.ts';

export const GENDERS = ['Male', 'Female'];
export const MARITAL = ['Single', 'Married', 'Widowed', 'Divorced', 'Separated'];

export type FieldKey = 'name' | 'phone' | 'email' | 'address' | 'birthday' | 'gender' | 'marital_status';
export type Field = { key: FieldKey; label: string; type: 'text' | 'phone' | 'email' | 'date' | 'choice'; max?: number; options?: string[] };

/* In the order the page shows them. */
export const FIELDS: Field[] = [
  { key: 'name', label: 'Name', type: 'text', max: 100 },
  { key: 'phone', label: 'Mobile', type: 'phone' },
  { key: 'email', label: 'Email', type: 'email', max: 200 },
  { key: 'address', label: 'Home address', type: 'text', max: 300 },
  { key: 'birthday', label: 'Birthday', type: 'date' },
  { key: 'gender', label: 'Gender', type: 'choice', options: GENDERS },
  { key: 'marital_status', label: 'Marital status', type: 'choice', options: MARITAL },
];
export const FIELD_KEYS = FIELDS.map((f) => f.key);
export const fieldOf = (key: string) => FIELDS.find((f) => f.key === key) || null;
export const labelOf = (key: string) => fieldOf(key)?.label || key;

/* A new photo: a square JPEG made in the browser, kept the way Pillar keeps every member photo (a data URL). */
export const PHOTO_MAX = 600000;
export const PHOTO_RE = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/;
export const photoOk = (v: unknown) => typeof v === 'string' && v.length <= PHOTO_MAX && PHOTO_RE.test(v);
export const NOTE_MAX = 1000;

/* A photo older than this (or of unknown age) is worth asking about again. */
export const PHOTO_OLD_DAYS = 730;

const squash = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim();
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "(706) 312-0101" from anything normPhone accepts. */
export const formatPhone = (digits: string) => `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;

/** A birthday as typed (MM/DD/YYYY) or stored (YYYY-MM-DD) → YYYY-MM-DD, or null if it isn't a real past date. */
export function birthdayIso(raw: unknown, today: Date = new Date()): string | null {
  const s = squash(raw);
  let y: number, m: number, d: number;
  let hit = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (hit) { y = +hit[1]; m = +hit[2]; d = +hit[3]; }
  else {
    hit = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
    if (!hit) return null;
    m = +hit[1]; d = +hit[2]; y = +hit[3];
  }
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const now = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  return iso >= '1900-01-01' && iso <= now ? iso : null;
}

/**
 * One line as the member typed it → { value } to save (null clears it) or { error } in plain words.
 * Only the name can't be left blank.
 */
export function cleanValue(key: string, raw: unknown): { value?: string | null; error?: string } {
  const v = squash(raw);
  switch (key) {
    case 'name':
      if (!v) return { error: 'Type your name.' };
      return v.length > 100 ? { error: 'That name is too long.' } : { value: v };
    case 'phone': {
      if (!v) return { value: null };
      const d = normPhone(v);
      return d ? { value: formatPhone(d) } : { error: 'Type a 10-digit mobile number.' };
    }
    case 'email': {
      if (!v) return { value: null };
      const e = normEmail(v);
      return e ? { value: e } : { error: 'Type a full email address, like name@example.com.' };
    }
    case 'address':
      if (!v) return { value: null };
      return v.length > 300 ? { error: 'That address is too long.' } : { value: v };
    case 'birthday': {
      if (!v) return { value: null };
      const iso = birthdayIso(v);
      return iso ? { value: iso } : { error: 'Type your birthday as MM/DD/YYYY.' };
    }
    case 'gender':
    case 'marital_status': {
      if (!v) return { value: null };
      const opts = key === 'gender' ? GENDERS : MARITAL;
      return opts.includes(v) ? { value: v } : { error: 'Pick one.' };
    }
    default:
      return { error: 'That line cannot be changed here.' };
  }
}

/** Every line they changed → { values, errors }. Lines that aren't the form's own are an error, not ignored. */
export function cleanValues(raw: unknown): { values: Record<string, string | null>; errors: Record<string, string> } {
  const values: Record<string, string | null> = {};
  const errors: Record<string, string> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { values, errors };
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!FIELD_KEYS.includes(k as FieldKey)) { errors[k] = 'That line cannot be changed here.'; continue; }
    const c = cleanValue(k, v);
    if (c.error) errors[k] = c.error; else values[k] = c.value ?? null;
  }
  return { values, errors };
}

/** The same thing written two ways: "706-312-0101" and "(706) 312-0101", "Ann@X.com" and "ann@x.com". */
export function sameValue(key: string, a: unknown, b: unknown): boolean {
  const norm = (v: unknown) => {
    const s = squash(v);
    if (!s) return '';
    if (key === 'phone') return normPhone(s) || s.replace(/\D/g, '');
    if (key === 'email') return s.toLowerCase();
    if (key === 'birthday') return birthdayIso(s) || s;
    return s;
  };
  return norm(a) === norm(b);
}

/** The lines whose new value differs from the record: [{ field, before, after }]. */
export function diff(current: Record<string, unknown>, values: Record<string, unknown>) {
  return FIELD_KEYS.filter((k) => k in (values || {}) && !sameValue(k, current?.[k], values[k]))
    .map((k) => ({ field: k, before: squash(current?.[k]) || null, after: values[k] == null || values[k] === '' ? null : String(values[k]) }));
}

/** How a value reads: "(706) 312-0101", "March 15, 1958". Empty is ''. */
export function showValue(key: string, v: unknown): string {
  const s = squash(v);
  if (!s) return '';
  if (key === 'phone') {
    // any 10 digits read as a number, even ones that can't receive a code (a 555 exchange, an office line)
    const d = normPhone(s) || s.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
    return /^\d{10}$/.test(d) && /^[0-9+(). -]*$/.test(s) ? formatPhone(d) : s;
  }
  if (key === 'birthday') {
    const iso = birthdayIso(s);
    if (!iso) return s;
    const [y, m, d] = iso.split('-').map(Number);
    return `${MONTHS[m - 1]} ${d}, ${y}`;
  }
  return s;
}

/** "Mobile, Email and a new photo" — the changes in a line. */
export function summary(changes: { field: string }[] = [], photo = false, note = false): string {
  const parts = (changes || []).map((c) => labelOf(c.field));
  if (photo) parts.push(parts.length ? 'a new photo' : 'A new photo');
  if (!parts.length) return note ? 'A note' : 'No changes';
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
}

/** Whether to ask for a newer photo: none on file, no date for it, or older than PHOTO_OLD_DAYS. */
export function photoWanted(photoUrl: unknown, photoUpdatedAt: unknown, now: number = Date.now()): 'none' | 'unknown' | 'old' | null {
  if (!photoUrl) return 'none';
  const at = photoUpdatedAt ? Date.parse(String(photoUpdatedAt)) : NaN;
  if (!Number.isFinite(at)) return 'unknown';
  return now - at > PHOTO_OLD_DAYS * 86400000 ? 'old' : null;
}
