import { supabase } from './supabase';
import { fetchThreads, fetchAllMessages, fetchMessagesSince, fetchRsvpMarks, threadsFrom } from './conversations';
import { fetchLibrary, fetchContacts } from './broadcast';
import { buildHistory } from './smsHistory';
import { dinnerPeople, splitName } from './dinnerSheet';

export { splitName };
import { fetchChurchMembers } from './members';

/*
 * Dinner check-in on the church iPad (pages/checkin), and the money people
 * pay ahead for it (supabase/dinner-checkin.sql).
 *
 * Who is coming is read exactly as the printed sheets read it (lib/dinnerSheet):
 * the latest dinner text, everyone who answered it with a number — by text or
 * on the web form — and whether they asked for plates to go. Walk-ins, who did
 * not answer, are added at the table. A check-in is kept per night and per
 * person (their number's last ten digits), so two iPads in the line cannot
 * check the same person in twice.
 */

export const METHODS = { prepaid: 'Prepaid', cash: 'Cash', card: 'Card', check: 'Check' };
export const AMOUNTS = [5, 10, 15, 20];

/* The price (user, 2026-10-22): $5 a plate, $20 at most for a family. The
   database works it out the same way (dinner_due in supabase/dinner-checkin.sql). */
export const PLATE_PRICE = 5;
export const FAMILY_MAX = 20;
export const dueFor = plates => Math.min(Math.max(0, plates || 0) * PLATE_PRICE, FAMILY_MAX);

export const last10 = p => String(p || '').replace(/\D/g, '').slice(-10);
const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();
const lower = s => clean(s).toLowerCase();
export const cents = n => Math.round(Number(n || 0) * 100) / 100;

export const HOLDS = ['cash', 'card', 'check'];   // ways to pay that take an amount

/*
 * What a check-in card's payments come to. Use Prepay pays first, as far as their prepaid goes;
 * what they hand over pays what it leaves, and the rest goes on their account as credit
 * (user, 2026-11-05: "when someone adds a check and they have a balance, make sure the check
 * pays for that plate then credits the rest") — or back to them as change, when `changeFor` is
 * that much. Change comes out of the cash first, then a check, then a card: `payments` is what
 * the church keeps, `handed` what they gave.
 */
export function splitPay({ due, balance = 0, amounts = {}, usePrepaid = false, changeFor = null }) {
  const handPaid = cents(HOLDS.reduce((n, m) => n + (amounts[m] || 0), 0));
  const prepaid = usePrepaid ? cents(Math.min(Math.max(0, balance), due)) : 0;
  const paid = cents(handPaid + prepaid);
  const over = cents(Math.max(0, paid - due));
  const change = changeFor === over ? over : 0;
  const kept = {};
  let back = change;
  for (const m of ['cash', 'check', 'card']) {
    const off = Math.min(amounts[m] || 0, back);
    kept[m] = cents((amounts[m] || 0) - off);
    back = cents(back - off);
  }
  const fromPrepaid = prepaid > 0 ? [{ method: 'prepaid', amount: prepaid }] : [];
  return {
    prepaid, paid, over, change,
    left: cents(Math.max(0, due - paid)),
    extra: cents(over - change),
    handed: [...fromPrepaid, ...HOLDS.filter(m => amounts[m] > 0).map(m => ({ method: m, amount: amounts[m] }))],
    payments: [...fromPrepaid, ...HOLDS.filter(m => kept[m] > 0).map(m => ({ method: m, amount: kept[m] }))],
  };
}
export const money = n => `$${Number(n || 0).toFixed(2)}`;
export const whole = n => `$${Number.isInteger(Number(n)) ? Number(n) : Number(n || 0).toFixed(2)}`;
export const platesWord = n => (n === 1 ? 'plate' : 'plates');

