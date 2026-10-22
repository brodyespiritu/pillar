import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { P, Icon } from '../../../lib/icons';
import { confirmDialog, alertDialog } from '../../../lib/dialog';
import { flashSaved } from '../../../lib/flash';
import { useCountUp } from '../../../lib/useCountUp';
import { supabase } from '../../../lib/supabase';
import {
  cents, money, moneyShort, sum, parseMoney, yearRange,
  fetchBudget, saveBudgetLine, deleteBudgetLine, fetchGifts, fetchExpenses, fetchDinnerMoney,
} from '../../../lib/financials';
import '../../../pages/care/Modal.css';
import '../../../styles/sheetForm.css';
import './BudgetTab.css';

/*
 * Budget: a year's budget, line by line, against what actually happened — the
 * way Realm shows it. An income line counts the gifts to its fund (and, for the
 * dinner fund, the dinner money taken at the table and prepaid money bought);
 * a spending line counts the year's expenses whose category is its name.
 *
 * The tiles are the whole year: everything received and everything spent, so
 * money outside the budget still shows. Under each card, "Not in the budget"
 * lists the funds and categories that had money but no line, with a one-tap
 * way to add them. A year with no lines starts empty, or as a copy of last
 * year's.
 */

const norm = s => String(s || '').trim().toLowerCase();
const plainAmount = n => { const v = cents(n); return v % 1 ? v.toFixed(2) : String(v); };
const pct = (actual, budget) => (budget > 0 ? Math.round((actual / budget) * 100) : null);
const barWidth = (actual, budget) => `${budget > 0 ? Math.min(100, (actual / budget) * 100) : actual > 0 ? 100 : 0}%`;
const MISSING = /relation|does not exist|schema cache|PGRST205/i;
const friendly = err => (/duplicate|unique|23505/i.test(`${err?.message || ''} ${err?.code || ''}`)
  ? 'There is already a line with that name this year.'
  : err?.message || 'Something went wrong.');

/* Every line of one year, copied into another in a single insert, so a copy is all or nothing. */
const copyLines = (lines, year) => supabase.from('fin_budget').insert(lines.map(l => ({
  year, kind: l.kind, name: String(l.name || '').trim(), fund_id: l.fund_id || null, amount: cents(l.amount), sort: l.sort ?? 0,
})));

