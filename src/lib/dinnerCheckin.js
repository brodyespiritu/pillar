import { supabase } from './supabase';
import { fetchThreads } from './conversations';
import { fetchLibrary, fetchContacts } from './broadcast';
import { buildHistory } from './smsHistory';
import { dinnerPeople } from './dinnerSheet';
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
export const money = n => `$${Number(n || 0).toFixed(2)}`;
export const whole = n => `$${Number.isInteger(Number(n)) ? Number(n) : Number(n || 0).toFixed(2)}`;
export const platesWord = n => (n === 1 ? 'plate' : 'plates');

/* The iPad's own date — the night being checked in. */
export function tonight(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/*
 * "Aaron + Michele, Hyndman" → first "Aaron + Michele", last "Hyndman", under H.
 * Accented names keep their letters and file under the plain one ("Álvarez"
 * under A); a Jr, Sr, II, III or IV stays with the last name but does not
 * decide where it files. A name that is only a phone number goes under #.
 */
const SUFFIX = /^(jr|sr|ii|iii|iv)\.?$/i;
export function splitName(name) {
  const words = clean(name).replace(/,+$/, '').split(' ').filter(Boolean);
  if (!words.length || !/\p{L}/u.test(words.join(''))) return { first: '', last: clean(name), letter: '#' };
  if (words.length === 1) return { first: '', last: words[0], letter: letterOf(words[0]) };
  const at = words.length > 2 && SUFFIX.test(words[words.length - 1]) ? words.length - 2 : words.length - 1;
  const surname = words[at].replace(/[^\p{L}'’-]/gu, '') || words[at];
  return {
    first: words.slice(0, at).join(' ').replace(/,+$/, ''),
    last: [surname, ...words.slice(at + 1)].join(' '),
    letter: letterOf(surname),
  };
}
function letterOf(word) {
  const L = word.normalize('NFD').replace(/\p{M}/gu, '').match(/\p{L}/u)?.[0]?.toUpperCase();
  return L && L >= 'A' && L <= 'Z' ? L : '#';
}

/*
 * Every dinner text that has gone out, newest first, as the Texting page has
 * it. `error` is set when any of it failed to load, so a caller keeps what it
 * already had rather than showing an empty list.
 */
export async function fetchDinners() {
  const [threads, library, contacts] = await Promise.all([fetchThreads(), fetchLibrary(), fetchContacts()]);
  const error = !!(threads.error || threads.partial || threads.missing || library.missing || contacts.missing);
  const dinners = buildHistory(threads.rows || [], library.rows || [], contacts.rows || [])
    .filter(h => h.type === 'Dinner' && h.sentAt)
    .sort((a, b) => b.sentAt.localeCompare(a.sentAt));
  return { dinners, error };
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

export async function checkIn({ night = tonight(), dinner, person, plates, toGo, payments, member }) {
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
  if (Number(row.due) > paid) bits.push(`${whole(cents(Number(row.due) - paid))} unpaid`);
  if (row.reserved != null && row.plates !== row.reserved) bits.push(`${row.plates} of ${row.reserved}`);
  if (row.to_go) bits.push(`${row.to_go} to go`);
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
