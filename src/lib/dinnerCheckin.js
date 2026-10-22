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
 * on the web form — and whether they asked for plates to go. A check-in is
 * kept per night and per person (their number's last ten digits), so two iPads
 * in the line cannot check the same person in twice.
 */

export const METHODS = { prepaid: 'Prepaid', cash: 'Cash', card: 'Card', check: 'Check' };
export const AMOUNTS = [5, 10, 15, 20];

export const last10 = p => String(p || '').replace(/\D/g, '').slice(-10);
const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();
export const money = n => `$${Number(n || 0).toFixed(2)}`;
export const whole = n => `$${Number.isInteger(Number(n)) ? Number(n) : Number(n || 0).toFixed(2)}`;
export const platesWord = n => (n === 1 ? 'plate' : 'plates');

/* The iPad's own date — the night being checked in. */
export function tonight(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/* "Aaron + Michele, Hyndman" → first "Aaron + Michele", last "Hyndman". A name
   that is only a phone number goes under #. */
export function splitName(name) {
  const words = clean(name).replace(/,+$/, '').split(' ').filter(Boolean);
  if (!words.length || !/[a-z]/i.test(words.join(''))) return { first: '', last: clean(name), letter: '#' };
  const last = words.length > 1 ? words[words.length - 1].replace(/[^A-Za-z'’-]/g, '') || words[words.length - 1] : words[0];
  const first = words.length > 1 ? words.slice(0, -1).join(' ').replace(/,+$/, '') : '';
  const letter = (last.match(/[a-z]/i)?.[0] || '#').toUpperCase();
  return { first, last, letter };
}

/* Every dinner text that has gone out, newest first, as the Texting page has it. */
export async function fetchDinners() {
  const [threads, library, contacts] = await Promise.all([fetchThreads(), fetchLibrary(), fetchContacts()]);
  return buildHistory(threads.rows || [], library.rows || [], contacts.rows || [])
    .filter(h => h.type === 'Dinner' && h.sentAt)
    .sort((a, b) => b.sentAt.localeCompare(a.sentAt));
}

/* Who answered a dinner, with their plates and whether they asked for them to go. */
export function reservations(dinner) {
  if (!dinner) return [];
  const { eatIn, toGo } = dinnerPeople(dinner);
  return [
    ...eatIn.map(p => ({ ...p, toGo: false })),
    ...toGo.map(p => ({ ...p, toGo: true })),
  ].filter(p => p.key).map(p => ({ ...p, ...splitName(p.name) }));
}

/*
 * The Directory's people who have money paid ahead, found by phone number (or,
 * for a web reservation with no number, by name). `ready` is false until
 * supabase/dinner-checkin.sql has added the column.
 */
export async function fetchPrepaid() {
  const res = await fetchChurchMembers('id, name, phone, dinner_prepaid');
  if (res.missing) return { ready: false, byPhone: new Map(), byName: new Map() };
  const byPhone = new Map();
  const byName = new Map();
  for (const m of res.rows) {
    const k = last10(m.phone);
    /* A shared number (a couple) points at whichever of them has money ahead. */
    if (k.length === 10 && (!byPhone.has(k) || Number(m.dinner_prepaid) > Number(byPhone.get(k).dinner_prepaid))) byPhone.set(k, m);
    const n = clean(m.name).toLowerCase();
    if (n) byName.set(n, byName.has(n) ? null : m);   // two of the same name: neither
  }
  return { ready: true, byPhone, byName };
}

export function memberFor(prepaid, person) {
  if (!prepaid?.ready || !person) return null;
  return prepaid.byPhone.get(last10(person.key)) || prepaid.byName.get(clean(person.name).toLowerCase()) || null;
}

/* The night's check-ins, by person. `ready` is false until the SQL has run. */
export async function fetchCheckins(night = tonight()) {
  const { data, error } = await supabase.from('dinner_checkins').select('*').eq('night', night);
  if (error) return { ready: !/relation|does not exist|schema cache/i.test(error.message || ''), byPerson: new Map(), error };
  return { ready: true, byPerson: new Map((data || []).map(r => [r.person_key, r])) };
}

export async function checkIn({ night = tonight(), dinner, person, plates, toGo, payments, member }) {
  const { data, error } = await supabase.rpc('dinner_check_in', {
    p_night: night,
    p_dinner_sent_at: dinner?.sentAt || null,
    p_dinner_label: dinner?.label || '',
    p_person: person.key,
    p_name: person.name,
    p_reserved: person.plates ?? null,
    p_plates: plates,
    p_to_go: toGo,
    p_payments: payments.map(p => ({ amount: Number(p.amount), method: p.method })),
    p_member: member?.id || null,
  });
  if (error && (error.code === '23505' || /duplicate key/i.test(error.message || ''))) {
    return { data: null, error: { ...error, message: `${person.name} is already checked in.`, already: true } };
  }
  return { data, error };
}

export async function undoCheckIn(id) {
  return supabase.rpc('dinner_undo_check_in', { p_id: id });
}

/* What a check-in's tile says: "$10 cash + $10 card · 4 of 7 · 1 to go". */
export function paidLine(row) {
  const pays = (row.payments || []).map(p => `${whole(p.amount)} ${p.method === 'prepaid' ? 'from prepaid' : p.method}`);
  const bits = [pays.length ? pays.join(' + ') : 'No payment'];
  if (row.reserved != null && row.plates !== row.reserved) bits.push(`${row.plates} of ${row.reserved}`);
  if (row.to_go) bits.push(`${row.to_go} to go`);
  return bits.join(' · ');
}

/* ── The Directory's Financial tab ── */

export async function changePrepaid(memberId, amount, note) {
  return supabase.rpc('dinner_prepaid_change', { p_member: memberId, p_amount: amount, p_note: note || '' });
}

/*
 * One person's money ahead and their dinners: every dinner they answered or
 * came to, newest first — what they reserved, and whether they came, with how
 * many plates and how they paid. "Came" is only known for nights the iPad was
 * used; before that a reservation just says Reserved.
 */
export async function fetchMemberFinancial(member) {
  const phone = last10(member.phone);
  const name = clean(member.name).toLowerCase();
  const mine = r => r.member_id === member.id || (phone.length === 10 && r.person_key === phone);
  const [log, checkins, dinners] = await Promise.all([
    supabase.from('dinner_prepaid_log').select('*').eq('member_id', member.id).order('created_at', { ascending: false }),
    supabase.from('dinner_checkins').select('*').order('night', { ascending: false }),
    fetchDinners().catch(() => []),
  ]);
  const missing = [log.error, checkins.error].some(e => e && /relation|does not exist|schema cache/i.test(e.message || ''));
  const allIns = checkins.data || [];
  const myIns = allIns.filter(mine);
  const sentKey = t => (t ? Date.parse(t) : NaN);
  const tracked = new Set(allIns.map(r => sentKey(r.dinner_sent_at)).filter(n => !Number.isNaN(n)));

  const used = new Set();
  const activity = [];
  for (const d of dinners) {
    const me = reservations(d).find(p => (phone.length === 10 && last10(p.key) === phone) || clean(p.name).toLowerCase() === name);
    const came = myIns.find(r => sentKey(r.dinner_sent_at) === sentKey(d.sentAt));
    if (!me && !came) continue;
    if (came) used.add(came.id);
    activity.push({
      key: d.key + d.sentAt, label: d.label, sentAt: d.sentAt, night: came?.night || null,
      reserved: me ? me.plates : undefined, toGo: !!me?.toGo, came: came || null, tracked: tracked.has(sentKey(d.sentAt)),
    });
  }
  /* Check-ins for a dinner no longer in the texts (or a walk-in): still theirs. */
  for (const r of myIns) {
    if (used.has(r.id)) continue;
    activity.push({ key: r.id, label: r.dinner_label || 'Dinner', sentAt: r.dinner_sent_at, night: r.night, reserved: r.reserved ?? undefined, toGo: false, came: r, tracked: true });
  }
  activity.sort((a, b) => String(b.night || b.sentAt || '').localeCompare(String(a.night || a.sentAt || '')));
  return { ready: !missing, log: log.data || [], activity };
}
