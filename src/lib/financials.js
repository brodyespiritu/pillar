import { supabase } from './supabase';

/*
 * Financials (pages/financials, supabase/financials.sql): the church's funds,
 * giving entered in weekly batches, expenses, the budget, bank deposits, and
 * the dinner money from the iPad check-in — fund accounting the way Realm does
 * it, for admins.
 *
 * Every list is read in pages of 1000, the most one read returns, so a year of
 * giving is never quietly cut short. Each fetch returns { rows, missing, error }:
 * `missing` until supabase/financials.sql has been run.
 */

export const GIFT_METHODS = { cash: 'Cash', check: 'Check', card: 'Card', online: 'Online', other: 'Other' };
export const EXPENSE_METHODS = { check: 'Check', card: 'Card', ach: 'Bank transfer', cash: 'Cash', other: 'Other' };
export const DINNER_METHODS = { prepaid: 'Prepaid', cash: 'Cash', card: 'Card', check: 'Check' };

export const cents = n => Math.round(Number(n || 0) * 100) / 100;
export const money = n => `${Number(n) < 0 ? '−' : ''}$${Math.abs(Number(n || 0)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const moneyShort = n => `${Number(n) < 0 ? '−' : ''}$${Math.round(Math.abs(Number(n || 0))).toLocaleString('en-US')}`;
export const sum = (rows, f = r => r.amount) => cents(rows.reduce((n, r) => n + Number(f(r) || 0), 0));
/* "12.50", "$1,200", " 40 " → a number of dollars, or NaN. */
export const parseMoney = s => { const n = parseFloat(String(s ?? '').replace(/[$,\s]/g, '')); return Number.isFinite(n) ? cents(n) : NaN; };

/* Dates are plain days ("2026-10-22"), read and shown as that day wherever the iPad or computer is. */
export function today(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
export const dayOf = iso => new Date(`${String(iso).slice(0, 10)}T12:00:00`);
export const fmtDay = (iso, opts = { month: 'short', day: 'numeric', year: 'numeric' }) => (iso ? dayOf(iso).toLocaleDateString('en-US', opts) : '');
export const yearRange = year => ({ from: `${year}-01-01`, to: `${year}-12-31` });
export const thisYear = () => new Date().getFullYear();

const MISSING = /relation|does not exist|schema cache|PGRST205/i;
const result = (rows, error) => ({ rows: rows || [], error: error || null, missing: !!(error && MISSING.test(error.message || '')) });

/* Every row of a query, a thousand at a time. `build` returns a fresh query. */
async function all(build) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build().range(from, from + 999);
    if (error) return result(rows, error);
    rows.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return result(rows);
}

/* ── Funds (Accounts) ── */

export const fetchFunds = () => all(() => supabase.from('fin_funds').select('*').order('sort').order('name'));
export async function saveFund(fund) {
  const row = {
    name: String(fund.name || '').trim(), description: String(fund.description || '').trim(),
    opening_balance: cents(fund.opening_balance), active: fund.active !== false,
    ...(fund.is_dinner !== undefined ? { is_dinner: !!fund.is_dinner } : {}),
    ...(fund.sort !== undefined ? { sort: fund.sort } : {}),
  };
  return fund.id
    ? supabase.from('fin_funds').update(row).eq('id', fund.id).select().single()
    : supabase.from('fin_funds').insert(row).select().single();
}
export const deleteFund = id => supabase.from('fin_funds').delete().eq('id', id);   // refused while gifts or expenses use it

/* ── Giving ── */

export const fetchBatches = ({ from, to } = {}) => all(() => {
  let q = supabase.from('fin_batches').select('*').order('date', { ascending: false }).order('created_at', { ascending: false });
  if (from) q = q.gte('date', from);
  if (to) q = q.lte('date', to);
  return q;
});
export const createBatch = ({ date = today(), name = '' } = {}) =>
  supabase.from('fin_batches').insert({ date, name: String(name).trim() }).select().single();
export const updateBatch = (id, patch) => supabase.from('fin_batches').update(patch).eq('id', id).select().single();
export const deleteBatch = id => supabase.from('fin_batches').delete().eq('id', id);   // its gifts go with it

/* Gifts in a date range, a batch, or one person's. */
export const fetchGifts = ({ from, to, batchId, memberId } = {}) => all(() => {
  let q = supabase.from('fin_gifts').select('*').order('date', { ascending: false }).order('created_at', { ascending: false });
  if (from) q = q.gte('date', from);
  if (to) q = q.lte('date', to);
  if (batchId) q = q.eq('batch_id', batchId);
  if (memberId) q = q.eq('member_id', memberId);
  return q;
});
export async function saveGift(gift) {
  const row = {
    batch_id: gift.batch_id || null, date: gift.date, member_id: gift.member_id || null,
    giver_name: String(gift.giver_name || '').trim(), amount: cents(gift.amount), fund_id: gift.fund_id,
    method: gift.method, check_number: String(gift.check_number || '').trim(), note: String(gift.note || '').trim(),
  };
  return gift.id
    ? supabase.from('fin_gifts').update(row).eq('id', gift.id).select().single()
    : supabase.from('fin_gifts').insert(row).select().single();
}
export const deleteGift = id => supabase.from('fin_gifts').delete().eq('id', id);

/* ── Expenses ── */

export const fetchExpenses = ({ from, to } = {}) => all(() => {
  let q = supabase.from('fin_expenses').select('*').order('date', { ascending: false }).order('created_at', { ascending: false });
  if (from) q = q.gte('date', from);
  if (to) q = q.lte('date', to);
  return q;
});
export async function saveExpense(x) {
  const row = {
    date: x.date, payee: String(x.payee || '').trim(), amount: cents(x.amount), fund_id: x.fund_id,
    category: String(x.category || '').trim(), method: x.method,
    check_number: String(x.check_number || '').trim(), note: String(x.note || '').trim(),
  };
  return x.id
    ? supabase.from('fin_expenses').update(row).eq('id', x.id).select().single()
    : supabase.from('fin_expenses').insert(row).select().single();
}
export const deleteExpense = id => supabase.from('fin_expenses').delete().eq('id', id);

/* ── Budget ── */

export const fetchBudget = year => all(() => supabase.from('fin_budget').select('*').eq('year', year).order('kind').order('sort').order('name'));
export async function saveBudgetLine(line) {
  const row = { year: line.year, kind: line.kind, name: String(line.name || '').trim(), fund_id: line.fund_id || null, amount: cents(line.amount), sort: line.sort ?? 0 };
  return line.id
    ? supabase.from('fin_budget').update(row).eq('id', line.id).select().single()
    : supabase.from('fin_budget').insert(row).select().single();
}
export const deleteBudgetLine = id => supabase.from('fin_budget').delete().eq('id', id);

/* ── Deposits ── */

export const fetchDeposits = () => all(() => supabase.from('fin_deposits').select('*').order('date', { ascending: false }).order('created_at', { ascending: false }));
export const fetchDepositDinners = () => all(() => supabase.from('fin_deposit_dinners').select('*').order('night', { ascending: false }));

/*
 * A deposit, with the closed batches and dinner nights it carries. Written in
 * steps (the deposit, then its batches, then its nights); if a later step
 * fails the deposit is removed again, so nothing is left half-made.
 */
export async function createDeposit({ date = today(), account = '', note = '', batchIds = [], nights = [] }) {
  const made = await supabase.from('fin_deposits').insert({ date, account: String(account).trim(), note: String(note).trim() }).select().single();
  if (made.error) return made;
  const id = made.data.id;
  const undo = async error => { await supabase.from('fin_deposits').delete().eq('id', id); return { data: null, error }; };
  if (batchIds.length) {
    const b = await supabase.from('fin_batches').update({ deposit_id: id }).in('id', batchIds);
    if (b.error) return undo(b.error);
  }
  if (nights.length) {
    const n = await supabase.from('fin_deposit_dinners').insert(nights.map(x => ({ night: x.night, deposit_id: id, cash: cents(x.cash), checks: cents(x.checks) })));
    if (n.error) { await supabase.from('fin_batches').update({ deposit_id: null }).eq('deposit_id', id); return undo(n.error); }
  }
  return made;
}
/* Removing a deposit frees its batches and nights to go in another. */
export async function deleteDeposit(id) {
  const b = await supabase.from('fin_batches').update({ deposit_id: null }).eq('deposit_id', id);
  if (b.error) return b;
  return supabase.from('fin_deposits').delete().eq('id', id);
}

/* ── Dinner money (from supabase/dinner-checkin.sql) ── */

/*
 * The dinner nights in a range: per night, the plates, the people, and the
 * money by how it was paid — what came in at the table (cash, card, check),
 * and what came off prepaid balances (not new money: it was counted when the
 * prepaid money was bought) — with what was due, the credit given for paying
 * over it, and anything left unpaid. Plus the prepaid money bought in the
 * range, and what is still held for people in prepaid balances and credit.
 */
export async function fetchDinnerMoney({ from, to } = {}) {
  const [ins, log, owed] = await Promise.all([
    all(() => {
      let q = supabase.from('dinner_checkins').select('*').order('night', { ascending: false });
      if (from) q = q.gte('night', from);
      if (to) q = q.lte('night', to);
      return q;
    }),
    all(() => {
      let q = supabase.from('dinner_prepaid_log').select('*').order('created_at', { ascending: false });
      if (from) q = q.gte('created_at', `${from}T00:00:00`);
      if (to) q = q.lte('created_at', `${to}T23:59:59`);
      return q;
    }),
    all(() => supabase.from('church_members').select('id, name, dinner_prepaid').gt('dinner_prepaid', 0).order('name')),
  ]);
  /* Prepaid money bought: the positive lines an admin added (not refunds from undone check-ins, which are deleted lines). */
  const bought = log.rows.filter(l => Number(l.amount) > 0 && !l.checkin_id);
  return {
    missing: ins.missing || log.missing,
    error: ins.error || log.error || owed.error,
    checkins: ins.rows,
    nights: dinnerNights(ins.rows),
    prepaidBought: sum(bought),
    prepaidLog: log.rows,
    prepaidOwed: sum(owed.rows, m => m.dinner_prepaid),
    prepaidPeople: owed.rows,
  };
}

/*
 * What a check-in left unpaid: what the night's price asked of them ($5 a plate, $20 at most a
 * family) less what they paid, and nothing once an admin has resolved it (dinner-unpaid-resolve.sql).
 * `owed` is the amount either way, for saying what was resolved.
 */
export function unpaidOf(r) {
  const paid = (r.payments || []).reduce((n, p) => n + Number(p.amount || 0), 0);
  const owed = cents(Math.max(0, Number(r.due || 0) - paid));
  return { owed, unpaid: r.unpaid_resolved_at ? 0 : owed, resolved: owed > 0 && !!r.unpaid_resolved_at };
}

/* Each night from its check-ins: who came, the plates, the money by how it was paid, the credit
   given for paying over, and what is still unpaid. */
export function dinnerNights(checkins = []) {
  const nights = new Map();
  for (const r of checkins) {
    const n = nights.get(r.night) || { night: r.night, people: 0, plates: 0, toGo: 0, noCharge: 0, walkIns: 0, prepaid: 0, cash: 0, card: 0, check: 0, due: 0, credit: 0, unpaid: 0, label: r.dinner_label || '' };
    n.people += 1;
    n.plates += r.plates || 0;
    n.toGo += r.to_go || 0;
    n.noCharge += r.no_charge || 0;
    if (r.reserved == null) n.walkIns += 1;
    for (const p of r.payments || []) {
      if (n[p.method] !== undefined) n[p.method] = cents(n[p.method] + Number(p.amount || 0));
    }
    n.due = cents(n.due + Number(r.due || 0));
    n.credit = cents(n.credit + Number(r.credit || 0));
    n.unpaid = cents(n.unpaid + unpaidOf(r).unpaid);
    nights.set(r.night, n);
  }
  return [...nights.values()].map(n => ({ ...n, taken: cents(n.cash + n.card + n.check) }));
}

/* Resolve what someone left unpaid, saying what happened; or put it back as unpaid. Admins only. */
export async function resolveDinnerUnpaid(id, note) {
  const { data, error } = await supabase.rpc('dinner_resolve_unpaid', { p_id: id, p_note: note });
  return { at: data ?? null, error };
}
export async function reopenDinnerUnpaid(id) {
  const { error } = await supabase.rpc('dinner_reopen_unpaid', { p_id: id });
  return { error };
}

/* Fix a check-in made on the iPad — the name, plates, plates to go, plates given free and what was
   paid; what is due, prepaid money and credit follow (dinner-edit-check-in.sql). Admins only. Gives
   back the check-in. `noCharge` left out keeps what it had. */
export async function editDinnerCheckin({ id, name, plates, toGo, payments, noCharge }) {
  const { data, error } = await supabase.rpc('dinner_edit_check_in', {
    p_id: id, p_name: name, p_plates: plates, p_to_go: toGo, p_payments: payments,
    ...(noCharge != null ? { p_no_charge: noCharge } : {}),
  });
  return { row: Array.isArray(data) ? data[0] ?? null : data ?? null, error };
}

/* ── Fund balances ── */

/*
 * Each fund's money in and out, and its balance: the opening balance, plus
 * gifts to it, plus — for the dinner fund — dinner money taken at the table
 * and prepaid money bought, less expenses paid from it. In and out are for
 * the range given (a year); the balance is all time.
 */
export async function fetchFundActivity({ from, to } = {}) {
  const [funds, gifts, expenses, dinner] = await Promise.all([
    fetchFunds(), fetchGifts(), fetchExpenses(), fetchDinnerMoney(),
  ]);
  const inRange = d => (!from || d >= from) && (!to || d <= to);
  const dinnerIn = [
    ...dinner.nights.map(n => ({ date: n.night, amount: n.taken })),
    ...dinner.prepaidLog.filter(l => Number(l.amount) > 0 && !l.checkin_id).map(l => ({ date: String(l.created_at).slice(0, 10), amount: Number(l.amount) })),
  ];
  const rows = funds.rows.map(f => {
    const g = gifts.rows.filter(x => x.fund_id === f.id);
    const x = expenses.rows.filter(e => e.fund_id === f.id);
    const d = f.is_dinner ? dinnerIn : [];
    const allIn = sum(g) + sum(d);
    const allOut = sum(x);
    return {
      ...f,
      in: cents(sum(g.filter(r => inRange(r.date))) + sum(d.filter(r => inRange(r.date)))),
      out: sum(x.filter(r => inRange(r.date))),
      balance: cents(Number(f.opening_balance || 0) + allIn - allOut),
    };
  });
  return { rows, missing: funds.missing, error: funds.error || gifts.error || expenses.error };
}
