import { useEffect, useMemo, useState } from 'react';
import { supabase } from './supabase';
import { confirmDialog } from './dialog';
import { smsCost, toGsm } from '../../supabase/functions/_shared/smsEncoding.ts';
import { PRICE_PER_SEGMENT, BUDGET_SEGMENTS, money } from './smsMeter';
import { guestWeekStart, guestWeekEnd } from './guests';

/*
 * The week's texting budget (user, 2026-10-28: "build the weekly budget, $25 a
 * week"). Telnyx bills every segment of every text, sent or received, so the
 * week costs whatever its texts did: the congregation's, the reminders, the
 * replies, and the care texts the app is not allowed to read, which the
 * database counts for it (supabase/sms-weekly-budget.sql) without showing a
 * word of them. Texts on the schedule for later in the week count already.
 *
 * Pillar's week, Sunday 7:00 AM to Sunday 7:00 AM (lib/guests).
 *
 * Nothing is ever stopped: a send that would take the week past the budget, or
 * an all-church text past two segments, asks a second time.
 */
export const WEEKLY_BUDGET = 25;

/* A reply: Telnyx's $0.004 a segment plus the carrier's fee, none at Verizon to
   $0.0035 at AT&T, blended: https://telnyx.com/pricing/messaging */
export const PRICE_PER_REPLY_SEGMENT = 0.006;

const inbound = m => (m.direction || 'out') === 'in';
/* Refused before it went out, so never billed. */
const billed = m => inbound(m) || !['Failed', 'Blocked'].includes(m.status);
/* Measured the way it went: Telnyx is sent toGsm(body), the log keeps it as typed. */
const segmentsOf = (body, isIn) => smsCost(isIn ? String(body ?? '') : toGsm(body)).segments;

/* A whole-dollar budget reads "$25", not "$25.00". */
export const budgetLabel = (n = WEEKLY_BUDGET) => (Number.isInteger(n) ? `$${n}` : money(n));

/*
 * What the week holding `at` costs: { start, end, spent, queued, total }.
 * `threads` are the conversations the page has loaded; `care` is what the
 * database said this week's care texts came to, or null when it could not say
 * (then the care texts the page can see are counted instead).
 */
export function weekCost({ threads = [], scheduled = [], care = null }, at = new Date()) {
  const start = guestWeekStart(at);
  const end = guestWeekEnd(start);
  const from = start.getTime(), to = end.getTime();
  const careKnown = !!care && care.since === from;
  /* A congregation text is 500 rows of one body: price each body once. */
  const priced = new Map();
  const price = (body, isIn) => {
    const k = `${isIn ? 'i' : 'o'}${body}`;
    if (!priced.has(k)) priced.set(k, segmentsOf(body, isIn) * (isIn ? PRICE_PER_REPLY_SEGMENT : PRICE_PER_SEGMENT));
    return priced.get(k);
  };

  let spent = careKnown ? care.out * PRICE_PER_SEGMENT + care.in * PRICE_PER_REPLY_SEGMENT : 0;
  for (const t of threads) {
    for (const m of t.messages || []) {
      if (careKnown && m.channel === 'care') continue;
      const when = Date.parse(m.created_at);
      if (!(when >= from && when < to) || !billed(m)) continue;
      spent += price(m.body, inbound(m));
    }
  }
  let queued = 0;
  for (const s of scheduled) {
    const when = Date.parse(s.send_at);
    if (s.status !== 'pending' || !(when >= from && when < to)) continue;
    queued += price(s.body, false) * (s.recipients?.length || 0);
  }
  return { start, end, spent, queued, total: spent + queued };
}

/* This week's care texts, in segments, from the database; null when it cannot say. */
async function fetchCareSegments(since) {
  try {
    const { data, error } = await supabase.rpc('sms_care_segments', { since: since.toISOString() });
    if (error || !data) return null;
    return { since: since.getTime(), out: Number(data.out) || 0, in: Number(data.in) || 0 };
  } catch {
    return null;   // offline, or the database has not had sms-weekly-budget.sql
  }
}

/*
 * The week as the composer shows it, kept current as texts come and go: the
 * conversations are live already; the care count is asked again a few seconds
 * after they settle. `at(date)` prices the week a scheduled text would land in.
 */
export function useWeekBudget(threads, scheduled) {
  const [care, setCare] = useState(null);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      fetchCareSegments(guestWeekStart()).then(c => { if (live) setCare(c); });
    }, care ? 4000 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [threads]);   // eslint-disable-line react-hooks/exhaustive-deps
  return useMemo(() => {
    const at = d => weekCost({ threads, scheduled, care }, d);
    return { ...at(new Date()), budget: WEEKLY_BUDGET, at };
  }, [threads, scheduled, care]);
}

/*
 * The second question, asked only when it applies: this send takes the week
 * past the budget, or an all-church text runs past two segments. Resolves true
 * when there is nothing to ask or the answer is to go ahead.
 */
export async function confirmBudget({ week, meter, allChurch = false, verb = 'Send' }) {
  if (!week || !meter?.segments) return true;
  const after = week.total + meter.cost;
  const over = after > WEEKLY_BUDGET;
  const long = allChurch && meter.overBy > 0;
  if (!over && !long) return true;
  const s = n => (n === 1 ? '' : 's');
  const lines = [];
  if (over) lines.push(`This brings the week to ${money(after)}, ${money(after - WEEKLY_BUDGET)} past the ${budgetLabel()} budget.`);
  if (long) {
    const saves = (meter.segments - BUDGET_SEGMENTS) * meter.nextCost;
    lines.push(`It runs ${meter.segments} segments, ${meter.overBy} character${s(meter.overBy)} past ${BUDGET_SEGMENTS * meter.per}. Trimming them saves ${money(saves)}.`);
  }
  return confirmDialog({
    title: over ? 'Over the weekly budget' : 'Longer than two segments',
    message: lines.join(' '),
    confirmLabel: `${verb} anyway`,
    danger: true,
  });
}
