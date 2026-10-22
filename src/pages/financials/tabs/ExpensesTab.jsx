import { useEffect, useMemo, useRef, useState } from 'react';
import { P, Icon } from '../../../lib/icons';
import { confirmDialog, alertDialog } from '../../../lib/dialog';
import { flashSaved } from '../../../lib/flash';
import { useCountUp } from '../../../lib/useCountUp';
import {
  EXPENSE_METHODS, cents, money, moneyShort, sum, parseMoney, today, fmtDay, yearRange, thisYear,
  fetchExpenses, saveExpense, deleteExpense, fetchBudget,
} from '../../../lib/financials';
import '../../../pages/care/Modal.css';
import '../../../styles/sheetForm.css';
import './ExpensesTab.css';

/*
 * Financials → Expenses: money paid out of a fund. The year's totals up top,
 * every expense in the year (newest first) with a search and a fund filter,
 * and beside it where the money went, by category and by fund. Add and Edit
 * share one sheet; the categories already used (and the budget's expense
 * lines) are offered as you type, so the Budget tab can match them.
 */

const NO_CATEGORY = 'No category';
const MAX_AMOUNT = 10000000;   // the table's own limit

/* Add up rows by a key, largest first. */
function groupBy(rows, keyOf, nameOf) {
  const m = new Map();
  for (const r of rows) {
    const key = keyOf(r);
    const g = m.get(key) || { key, name: nameOf(r), amount: 0, count: 0 };
    g.amount = cents(g.amount + Number(r.amount || 0));
    g.count += 1;
    m.set(key, g);
  }
  return [...m.values()].sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
}
/* Categories match whatever the case ("Utilities", "utilities"); the newest spelling is shown. */
const byCategory = rows => groupBy(rows, r => String(r.category || '').trim().toLowerCase(), r => String(r.category || '').trim() || NO_CATEGORY);

const share = (part, whole) => (whole > 0 ? Math.min(100, (part / whole) * 100) : 0);
const pctLabel = p => (p > 0 && p < 1 ? '<1%' : `${Math.round(p)}%`);
const Loading = ({ what }) => <div className="fn-loading fe-loading"><span className="fn-spin" />Loading {what}…</div>;
const howPaid = r => `${EXPENSE_METHODS[r.method] || r.method || ''}${r.method === 'check' && r.check_number ? ` #${r.check_number}` : ''}`;