export default function BudgetTab({ year, funds = [], fundsLoaded }) {
  const [data, setData] = useState(null);       // { lines, lastYear, gifts, expenses, dinner, errors }
  const [loading, setLoading] = useState(true);
  const [sheet, setSheet] = useState(null);     // { kind, line? }
  const [busy, setBusy] = useState(null);       // the id (or key) of whatever is being written
  const req = useRef(0);

  const load = useCallback(async () => {
    const mine = ++req.current;
    const range = yearRange(year);
    try {
      const [budget, last, gifts, expenses, dinner] = await Promise.all([
        fetchBudget(year), fetchBudget(year - 1), fetchGifts(range), fetchExpenses(range), fetchDinnerMoney(range),
      ]);
      if (mine !== req.current) return;
      /* A dinner table or column not set up yet only hides the error: whatever
         was read (check-ins without the prepaid log, say) still counts. */
      const dinnerSkip = dinner.missing || MISSING.test(dinner.error?.message || '');
      const errors = [gifts.error, expenses.error, dinnerSkip ? null : dinner.error].filter(Boolean).map(e => e.message);
      setData({
        budgetError: budget.error ? (budget.missing ? 'missing' : budget.error.message) : null,
        lines: budget.rows,
        lastYear: last.error ? [] : last.rows,
        gifts: gifts.rows,
        expenses: expenses.rows,
        dinnerTotal: cents(sum(dinner.nights || [], n => n.taken) + Number(dinner.prepaidBought || 0)),
        errors,
      });
    } catch (e) {
      if (mine !== req.current) return;
      setData({ budgetError: e?.message || 'The budget could not be read.', lines: [], lastYear: [], gifts: [], expenses: [], dinnerTotal: 0, errors: [] });
    }
    setLoading(false);
  }, [year]);

  useEffect(() => { setLoading(true); setData(null); load(); }, [load]);

  const fundById = useMemo(() => new Map(funds.map(f => [f.id, f])), [funds]);
  const dinnerFund = funds.find(f => f.is_dinner) || null;

  const view = useMemo(() => {
    if (!data) return null;
    /* Money in, by fund: gifts, and the dinner money for the dinner fund. */
    const inByFund = new Map();
    for (const g of data.gifts) inByFund.set(g.fund_id, cents((inByFund.get(g.fund_id) || 0) + Number(g.amount || 0)));
    if (dinnerFund && data.dinnerTotal) inByFund.set(dinnerFund.id, cents((inByFund.get(dinnerFund.id) || 0) + data.dinnerTotal));

    /* Money out, by category (trimmed, any case), keeping the first spelling seen. */
    const outByCat = new Map();
    for (const x of data.expenses) {
      const k = norm(x.category);
      const was = outByCat.get(k) || { name: String(x.category || '').trim(), total: 0 };
      outByCat.set(k, { ...was, total: cents(was.total + Number(x.amount || 0)) });
    }

    const income = data.lines.filter(l => l.kind === 'income').map(l => ({
      ...l, budget: cents(l.amount), actual: l.fund_id ? (inByFund.get(l.fund_id) || 0) : 0, tracked: !!l.fund_id,
    }));
    const spending = data.lines.filter(l => l.kind === 'expense').map(l => ({
      ...l, budget: cents(l.amount), actual: outByCat.get(norm(l.name))?.total || 0, tracked: true,
    }));

    /* Totals count each fund or category once, even if two lines share it. */
    const incomeFunds = new Set(income.filter(l => l.fund_id).map(l => l.fund_id));
    const spendKeys = new Set(spending.map(l => norm(l.name)));
    const incomeActual = cents([...incomeFunds].reduce((n, id) => n + (inByFund.get(id) || 0), 0));
    const spendActual = cents([...spendKeys].reduce((n, k) => n + (outByCat.get(k)?.total || 0), 0));

    const incomeExtra = [...inByFund.entries()]
      .filter(([id, total]) => total > 0 && !incomeFunds.has(id))
      .map(([id, total]) => ({ key: id, name: fundById.get(id)?.name || 'A fund', fund_id: id, total }))
      .sort((a, b) => b.total - a.total);
    const spendExtra = [...outByCat.entries()]
      .filter(([k, c]) => c.total > 0 && !spendKeys.has(k))
      .map(([k, c]) => ({ key: k || '(none)', name: c.name, total: c.total }))
      .sort((a, b) => b.total - a.total);

    return {
      income, spending, incomeExtra, spendExtra,
      incomeBudget: sum(income, l => l.budget), spendBudget: sum(spending, l => l.budget),
      incomeActual, spendActual,
      received: cents([...inByFund.values()].reduce((n, v) => n + v, 0)),
      spent: sum(data.expenses),
    };
  }, [data, dinnerFund, fundById]);

  const nextSort = kind => (data?.lines || []).filter(l => l.kind === kind).reduce((n, l) => Math.max(n, (l.sort ?? 0) + 1), 0);

  async function saveAmount(line, amount) {
    const { data: saved, error } = await saveBudgetLine({ ...line, amount });
    if (error) return friendly(error);
    if (saved) setData(d => ({ ...d, lines: d.lines.map(l => (l.id === line.id ? saved : l)) }));
    flashSaved('Budget saved');
    load();
    return null;
  }

  async function remove(line) {
    const ok = await confirmDialog({
      title: 'Remove this line?',
      message: `"${line.name}" comes off the ${year} budget. No gifts or expenses are changed.`,
      confirmLabel: 'Remove', danger: true,
    });
    if (!ok) return;
    setBusy(line.id);
    const { error } = await deleteBudgetLine(line.id);
    setBusy(null);
    if (error) return alertDialog({ title: 'Could not remove it', message: error.message });
    flashSaved('Line removed');
    load();
  }

  async function addExtra(kind, item) {
    const name = String(item.name || '').trim().slice(0, 80);
    if (!name) return;
    if ((data?.lines || []).some(l => l.kind === kind && norm(l.name) === norm(name))) {
      return alertDialog({ title: 'Already a line', message: `There is already a line called "${name}". Pick its fund to track this money.` });
    }
    setBusy(`${kind}:${item.key}`);
    const { error } = await saveBudgetLine({ year, kind, name, fund_id: item.fund_id || null, amount: 0, sort: nextSort(kind) });
    setBusy(null);
    if (error) return alertDialog({ title: 'Could not add it', message: friendly(error) });
    flashSaved('Added to the budget');
    load();
  }

  async function copyLastYear() {
    const lines = data?.lastYear || [];
    if (!lines.length) return;
    setBusy('copy');
    const { error } = await copyLines(lines, year);
    setBusy(null);
    if (error) return alertDialog({ title: `Could not copy ${year - 1}'s budget`, message: friendly(error) });
    flashSaved(`Copied ${lines.length} ${lines.length === 1 ? 'line' : 'lines'}`);
    load();
  }

  const sheetEl = sheet && (
    <LineSheet kind={sheet.kind} line={sheet.line} year={year} funds={funds} lines={data?.lines || []}
      sort={nextSort(sheet.kind)} onClose={() => setSheet(null)}
      onSaved={() => { setSheet(null); load(); }} />
  );

  if (loading || !fundsLoaded || !view) {
    return <div className="fn-card fn-loading"><span className="fn-spin" />Loading the {year} budget…</div>;
  }

  if (data.budgetError) {
    return (
      <div className="fn-card">
        <h2 className="fn-card-title">The budget could not be <em>read</em></h2>
        <p className="fn-empty">{data.budgetError === 'missing' ? 'An admin needs to run supabase/financials.sql once.' : data.budgetError}</p>
        <div className="fn-tools"><button type="button" className="fn-btn ghost" onClick={() => { setLoading(true); load(); }}>Try again</button></div>
      </div>
    );
  }

  const errorBanner = data.errors.length > 0 && (
    <div className="fb-error" role="alert">
      <span>Some figures could not be read, so actuals may be short: {data.errors.join(' ')}</span>
      <button type="button" className="fn-btn ghost" onClick={() => { setLoading(true); load(); }}>Try again</button>
    </div>
  );

  /* No lines yet: start fresh, or from last year's. */
  if (!data.lines.length) {
    const last = data.lastYear;
    return (
      <>
        {errorBanner}
        <div className="fn-card fb-start">
          <h2 className="fn-card-title">Start the {year} <em>budget</em></h2>
          <p className="fb-start-text">
            Add a line for each kind of income and spending you plan for, with the amount for the year.
            Pillar then shows what has come in and gone out against each one.
            {last.length > 0 && <> {year - 1} has {last.length} {last.length === 1 ? 'line' : 'lines'} you can copy and adjust.</>}
          </p>
          <div className="fn-tools">
            {last.length > 0 && (
              <button type="button" className="fn-btn blue" onClick={copyLastYear} disabled={busy === 'copy'}>
                <Icon d={P.copy} size={16} />{busy === 'copy' ? 'Copying…' : `Copy ${year - 1}'s budget`}
              </button>
            )}
            <button type="button" className="fn-btn ghost" onClick={() => setSheet({ kind: 'income' })} disabled={busy === 'copy'}>
              <Icon d={P.plus} size={16} />Add income
            </button>
            <button type="button" className="fn-btn ghost" onClick={() => setSheet({ kind: 'expense' })} disabled={busy === 'copy'}>
              <Icon d={P.plus} size={16} />Add spending
            </button>
          </div>
        </div>
        {sheetEl}
      </>
    );
  }

  return (
    <>
      {errorBanner}
      <Tiles view={view} year={year} />

      <LinesCard kind="income" year={year} lines={view.income} extra={view.incomeExtra}
        budget={view.incomeBudget} actual={view.incomeActual} fundById={fundById} busy={busy}
        sub={`Each line counts the gifts to its fund${dinnerFund ? `, and ${dinnerFund.name} counts the dinner money too` : ''}.`}
        onAdd={() => setSheet({ kind: 'income' })} onEdit={line => setSheet({ kind: 'income', line })}
        onAmount={saveAmount} onRemove={remove} onAddExtra={item => addExtra('income', item)} />

      <LinesCard kind="expense" year={year} lines={view.spending} extra={view.spendExtra}
        budget={view.spendBudget} actual={view.spendActual} fundById={fundById} busy={busy}
        sub="Each line counts the expenses whose category is its name."
        onAdd={() => setSheet({ kind: 'expense' })} onEdit={line => setSheet({ kind: 'expense', line })}
        onAmount={saveAmount} onRemove={remove} onAddExtra={item => addExtra('expense', item)} />

      {sheetEl}
    </>
  );
}

