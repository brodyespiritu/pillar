import { supabase } from './supabase';
import { sendProspectSms } from './sms';

/* Two-way SMS conversations, threaded by the other party's phone number.
 * Rows live in sms_messages (direction 'out' = we sent, 'in' = they replied).
 * Requires supabase/sms-inbound-schema.sql + the telnyx-inbound webhook. */

export const normPhone = p => String(p || '').replace(/\D/g, '').slice(-10);

export function formatPhone(p) {
  const d = String(p || '').replace(/\D/g, '');
  const n = d.length > 10 ? d.slice(-10) : d;
  if (n.length === 10) return `(${n.slice(0, 3)}) ${n.slice(3, 6)}-${n.slice(6)}`;
  return p || '';
}

/** All threads (grouped by number), newest activity first. */
/*
 * PostgREST caps a response at 1000 rows. This query is ordered OLDEST first,
 * so once the log passed a thousand messages the cap returned the oldest
 * thousand and silently dropped everything newer — every reply vanished and
 * Refresh kept re-fetching the same stale page. Page through instead.
 */
const PAGE = 1000;
const AT_ONCE = 10;  // pages in flight together

/*
 * Every page is asked for at once rather than one after another. Read in turn,
 * the log (some 25,000 messages by October 2026) was 25 round trips back to
 * back before the texting page could show its Recents. The count comes first
 * so the pages are known; one page more than it says catches anything that
 * lands meanwhile, and rows are kept once by id, since a message arriving
 * between pages can shift one along into the next.
 */
export async function fetchAllMessages() {
  const head = await supabase.from('sms_messages').select('id', { count: 'exact', head: true });
  if (head.error) return { rows: [], error: head.error };
  const pages = Math.floor((head.count || 0) / PAGE) + 1;
  const page = i => supabase
    .from('sms_messages')
    .select('*')
    .order('created_at', { ascending: true })
    .order('id')                       // stable tiebreak so paging can't skip rows
    .range(i * PAGE, i * PAGE + PAGE - 1);

  const results = [];
  for (let i = 0; i < pages; i += AT_ONCE) {
    const batch = Array.from({ length: Math.min(AT_ONCE, pages - i) }, (_, k) => page(i + k));
    results.push(...await Promise.all(batch));
  }

  const seen = new Set();
  const rows = [];
  let error = null;
  for (const r of results) {
    if (r.error) { error = error || r.error; continue; }
    for (const m of r.data || []) if (!seen.has(m.id)) { seen.add(m.id); rows.push(m); }
  }
  return { rows, error };
}

/*
 * The newest end of the log: every message written from `since` (an ISO time) on, oldest first,
 * for a screen that already holds the rest (lib/dinnerCheckin).
 */
export async function fetchMessagesSince(since) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from('sms_messages').select('*')
      .gte('created_at', since)
      .order('created_at', { ascending: true }).order('id')
      .range(from, from + PAGE - 1);
    if (error) return { rows, error };
    rows.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return { rows, error: null };
}

/* What Responses can change about a reply once it is in — the headcount set
   by hand, or left out — for every reply from `since` on. */
export async function fetchRsvpMarks(since) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from('sms_messages').select('id, rsvp_count, rsvp_excluded')
      .eq('direction', 'in').gte('created_at', since)
      .order('created_at', { ascending: true }).order('id')
      .range(from, from + PAGE - 1);
    if (error) return { rows, error };
    rows.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return { rows, error: null };
}

/* Conversations from messages read oldest first, the most recently active first. */
export function threadsFrom(messages) {
  const map = new Map();
  for (const m of messages || []) {
    const key = normPhone(m.to_number);
    if (!key) continue;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(m);
  }
  return [...map.entries()].map(([key, msgs]) => threadOf(key, msgs)).sort(byLatest);
}

/* One conversation from its messages, oldest first: who, when it last moved,
   and what is still unread. */