export default function ExpensesTab({ year, funds = [], fundsLoaded = false }) {
  const [data, setData] = useState({ rows: [], error: null, missing: false, loaded: false });
  const [budgetNames, setBudgetNames] = useState([]);
  const [q, setQ] = useState('');
  const [fundFilter, setFundFilter] = useState('');
  const [sheet, setSheet] = useState(null);   // null, or { expense } (null expense = a new one)
  const [busy, setBusy] = useState(null);     // the id of a row being deleted
  const seq = useRef(0);

  /* The year's expenses; a slow answer for a year no longer picked is dropped. */
  const load = () => {
    const ticket = ++seq.current;
    return fetchExpenses(yearRange(year))
      .then(r => r, e => ({ rows: [], error: e, missing: false }))
      .then(r => { if (ticket === seq.current) setData({ ...r, loaded: true }); });
  };

  /* Try again after an error: show the spinner while it asks. */
  const retry = () => { setData(d => ({ ...d, error: null, loaded: false })); load(); };

  useEffect(() => {
    /* A new year starts empty, so last year's figures never sit under this year's name. */
    setData({ rows: [], error: null, missing: false, loaded: false });
    setBudgetNames([]);
    load();
    let live = true;
    fetchBudget(year).then(
      r => { if (live) setBudgetNames((r.rows || []).filter(l => l.kind === 'expense').map(l => l.name)); },
      () => {},
    );
    return () => { live = false; };
  }, [year]);

  const rows = data.rows;
  const fundName = useMemo(() => new Map(funds.map(f => [f.id, f.name])), [funds]);

  /* The tiles */
  const total = sum(rows);
  const current = year === thisYear();
  const monthKey = today().slice(0, 7);
  const monthName = new Date().toLocaleDateString('en-US', { month: 'long' });
  const second = current ? sum(rows.filter(r => String(r.date).startsWith(monthKey))) : cents(total / 12);
  const cats = useMemo(() => byCategory(rows), [rows]);
  const byFund = useMemo(() => groupBy(rows, r => r.fund_id, r => fundName.get(r.fund_id) || 'Unknown fund'), [rows, fundName]);
  /* The biggest named category; expenses with no category are not one. */
  const top = cats.find(c => c.key) || null;
  const shownTotal = useCountUp(total);
  const shownSecond = useCountUp(second);
  const shownTop = useCountUp(top ? top.amount : 0);

  /* The table, filtered */
  const needle = q.trim().toLowerCase();
  const shown = rows.filter(r =>
    (!fundFilter || r.fund_id === fundFilter)
    && (!needle || [r.payee, r.category, r.note, r.check_number].some(s => String(s || '').toLowerCase().includes(needle))));
  const filtered = shown.length !== rows.length;

  /* Offered under Category as you type: used this year, and the budget's expense lines. */
  const categories = useMemo(() => {
    const m = new Map();
    for (const name of [...cats.filter(c => c.key).map(c => c.name), ...budgetNames]) {
      const n = String(name || '').trim();
      if (n && !m.has(n.toLowerCase())) m.set(n.toLowerCase(), n);
    }
    return [...m.values()].sort((a, b) => a.localeCompare(b));
  }, [cats, budgetNames]);

  async function remove(x) {
    const ok = await confirmDialog({
      title: 'Delete this expense?',
      message: `${x.payee || 'This expense'}, ${money(x.amount)} on ${fmtDay(x.date)}. This can’t be undone.`,
      confirmLabel: 'Delete', danger: true,
    });
    if (!ok) return;
    setBusy(x.id);
    let error = null;
    try { ({ error } = await deleteExpense(x.id)); } catch (e) { error = e; }
    setBusy(null);
    if (error) { alertDialog({ title: 'Couldn’t delete it', message: error.message || String(error) }); return; }
    flashSaved('Expense deleted');
    load();
  }

  function saved(row, wasNew) {
    setSheet(null);
    const y = Number(String(row?.date || '').slice(0, 4));
    flashSaved(y && y !== year ? `Saved to ${y}` : wasNew ? 'Expense added' : 'Expense saved');
    load();
  }

  const loading = !data.loaded;

  return (
    <>
      <div className="fn-tiles">
        <div className="fn-tile navy" style={{ '--i': 0 }}>
          <span className="fn-tile-label">Spent in {year}</span>
          <span className="fn-tile-value">{moneyShort(shownTotal)}</span>
          <span className="fn-tile-sub">
            {loading ? 'Loading…' : data.error ? 'Couldn’t load' : rows.length ? `${rows.length} ${rows.length === 1 ? 'expense' : 'expenses'}` : 'Nothing paid out yet'}
          </span>
        </div>
        <div className="fn-tile soft" style={{ '--i': 1 }}>
          <span className="fn-tile-label">{current ? 'Spent this month' : 'Average a month'}</span>
          <span className="fn-tile-value">{moneyShort(shownSecond)}</span>
          <span className="fn-tile-sub">{current ? `${monthName} so far` : `${moneyShort(total)} over 12 months`}</span>
        </div>
        <div className="fn-tile white" style={{ '--i': 2 }}>
          <span className="fn-tile-label">Biggest category</span>
          <span className="fn-tile-value">{moneyShort(shownTop)}</span>
          <span className="fn-tile-sub">
            {top ? <><b className="fe-tile-name">{top.name}</b>, {pctLabel(share(top.amount, total))} of the year</>
              : rows.length ? 'No categories given yet' : 'None yet'}
          </span>
        </div>
      </div>

      <div className="fn-grid fe-grid">
        <div className="fn-col">
          <section className="fn-card">
            <div className="fn-card-head">
              <div className="fe-head-text">
                <h2 className="fn-card-title">{year} <em>expenses</em></h2>
                <p className="fn-card-sub">Money paid out of a fund, newest first.</p>
              </div>
              <div className="fn-tools">
                <button type="button" className="fn-btn blue" disabled={!fundsLoaded || data.missing} onClick={() => setSheet({ expense: null })}>
                  <Icon d={P.plus} size={16} />Add expense
                </button>
              </div>
            </div>

            {loading ? <Loading what="expenses" /> : data.missing ? (
              <p className="fn-empty">Expenses are kept here once an admin runs supabase/financials.sql.</p>
            ) : data.error ? (
              <div className="fe-error" role="alert">
                <p>Couldn’t load the expenses. {data.error.message || String(data.error)}</p>
                <button type="button" className="fn-btn ghost" onClick={retry}>Try again</button>
              </div>
            ) : rows.length === 0 ? (
              <p className="fn-empty">No expenses in {year} yet. Add one each time a bill is paid, and this page adds them up by category and fund.</p>
            ) : (
              <>
                <div className="fe-filters">
                  <label className="fn-field fe-search">
                    <Icon d={P.search} size={17} />
                    <input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Search payee, category or note" aria-label="Search expenses" />
                  </label>
                  <label className="fn-field fe-fund">
                    <select value={fundFilter} onChange={e => setFundFilter(e.target.value)} aria-label="Fund">
                      <option value="">All funds</option>
                      {funds.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
                    </select>
                  </label>
                </div>

                {shown.length === 0 ? (
                  <div className="fe-none">
                    <p className="fn-empty">No expenses match that.</p>
                    <button type="button" className="fn-btn ghost" onClick={() => { setQ(''); setFundFilter(''); }}>Show all</button>
                  </div>
                ) : (
                  <div className="fn-table-wrap">
                    <table className="fn-table fe-table">
                      <thead>
                        <tr>
                          <th>Date</th>
                          <th className="fe-payee-th">Payee</th>
                          <th>Category</th>
                          <th>Fund</th>
                          <th>How paid</th>
                          <th className="num">Amount</th>
                          <th aria-label="Actions" />
                        </tr>
                      </thead>
                      <tbody>
                        {shown.map(r => (
                          <tr key={r.id}>
                            <td className="fe-date">{fmtDay(r.date, { month: 'short', day: 'numeric' })}</td>
                            <td>
                              <span className="fe-payee">{r.payee || '—'}</span>
                              {r.note && <span className="fe-note" title={r.note}>{r.note}</span>}
                            </td>
                            <td className={r.category ? '' : 'muted'}>{r.category || '—'}</td>
                            <td className="muted">{fundName.get(r.fund_id) || '—'}</td>
                            <td className="muted fe-how">{howPaid(r)}</td>
                            <td className="num fe-amt">{money(r.amount)}</td>
                            <td className="fe-acts">
                              <button type="button" className="fn-icon-btn" disabled={busy === r.id}
                                onClick={() => setSheet({ expense: r })} aria-label={`Edit the expense to ${r.payee || 'this payee'}`}>
                                <Icon d={P.edit} size={16} />
                              </button>
                              <button type="button" className="fn-icon-btn danger" disabled={busy === r.id}
                                onClick={() => remove(r)} aria-label={`Delete the expense to ${r.payee || 'this payee'}`}>
                                <Icon d={P.trash} size={16} />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr>
                          <td colSpan={5}>{filtered ? `Total of ${shown.length} shown` : 'Total'}</td>
                          <td className="num">{money(sum(shown))}</td>
                          <td />
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )}
              </>
            )}
          </section>
        </div>

        <div className="fn-col fe-side">
          <Split title={<>By <em>category</em></>} sub={`Where the money went in ${year}`} groups={cats} total={total}
            loading={loading} empty="Categories show here as expenses are added." />
          <Split title={<>By <em>fund</em></>} sub="Which fund paid for it" groups={byFund} total={total}
            loading={loading} empty="Each fund’s share shows here as expenses are added." />
        </div>
      </div>

      {sheet && (
        <ExpenseSheet expense={sheet.expense} funds={funds} categories={categories}
          onClose={() => setSheet(null)} onSaved={saved} />
      )}
    </>
  );
}

/* A side card: each group's spend, largest first, with its share of the year. */
function Split({ title, sub, groups, total, loading, empty }) {
  return (
    <section className="fn-card">
      <div className="fe-head-text">
        <h2 className="fn-card-title">{title}</h2>
        <p className="fn-card-sub">{sub}</p>
      </div>
      {loading ? <Loading what="totals" /> : groups.length === 0 ? (
        <p className="fn-empty">{empty}</p>
      ) : (
        <ul className="fe-split">
          {groups.map(g => {
            const p = share(g.amount, total);
            return (
              <li key={g.key || 'none'}>
                <div className="fe-split-top">
                  <span className={`fe-split-name${g.key ? '' : ' none'}`} title={g.name}>{g.name}</span>
                  <span className="fe-split-amt">{money(g.amount)}<span className="fe-split-pct">{pctLabel(p)}</span></span>
                </div>
                <div className="fn-bar" role="img" aria-label={`${g.name}: ${pctLabel(p)} of spending`}>
                  <span style={{ width: `${p}%` }} />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/* Add or edit one expense. */
function ExpenseSheet({ expense, funds, categories, onClose, onSaved }) {
  const isNew = !expense;
  /* Active funds, and the one this expense is in even if it has since been closed. */
  const options = funds.filter(f => f.active !== false || f.id === expense?.fund_id);
  const firstFund = (options.find(f => !f.is_dinner) || options[0])?.id || '';
  const [form, setForm] = useState(() => (expense ? {
    date: String(expense.date || today()).slice(0, 10), payee: expense.payee || '',
    amount: Number(expense.amount || 0).toFixed(2), fund_id: expense.fund_id || firstFund,
    category: expense.category || '', method: expense.method || 'check',
    check_number: expense.check_number || '', note: expense.note || '',
  } : {
    date: today(), payee: '', amount: '', fund_id: firstFund, category: '', method: 'check', check_number: '', note: '',
  }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const set = (k, v) => { setForm(f => ({ ...f, [k]: v })); setError(''); };
  const close = () => { if (!saving) onClose(); };

  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape' && !saving) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [saving, onClose]);

  async function save(e) {
    e.preventDefault();
    if (saving) return;
    const amount = parseMoney(form.amount);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date)) return setError('Pick the day it was paid.');
    if (!form.payee.trim()) return setError('Enter who was paid.');
    if (Number.isNaN(amount) || amount <= 0) return setError('Enter an amount more than $0.');
    if (amount >= MAX_AMOUNT) return setError('That amount is too large.');
    if (!form.fund_id) return setError('Pick the fund it was paid from.');
    setSaving(true); setError('');
    let res;
    try {
      res = await saveExpense({ ...form, id: expense?.id, amount, check_number: form.method === 'check' ? form.check_number : '' });
    } catch (err) {
      res = { error: err };
    }
    setSaving(false);
    if (res.error) return setError(res.error.message || String(res.error));
    onSaved(res.data || form, isNew);
  }

  return (
    <div className="modal-overlay" onClick={close}>
      <form className="modal sheet sf fe-sheet" onClick={e => e.stopPropagation()} onSubmit={save} noValidate
        role="dialog" aria-modal="true" aria-label={isNew ? 'Add an expense' : 'Edit an expense'}>
        <div className="modal-grab" />
        <div className="modal-head">
          <h2>{isNew ? <>Add an <em>expense</em></> : <>Edit <em>expense</em></>}</h2>
          <button type="button" className="modal-x" onClick={close} aria-label="Close"><Icon d={P.close} size={20} /></button>
        </div>

        <div className="modal-body">
          {options.length === 0 && (
            <p className="sf-note">There are no open funds to pay from. Add one under Accounts first.</p>
          )}
          <div className="field-row">
            <label className="field-group">
              <span>Date paid</span>
              <input type="date" value={form.date} onChange={e => set('date', e.target.value)} />
            </label>
            <label className="field-group">
              <span>Amount</span>
              <input value={form.amount} onChange={e => set('amount', e.target.value)} inputMode="decimal" placeholder="0.00" />
            </label>
          </div>
          <label className="field-group">
            <span>Payee</span>
            <input value={form.payee} onChange={e => set('payee', e.target.value)} maxLength={120}
              placeholder="Duke Energy" autoFocus={isNew} />
          </label>
          <div className="field-row">
            <label className="field-group">
              <span>Fund</span>
              <select value={form.fund_id} onChange={e => set('fund_id', e.target.value)} disabled={options.length === 0}>
                {options.length === 0 && <option value="">No open funds</option>}
                {options.map(f => <option key={f.id} value={f.id}>{f.name}{f.active === false ? ' (closed)' : ''}</option>)}
              </select>
            </label>
            <label className="field-group">
              <span>Category</span>
              <input value={form.category} onChange={e => set('category', e.target.value)} maxLength={80}
                list="fe-categories" placeholder="Utilities" autoComplete="off" />
              <datalist id="fe-categories">
                {categories.map(c => <option key={c} value={c} />)}
              </datalist>
            </label>
          </div>
          <div className="field-row">
            <label className="field-group">
              <span>How paid</span>
              <select value={form.method} onChange={e => set('method', e.target.value)}>
                {Object.entries(EXPENSE_METHODS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
              </select>
            </label>
            {form.method === 'check' && (
              <label className="field-group">
                <span>Check # <em>(optional)</em></span>
                <input value={form.check_number} onChange={e => set('check_number', e.target.value)} maxLength={20}
                  inputMode="numeric" placeholder="1043" />
              </label>
            )}
          </div>
          <label className="field-group">
            <span>Note <em>(optional)</em></span>
            <textarea rows={2} value={form.note} onChange={e => set('note', e.target.value)} maxLength={300}
              placeholder="October electric bill" />
          </label>
          {error && <p className="modal-error" role="alert">{error}</p>}
        </div>

        <div className="modal-foot">
          <button type="button" className="btn-ghost" onClick={close} disabled={saving}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={saving || options.length === 0}>
            {saving ? 'Saving…' : isNew ? 'Add expense' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  );
}