/* ── The three tiles: in, out, and what is left between them ── */

function Tiles({ view, year }) {
  const received = useCountUp(view.received);
  const spent = useCountUp(view.spent);
  const net = useCountUp(cents(view.received - view.spent));
  const realNet = cents(view.received - view.spent);
  const inPct = pct(view.received, view.incomeBudget);
  const outPct = pct(view.spent, view.spendBudget);
  const outOver = view.spendBudget > 0 ? view.spent > view.spendBudget : view.spent > 0;
  return (
    <div className="fn-tiles">
      <div className="fn-tile navy" style={{ '--i': 0 }}>
        <span className="fn-tile-label">Income received</span>
        <span className="fn-tile-value">{moneyShort(received)}</span>
        <div className="fb-tile-foot">
          <div className={`fn-bar fb-tile-bar${view.received >= view.incomeBudget && view.incomeBudget > 0 ? ' green' : ''}`}>
            <span style={{ width: barWidth(view.received, view.incomeBudget) }} />
          </div>
          <span className="fn-tile-sub">
            {moneyShort(view.received)} of {moneyShort(view.incomeBudget)} budgeted{inPct != null ? ` · ${inPct}%` : ''}
          </span>
        </div>
      </div>
      <div className="fn-tile soft" style={{ '--i': 1 }}>
        <span className="fn-tile-label">Spent</span>
        <span className="fn-tile-value">{moneyShort(spent)}</span>
        <div className="fb-tile-foot">
          <div className={`fn-bar fb-tile-bar${outOver ? ' over' : ''}`}>
            <span style={{ width: barWidth(view.spent, view.spendBudget) }} />
          </div>
          <span className="fn-tile-sub">
            {moneyShort(view.spent)} of {moneyShort(view.spendBudget)} budgeted{outPct != null ? ` · ${outPct}%` : ''}
          </span>
        </div>
      </div>
      <div className={`fn-tile ${realNet >= 0 ? 'green' : 'fb-amber'}`} style={{ '--i': 2 }}>
        <span className="fn-tile-label">Net so far</span>
        <span className="fn-tile-value">{moneyShort(net)}</span>
        <span className="fn-tile-sub">
          {realNet >= 0 ? `Received more than spent in ${year}` : `Spent more than received in ${year}`}
        </span>
      </div>
    </div>
  );
}