function threadOf(key, messages) {
  const t = { key, number: '', name: '', messages, hasInbound: false, unreadIds: [] };
  for (const m of messages) {
    if (m.to_name && !t.name) t.name = m.to_name;
    if (m.to_number) t.number = m.to_number;
    const dir = m.direction || 'out';
    if (dir === 'in') { t.hasInbound = true; if (!m.read_at) t.unreadIds.push(m.id); }
    t.lastAt = m.created_at;
    t.lastBody = m.body;
    t.lastDir = dir;
  }
  return t;
}
const byLatest = (a, b) => new Date(b.lastAt) - new Date(a.lastAt);

export async function fetchThreads() {
  const { rows: all, error } = await fetchAllMessages();
  if (error && !all.length) {          // keep what we have rather than showing nothing
    return { rows: [], missing: /relation|column|does not exist/i.test(error.message || ''), error: true };
  }
  const rows = threadsFrom(all);
  /* `partial`: a page of messages failed — what is here is real, but not all of it. */
  return { rows, missing: false, partial: !!error };
}

/*
 * One message, new or changed, folded into the conversations already loaded
 * (user, 2026-10-21: "make sure it updates in real time"). There are tens of
 * thousands of messages, so a live change is placed where it belongs rather
 * than everything being fetched again.
 */
export function mergeMessage(rows, m) {
  const key = normPhone(m?.to_number);
  if (!key) return rows;
  const old = rows.find(t => t.key === key);
  const msgs = (old ? old.messages.filter(x => x.id !== m.id) : []).concat(m)
    .sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')) || String(a.id).localeCompare(String(b.id)));
  return [threadOf(key, msgs), ...rows.filter(t => t.key !== key)].sort(byLatest);
}

/*
 * Send a single text; logs to sms_messages via the Telnyx edge function.
 *
 * `status` is deliberately NOT defaulted. It is what groupCampaigns reads to
 * tell a question we asked from an answer we gave: an outbound row with any
 * other status starts a NEW campaign keyed on its own text, so a staff reply
 * logged as a broadcast turns into a phantom campaign card carrying one
 * message. Callers that mean "this is a reply" say so; anything that forgets
 * keeps the server's 'MassText' rather than being silently relabelled.
 */
export async function sendText({ number, name, body, status, campaign, source }) {
  return sendProspectSms([{ to_number: number, to_name: name || '', body }], status, campaign, undefined, source);
}

/*
 * The Guest List's own texting (user, 2026-10-21: "only texts sent and
 * received by the Guest page, not sms page"): what it sent — marked source
 * 'guests' — and the replies that came back while one of those was the last
 * text to that person. A broadcast from the Texting page in between takes the
 * replies after it back to the Texting page.
 */
export function guestThreads(rows) {
  const out = [];
  for (const t of rows || []) {
    let ours = false;
    const msgs = t.messages.filter(m => {
      if ((m.direction || 'out') !== 'in') ours = m.source === 'guests';
      return ours;
    });
    if (msgs.length) out.push(threadOf(t.key, msgs));
  }
  return out.sort(byLatest);
}

/*
 * The divider above a message when there is a gap before it. Lives here rather
 * than in a page because two thread views now render the same bubbles — the
 * Guests conversations modal and the Responses person pane.
 */
export function sepLabel(iso) {
  const d = new Date(iso);
  const today = new Date();
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === today.toDateString()) return `Today ${time}`;
  return `${d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })} · ${time}`;
}

/** Mark inbound replies as read. */
export async function markRead(ids) {
  if (!ids?.length) return;
  await supabase.from('sms_messages').update({ read_at: new Date().toISOString() }).in('id', ids);
}

/* A person's decision about one reply's headcount. `count` null with
   excluded false hands it back to the automatic reading. */
export async function setRsvp(id, { count = null, excluded = false } = {}) {
  return supabase.from('sms_messages')
    .update({ rsvp_count: count, rsvp_excluded: excluded })
    .eq('id', id);
}