/* The iPad's own date — the night being checked in. */
export function tonight(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/*
 * Every dinner text that has gone out, newest first, as the Texting page has
 * it. `error` is set when any of it failed to load, so a caller keeps what it
 * already had rather than showing an empty list.
 *
 * `keep`: check-in, which asks every minute, keeps the log between asks
 * (keptDinners) instead of reading all of it each time.
 */
export async function fetchDinners({ keep = false } = {}) {
  if (keep) return keptDinners();
  const [threads, library, contacts] = await Promise.all([fetchThreads(), fetchLibrary(), fetchContacts()]);
  const error = !!(threads.error || threads.partial || threads.missing || library.missing || contacts.missing);
  return { dinners: dinnersFrom(threads.rows || [], library.rows || [], contacts.rows || []), error };
}

const dinnersFrom = (threads, library, contacts) => buildHistory(threads, library, contacts)
  .filter(h => h.type === 'Dinner' && h.sentAt)
  .sort((a, b) => b.sentAt.localeCompare(a.sentAt));

/*
 * Check-in's copy of the message log (user, 2026-10-28: "The kitchen pages seem to be laggy").
 * The whole log is some 27,000 texts, 19 MB, and check-in read all of it again every minute.
 * Now it is read whole once. After that each ask reads only the last few minutes of texts,
 * which replace that end of the copy, and what Responses has since changed about the replies
 * to the latest dinner; when none of that, the library or the contacts changed, the dinners
 * worked out last time come back as they were. A reply is still filed by everything before
 * it, as on the Texting page, because the copy is the whole log.
 */
const OVERLAP_MS = 15 * 60 * 1000;   // a broadcast's log can land a few minutes after its texts went
let kept = null;                     // { rows, librarySig, contactsSig, dinners }
let asking = null;                   // the ask on its way; another one meanwhile shares it
const written = r => Date.parse(r.created_at);

function keptDinners() {
  asking ||= askKept().finally(() => { asking = null; });
  return asking;
}

async function askKept() {
  if (!kept) {
    const [all, library, contacts] = await Promise.all([fetchAllMessages(), fetchLibrary(), fetchContacts()]);
    if (all.error || library.missing || contacts.missing) return { dinners: [], error: true };
    kept = {
      rows: all.rows,
      librarySig: JSON.stringify(library.rows), contactsSig: JSON.stringify(contacts.rows),
      dinners: dinnersFrom(threadsFrom(all.rows), library.rows, contacts.rows),
    };
    return { dinners: kept.dinners, error: false };
  }

  const rows = kept.rows;
  const newest = rows.length ? written(rows[rows.length - 1]) : 0;
  const since = new Date(Math.max(0, newest - OVERLAP_MS)).toISOString();
  const latest = kept.dinners[0]?.sentAt || null;
  const [recent, marks, library, contacts] = await Promise.all([
    fetchMessagesSince(since),
    latest ? fetchRsvpMarks(latest) : { rows: [], error: null },
    fetchLibrary(), fetchContacts(),
  ]);
  if (recent.error || marks.error || library.missing || contacts.missing) return { dinners: kept.dinners, error: true };

  /* The last few minutes, as they are now: added, changed or gone. */
  const sinceMs = Date.parse(since);
  let cut = rows.length;
  while (cut > 0 && written(rows[cut - 1]) >= sinceMs) cut--;
  const was = rows.slice(cut);
  let changed = was.length !== recent.rows.length
    || recent.rows.some((r, i) => JSON.stringify(r) !== JSON.stringify(was[i]));
  const fresh = new Set(recent.rows.map(r => r.id));
  let next = changed ? [...rows.slice(0, cut).filter(r => !fresh.has(r.id)), ...recent.rows] : rows;

  /* Headcounts set or cleared in Responses since the reply came in. */
  const mark = new Map(marks.rows.map(m => [m.id, m]));
  if (mark.size) {
    const latestMs = Date.parse(latest);
    for (let i = next.length - 1; i >= 0 && written(next[i]) >= latestMs; i--) {
      const m = mark.get(next[i].id);
      if (!m || (m.rsvp_count === next[i].rsvp_count && m.rsvp_excluded === next[i].rsvp_excluded)) continue;
      if (next === rows) next = [...rows];
      next[i] = { ...next[i], rsvp_count: m.rsvp_count, rsvp_excluded: m.rsvp_excluded };
      changed = true;
    }
  }

  const librarySig = JSON.stringify(library.rows);
  const contactsSig = JSON.stringify(contacts.rows);
  if (!changed && librarySig === kept.librarySig && contactsSig === kept.contactsSig) return { dinners: kept.dinners, error: false };
  kept = { rows: next, librarySig, contactsSig, dinners: dinnersFrom(threadsFrom(next), library.rows, contacts.rows) };
  return { dinners: kept.dinners, error: false };
}

/*
 * Who answered a dinner, each once: their plates, how many eat in and how many go (dinnerSheet's
 * dinnerPeople — "6 dine-in, 1 to-go" is 7, one of them to go), whether they asked for any to
 * go, and what they texted. `toGo` is null only when they asked but never gave a number.
 */
export function reservations(dinner) {
  if (!dinner) return [];
  return dinnerPeople(dinner).people.filter(p => p.key).map(p => ({ ...p, ...splitName(p.name) }));
}

/* ", to go" when every plate goes, ", 1 to go" when some do, nothing when none. */
export function toGoLine(p) {
  if (!p?.askedToGo) return '';
  return p.toGo == null || p.toGo === p.plates ? ', to go' : `, ${p.toGo} to go`;
}

/*
 * The Directory, for prepaid money: everyone by id, and the ids for each phone
 * number and each name. `ready` is false until supabase/dinner-checkin.sql has
 * added the column (or when the read failed — the caller keeps what it had).
 */
export async function fetchPrepaid() {
  const res = await fetchChurchMembers('id, name, phone, dinner_prepaid');
  if (res.missing) return { ready: false, byId: new Map(), byPhone: new Map(), byName: new Map(), list: [] };
  const byId = new Map();
  const byPhone = new Map();
  const byName = new Map();
  for (const m of res.rows) {
    byId.set(m.id, m);
    const k = last10(m.phone);
    if (k.length === 10) byPhone.set(k, [...(byPhone.get(k) || []), m.id]);
    const n = lower(m.name);
    if (n) byName.set(n, byName.has(n) ? null : m.id);   // two of the same name: neither
  }
  return { ready: true, partial: !!res.partial, byId, byPhone, byName, list: res.rows };
}

/*
 * Whose prepaid money a person's card shows. By their number first — and when a
 * couple shares one, the one whose name it is, else whichever has money ahead —
 * then, for a web reservation with no number, by an exact, unique name.
 */
export function memberFor(prepaid, person) {
  if (!prepaid?.ready || !person) return null;
  const sharing = (prepaid.byPhone.get(last10(person.key)) || []).map(id => prepaid.byId.get(id)).filter(Boolean);
  if (sharing.length) {
    return sharing.find(m => lower(m.name) === lower(person.name))
      || [...sharing].sort((a, b) => Number(b.dinner_prepaid || 0) - Number(a.dinner_prepaid || 0))[0];
  }
  const id = prepaid.byName.get(lower(person.name));
  return id ? prepaid.byId.get(id) || null : null;
}

/* The night's check-ins, by person. `ready` is false until the SQL has run; on
   any other failure `error` is set and the caller keeps what it had. */
export async function fetchCheckins(night = tonight()) {
  const { data, error } = await supabase.from('dinner_checkins').select('*').eq('night', night);
  if (error) return { ready: !/relation|does not exist|schema cache/i.test(error.message || ''), byPerson: new Map(), error };
  return { ready: true, byPerson: new Map((data || []).map(r => [r.person_key, r])) };
}

/* The day the dinner text names ("Dinner and Small Groups is Wednesday at 6"),
   so check-in's title follows the text that went out; Wednesday, the church's
   dinner night, when it names none (user, 2026-10-22: "Change Thursday supper
   to 'Wednesday Dinner'"). */
export function dinnerDay(dinner) {
  const m = `${dinner?.label || ''} ${dinner?.body || ''}`.match(/\b(sun|mon|tues|wednes|thurs|fri|satur)day\b/i);
  return m ? m[0][0].toUpperCase() + m[0].slice(1).toLowerCase() : 'Wednesday';
}

/* The kitchen marks a to-go order ready, or not after all (supabase/dinner-togo-done.sql). */
export async function markToGoDone(id, done) {
  const { data, error } = await supabase.rpc('dinner_to_go_done', { p_id: id, p_done: done });
  return { doneAt: data ?? null, error };
}

/* Check-ins as they happen on any iPad, through Supabase Realtime
   (supabase/dinner-realtime.sql puts the table in its publication; row-level
   security still applies). Calls onChange for every one; the caller reads
   again. Returns the way to stop. */
let watchers = 0;
export function watchCheckins(onChange) {
  const ch = supabase.channel(`dinner-checkins-${++watchers}`);
  ch.on?.('postgres_changes', { event: '*', schema: 'public', table: 'dinner_checkins' }, () => onChange());
  ch.subscribe?.();
  return () => { supabase.removeChannel(ch); };
}

/* `noCharge`: plates given free (supabase/dinner-checkin.sql). Sent only when there are some, so an
   iPad on this version still checks people in against a database that hasn't had it yet. */
export async function checkIn({ night = tonight(), dinner, person, plates, toGo, payments, member, noCharge = 0 }) {
  const { data, error } = await supabase.rpc('dinner_check_in', {
    p_night: night,
    p_dinner_sent_at: dinner?.sentAt || null,
    p_dinner_label: dinner?.label || '',
    p_person: person.key,
    p_name: person.name,
    p_reserved: person.walkIn ? null : person.plates ?? null,
    p_plates: plates,
    p_to_go: toGo,
    p_payments: payments.map(p => ({ amount: cents(p.amount), method: p.method })),
    p_member: member?.id || null,
    ...(noCharge > 0 ? { p_no_charge: noCharge } : {}),
  });
  if (error && (error.code === '23505' || /duplicate key/i.test(error.message || ''))) {
    return { data: null, error: { ...error, message: `${person.name} is already checked in.`, already: true } };
  }
  if (error && /only have \$|can only pay what is due/i.test(error.message || '')) return { data: null, error: { ...error, short: true } };
  return { data, error };
}

export async function undoCheckIn(id) {
  return supabase.rpc('dinner_undo_check_in', { p_id: id });
}

/*
 * Walk-ins: people checked in tonight who never answered the dinner text. They
 * exist only as their check-in, so they show on the list once checked in and
 * leave it if the check-in is undone. Keyed by their number when they were
 * picked from the Directory, otherwise by a key of their own.
 */
export function walkIns(checkins, reserved) {
  const onList = new Set(reserved.map(p => p.key));
  return [...checkins.values()]
    .filter(r => !onList.has(r.person_key))
    .map(r => ({ key: r.person_key, name: r.name || 'Walk-in', plates: null, toGo: 0, askedToGo: false, walkIn: true, ...splitName(r.name || 'Walk-in') }));
}

export const walkInKey = () => `walk-in:${globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36)}`;

/* What a check-in's tile says: "$10 cash + $10 card · $5 credit · 4 of 7 · 1 to go". */
export function paidLine(row) {
  const pays = (row.payments || []).map(p => `${whole(p.amount)} ${p.method === 'prepaid' ? 'from prepaid' : p.method}`);
  const bits = [pays.length ? pays.join(' + ') : 'No payment'];
  const paid = (row.payments || []).reduce((n, p) => n + Number(p.amount || 0), 0);
  if (Number(row.credit) > 0) bits.push(`${whole(Number(row.credit))} credit`);
  if (Number(row.due) > paid && !row.unpaid_resolved_at) bits.push(`${whole(cents(Number(row.due) - paid))} unpaid`);
  if (row.reserved != null && row.plates !== row.reserved) bits.push(`${row.plates} of ${row.reserved}`);
  if (row.to_go) bits.push(`${row.to_go} to go`);
  if (row.no_charge) bits.push(`${row.no_charge} no charge`);
  return bits.join(' · ');
}

/* ── The Directory's Financial tab ── */

export async function changePrepaid(memberId, amount, note) {
  return supabase.rpc('dinner_prepaid_change', { p_member: memberId, p_amount: cents(amount), p_note: note || '' });
}

/*
 * One person's money ahead and their dinners: every dinner they answered or
 * came to, newest first — what they reserved, and whether they were present,
 * with how many plates and how they paid. Present or absent is only known for
 * dinners checked in on the iPad; before that a reservation just says Reserved.
 * Only their own check-ins are read, and which dinners were checked in at all
 * comes from one row per dinner, so neither grows past what one read returns.
 */
export async function fetchMemberFinancial(member) {
  const phone = last10(member.phone);
  const name = lower(member.name);
  const theirs = `member_id.eq.${member.id}${phone.length === 10 ? `,person_key.eq.${phone}` : ''}`;
  const [log, checkins, tracked, loaded] = await Promise.all([
    supabase.from('dinner_prepaid_log').select('*').eq('member_id', member.id).order('created_at', { ascending: false }),
    supabase.from('dinner_checkins').select('*').or(theirs).order('night', { ascending: false }),
    supabase.rpc('dinner_tracked_sends'),
    fetchDinners().catch(() => ({ dinners: [] })),
  ]);
  const missing = [log.error, checkins.error].some(e => e && /relation|does not exist|schema cache/i.test(e.message || ''));
  /* A check-in under their number counts only when it isn't someone else's: a
     household can share one phone. */
  const myIns = (checkins.data || []).filter(r => r.member_id === member.id || (!r.member_id && phone.length === 10 && r.person_key === phone));
  const sentKey = t => (t ? Date.parse(t) : NaN);
  const trackedSends = new Set((tracked.data || []).map(t => sentKey(typeof t === 'string' ? t : t?.dinner_tracked_sends)).filter(n => !Number.isNaN(n)));

  const used = new Set();
  const activity = [];
  for (const d of loaded.dinners || []) {
    const me = reservations(d).find(p => (phone.length === 10 && last10(p.key) === phone) || lower(p.name) === name);
    const came = myIns.find(r => sentKey(r.dinner_sent_at) === sentKey(d.sentAt));
    if (!me && !came) continue;
    if (came) used.add(came.id);
    activity.push({
      key: d.key + d.sentAt, label: d.label, sentAt: d.sentAt, night: came?.night || null,
      reserved: me ? me.plates : came && came.reserved != null ? came.reserved : undefined,
      toGo: me?.askedToGo ? (me.toGo ?? me.plates ?? true) : 0, askedToGo: !!me?.askedToGo,
      came: came || null, tracked: trackedSends.has(sentKey(d.sentAt)),
    });
  }
  /* Check-ins for a dinner no longer in the texts: still theirs. */
  for (const r of myIns) {
    if (used.has(r.id)) continue;
    activity.push({ key: r.id, label: r.dinner_label || 'Dinner', sentAt: r.dinner_sent_at, night: r.night, reserved: r.reserved ?? undefined, toGo: 0, askedToGo: false, came: r, tracked: true });
  }
  /* Newest first, by the night they came — or, for a dinner they only
     reserved, when its text went out. Compared as times, not as strings. */
  const when = a => (a.night ? Date.parse(`${a.night}T12:00:00`) : sentKey(a.sentAt)) || 0;
  activity.sort((a, b) => when(b) - when(a));
  return { ready: !missing, log: log.data || [], activity };
}