/* ── A card of lines: income or spending ── */

function LinesCard({ kind, year, lines, extra, budget, actual, fundById, busy, sub, onAdd, onEdit, onAmount, onRemove, onAddExtra }) {
  const income = kind === 'income';
  const left = cents(budget - actual);
  return (
    <section className="fn-card">
      <div className="fn-card-head">
        <h2 className="fn-card-title">Budgeted <em>{income ? 'income' : 'spending'}</em></h2>
        <div className="fn-tools">
          <button type="button" className="fn-btn ghost" onClick={onAdd}><Icon d={P.plus} size={16} />Add line</button>
        </div>
      </div>
      <p className="fn-card-sub">{sub}</p>

      {lines.length === 0 ? (
        <p className="fn-empty">
          {income ? `No income lines for ${year} yet. Add one for each fund you expect giving to.` : `No spending lines for ${year} yet. Add one for each category you plan to spend in.`}
        </p>
      ) : (
        <div className="fn-table-wrap">
          <table className="fn-table fb-table">
            <thead>
              <tr>
                <th>{income ? 'Line' : 'Category'}</th>
                <th className="num">Budget</th>
                <th className="num">Actual</th>
                <th className="fb-bar-col"><span className="fb-sr">Share of budget</span></th>
                <th className="num">Left</th>
                <th className="fb-acts-col"><span className="fb-sr">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {lines.map(l => (
                <tr key={l.id}>
                  <td>
                    <span className="fb-name">{l.name}</span>
                    {income && (l.fund_id
                      ? <span className="fb-fund">{fundById.get(l.fund_id)?.name || 'Fund'}</span>
                      : <button type="button" className="fb-link" onClick={() => onEdit(l)}>Pick a fund to track it</button>)}
                  </td>
                  <td className="num"><AmountCell line={l} disabled={busy === l.id} onSave={n => onAmount(l, n)} /></td>
                  <td className={`num${l.tracked ? '' : ' muted'}`}>{money(l.actual)}</td>
                  <td><Bar income={income} actual={l.actual} budget={l.budget} /></td>
                  <td className="num"><Left income={income} left={cents(l.budget - l.actual)} /></td>
                  <td>
                    <div className="fb-acts">
                      <button type="button" className="fn-icon-btn" onClick={() => onEdit(l)} aria-label={`Edit ${l.name}`} disabled={busy === l.id}>
                        <Icon d={P.edit} size={16} />
                      </button>
                      <button type="button" className="fn-icon-btn danger" onClick={() => onRemove(l)} aria-label={`Remove ${l.name}`} disabled={busy === l.id}>
                        <Icon d={P.trash} size={16} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td>Total</td>
                <td className="num">{money(budget)}</td>
                <td className="num">{money(actual)}</td>
                <td><Bar income={income} actual={actual} budget={budget} /></td>
                <td className="num"><Left income={income} left={left} /></td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      {extra.length > 0 && (
        <div className="fb-extra">
          <h3 className="fb-extra-title">Not in the <em>budget</em></h3>
          <p className="fb-note">
            {income ? `Money that came in during ${year} to funds with no income line.` : `Spending in ${year} in categories with no line.`}
          </p>
          <div className="fn-table-wrap">
            <table className="fn-table">
              <tbody>
                {extra.map(x => {
                  const id = `${kind}:${x.key}`;
                  const named = !!String(x.name || '').trim();
                  return (
                    <tr key={x.key}>
                      <td>{named ? <span className="fb-name">{x.name}</span> : <span className="muted">No category</span>}</td>
                      <td className="num">{money(x.total)}</td>
                      <td className="fb-extra-act">
                        {named ? (
                          <button type="button" className="fn-btn ghost fb-small" onClick={() => onAddExtra(x)} disabled={busy === id}>
                            <Icon d={P.plus} size={14} />{busy === id ? 'Adding…' : 'Add to budget'}
                          </button>
                        ) : <span className="muted fb-hint">Give these a category under Expenses</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}

function Bar({ income, actual, budget }) {
  const over = budget > 0 ? actual > budget : actual > 0;
  const met = budget > 0 && actual >= budget;
  const cls = income ? (met ? ' green' : '') : (over ? ' over' : '');
  const p = pct(actual, budget);
  return (
    <div className="fb-barcell">
      <div className={`fn-bar${cls}`}><span style={{ width: barWidth(actual, budget) }} /></div>
      <span className="fb-pct">{p == null ? '' : `${p}%`}</span>
    </div>
  );
}

/* What is left of a line. Over budget is a warning for spending, and good news for income. */
function Left({ income, left }) {
  if (left >= 0) return <>{money(left)}</>;
  return <span className={income ? 'fb-good' : 'fb-warn'}>{money(-left)} over</span>;
}

/* ── The budget amount, edited where it sits: click it, type, Enter or click away to save, Escape to leave it ── */

function AmountCell({ line, disabled, onSave }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const done = useRef(true);

  const start = () => { done.current = false; setValue(plainAmount(line.amount)); setError(''); setEditing(true); };
  const stop = () => { done.current = true; setEditing(false); setError(''); };

  async function commit(fromBlur) {
    if (done.current || saving) return;
    const typed = value.trim();
    const n = parseMoney(typed);
    /* Left as it was (a $0 line included): nothing to save. */
    if (!Number.isNaN(n) && n === cents(line.amount)) return stop();
    if (Number.isNaN(n) || n <= 0) {
      if (!fromBlur) return setError('Enter an amount more than $0.');
      stop();
      if (typed) alertDialog({ title: 'Budget not changed', message: 'Type an amount more than $0.' });
      return;
    }
    done.current = true;
    setSaving(true);
    const err = await onSave(n);
    setSaving(false);
    if (err) { done.current = false; setError(err); return; }
    setEditing(false);
  }

  if (!editing) {
    return (
      <button type="button" className="fb-amt" onClick={start} disabled={disabled} aria-label={`Budget for ${line.name}: ${money(line.amount)}. Change it`}>
        {money(line.amount)}
      </button>
    );
  }
  return (
    <span className="fb-amt-edit">
      <input className="fb-amt-input" value={value} autoFocus inputMode="decimal" disabled={saving}
        aria-label={`Budget for ${line.name}`} aria-invalid={!!error}
        onFocus={e => e.target.select()}
        onChange={e => { setValue(e.target.value); setError(''); }}
        onKeyDown={e => {
          if (e.key === 'Enter') { e.preventDefault(); commit(false); }
          else if (e.key === 'Escape') { e.preventDefault(); stop(); }
        }}
        onBlur={() => commit(true)} />
      {error && <span className="fb-amt-err" role="alert">{error}</span>}
    </span>
  );
}

/* ── Add or edit a line ── */

function LineSheet({ kind, line, year, funds, lines, sort, onClose, onSaved }) {
  const income = kind === 'income';
  const [name, setName] = useState(line?.name || '');
  const [amount, setAmount] = useState(line ? plainAmount(line.amount) : '');
  const [fundId, setFundId] = useState(line?.fund_id || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const choices = funds.filter(f => f.active !== false || f.id === line?.fund_id);

  async function save() {
    if (saving) return;
    const n = name.trim();
    if (!n) return setError('Give the line a name.');
    if (n.length > 80) return setError('Keep the name to 80 letters or fewer.');
    if (lines.some(l => l.kind === kind && l.id !== line?.id && norm(l.name) === norm(n))) {
      return setError(`There is already a ${income ? 'income' : 'spending'} line called "${n}".`);
    }
    const a = parseMoney(amount);
    /* A $0 line (added from "Not in the budget") can be renamed or given a fund without a new amount. */
    const unchanged = !!line && !Number.isNaN(a) && a === cents(line.amount);
    if (!unchanged && (Number.isNaN(a) || a <= 0)) return setError('Enter an amount more than $0.');
    setSaving(true); setError('');
    const { error: err } = await saveBudgetLine({
      ...(line || {}), year, kind, name: n, amount: a,
      fund_id: income ? (fundId || null) : null,
      sort: line ? (line.sort ?? 0) : sort,
    });
    setSaving(false);
    if (err) return setError(friendly(err));
    flashSaved(line ? 'Line saved' : 'Line added');
    onSaved();
  }

  const onEnter = e => { if (e.key === 'Enter') { e.preventDefault(); save(); } };
  const what = income ? 'income' : 'spending';
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal sheet sf fb-sheet" onClick={e => e.stopPropagation()} role="dialog" aria-label={line ? `Edit ${what} line` : `Add ${what} line`}>
        <div className="modal-grab" />
        <div className="modal-head">
          <h2>{line ? <>Edit the <em>line</em></> : <>Add {income ? 'an' : 'a'} {what} <em>line</em></>}</h2>
          <button type="button" className="modal-x" onClick={onClose} aria-label="Close"><Icon d={P.close} size={20} /></button>
        </div>
        <div className="modal-body">
          {income && (
            <label className="field-group">
              <span>Fund</span>
              <select value={fundId} autoFocus onChange={e => {
                const id = e.target.value;
                setFundId(id); setError('');
                if (!name.trim() && id) setName(funds.find(f => f.id === id)?.name || '');
              }}>
                <option value="">No fund yet</option>
                {choices.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
              </select>
            </label>
          )}
          <label className="field-group">
            <span>{income ? 'Name' : 'Category'}</span>
            <input value={name} maxLength={80} autoFocus={!income} placeholder={income ? 'Tithes and offerings' : 'Utilities'}
              onKeyDown={onEnter} onChange={e => { setName(e.target.value); setError(''); }} />
          </label>
          <label className="field-group">
            <span>Budget for {year}</span>
            <input value={amount} inputMode="decimal" placeholder="0.00"
              onKeyDown={onEnter} onChange={e => { setAmount(e.target.value); setError(''); }} />
          </label>
          <p className="fb-note">
            {income
              ? 'The line counts every gift to its fund this year. Without a fund it is shown but not tracked.'
              : 'The line counts every expense this year whose category is this name, in any capitals.'}
          </p>
          {error && <p className="modal-error" role="alert">{error}</p>}
        </div>
        <div className="modal-foot">
          <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          <button type="button" className="btn-primary" onClick={save} disabled={saving}>{saving ? 'Saving…' : line ? 'Save' : 'Add line'}</button>
        </div>
      </div>
    </div>
  );
}
