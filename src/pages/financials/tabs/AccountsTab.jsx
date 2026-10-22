import { useEffect, useRef, useState } from 'react';
import { P, Icon } from '../../../lib/icons';
import { confirmDialog, alertDialog } from '../../../lib/dialog';
import { flashSaved } from '../../../lib/flash';
import { useCountUp } from '../../../lib/useCountUp';
import {
  money, moneyShort, sum, parseMoney, yearRange, thisYear,
  fetchFundActivity, saveFund, deleteFund,
} from '../../../lib/financials';
import '../../../pages/care/Modal.css';
import '../../../styles/sheetForm.css';
import './AccountsTab.css';

/*
 * Accounts: the church's funds, the way Realm keeps them. Each fund's money in
 * and out for the year picked at the top of the page, and its balance — the
 * opening balance plus everything in, less everything out, all time. Funds are
 * added, renamed, marked inactive or removed here; one of them takes the
 * dinner money from the iPad check-in.
 */

export default function AccountsTab({ year, funds = [], fundsLoaded, reloadFunds }) {
  const [data, setData] = useState(null);          // { rows, error, missing } from fetchFundActivity
  const [sheet, setSheet] = useState(null);        // null, {} for a new fund, or the fund being edited
  const [busyId, setBusyId] = useState(null);      // the fund being deleted
  const req = useRef(0);

  const load = () => {
    const n = ++req.current;
    return fetchFundActivity(yearRange(year)).then(r => {
      if (n === req.current) setData(r || { rows: [], error: null, missing: false });
    }).catch(err => {
      if (n === req.current) setData(d => ({ rows: d?.rows || [], error: err, missing: false }));
    });
  };
  useEffect(() => { setData(null); load(); }, [year]);   // eslint-disable-line react-hooks/exhaustive-deps

  const loading = !data;
  const rows = data?.rows || [];
  const sorted = [...rows].sort((a, b) => (a.active === b.active ? 0 : a.active ? -1 : 1));
  const active = rows.filter(f => f.active).length;
  const inactive = rows.length - active;
  const totalBalance = sum(rows, f => f.balance);
  const totalIn = sum(rows, f => f.in);
  const totalOut = sum(rows, f => f.out);

  const shownBalance = useCountUp(totalBalance);
  const shownIn = useCountUp(totalIn);
  const shownOut = useCountUp(totalOut);
  const shownActive = useCountUp(active);

  const yearWord = year === thisYear() ? 'this year' : String(year);
  /* How long the figure will be once it has counted up, so a six-figure
     balance shrinks to fit its tile instead of breaking over two lines. */
  const fit = n => ({ '--fa-n': loading ? 4 : Math.max(moneyShort(n).length, 4) });
  const fundList = rows.length ? rows : funds;

  async function afterWrite(label) {
    flashSaved(label);
    await Promise.all([reloadFunds?.(), load()]);
  }

  async function remove(f) {
    if (busyId) return;
    const ok = await confirmDialog({
      title: 'Delete this fund?',
      message: `${f.name} will be removed. This can't be undone.${f.is_dinner ? ' Dinner money will not count toward any fund until another fund takes it.' : ''}`,
      confirmLabel: 'Delete fund',
      danger: true,
    });
    if (!ok) return;
    setBusyId(f.id);
    const { error } = await deleteFund(f.id);
    setBusyId(null);
    if (error) {
      const inUse = error.code === '23503' || /foreign key|still referenced/i.test(error.message || '');
      await alertDialog({
        title: 'Could not delete the fund',
        message: inUse ? 'It still has gifts or expenses. Mark it inactive instead.' : (error.message || 'Something went wrong. Try again.'),
      });
      return;
    }
    await afterWrite('Fund deleted');
  }

  if (data?.missing) {
    return (
      <div className="fn-card">
        <h2 className="fn-card-title">Set up <em>financials</em></h2>
        <p className="fn-empty">An admin needs to run supabase/financials.sql once. Then the church's funds are kept here.</p>
      </div>
    );
  }

  return (
    <>
      <div className="fn-tiles fa-tiles">
        <div className="fn-tile navy" style={{ '--i': 0 }}>
          <span className="fn-tile-label">All funds</span>
          <span className="fn-tile-value" style={fit(totalBalance)}>{loading ? '—' : moneyShort(shownBalance)}</span>
          <span className="fn-tile-sub">What every fund holds now</span>
        </div>
        <div className="fn-tile green" style={{ '--i': 1 }}>
          <span className="fn-tile-label">In {yearWord}</span>
          <span className="fn-tile-value" style={fit(totalIn)}>{loading ? '—' : moneyShort(shownIn)}</span>
          <span className="fn-tile-sub">Gifts and dinner money</span>
        </div>
        <div className="fn-tile white" style={{ '--i': 2 }}>
          <span className="fn-tile-label">Out {yearWord}</span>
          <span className="fn-tile-value" style={fit(totalOut)}>{loading ? '—' : moneyShort(shownOut)}</span>
          <span className="fn-tile-sub">Expenses paid</span>
        </div>
        <div className="fn-tile" style={{ '--i': 3 }}>
          <span className="fn-tile-label">Funds</span>
          <span className="fn-tile-value">{loading ? '—' : shownActive}</span>
          <span className="fn-tile-sub">{loading ? 'Active' : inactive ? `Active, and ${inactive} inactive` : 'Active'}</span>
        </div>
      </div>

      <div className="fn-card">
        <div className="fn-card-head">
          <h2 className="fn-card-title">Funds and <em>balances</em></h2>
          <div className="fn-tools">
            <button type="button" className="fn-btn blue" onClick={() => setSheet({})} disabled={loading || (!fundsLoaded && rows.length === 0)}>
              <Icon d={P.plus} size={16} />Add fund
            </button>
          </div>
        </div>
        <p className="fn-card-sub">Balance = opening balance + money in − money out, all time.</p>

        {data?.error && rows.length > 0 && (
          <div className="fa-note" role="alert">
            <span>Some figures could not be read, so they may be wrong: {data.error.message || 'unknown error'}</span>
            <button type="button" className="fn-btn ghost" onClick={load}>Try again</button>
          </div>
        )}

        {loading ? (
          <div className="fn-loading fa-loading"><span className="fn-spin" />Loading the funds…</div>
        ) : data.error && rows.length === 0 ? (
          <div className="fa-note" role="alert">
            <span>Could not load the funds: {data.error.message || 'unknown error'}</span>
            <button type="button" className="fn-btn ghost" onClick={load}>Try again</button>
          </div>
        ) : rows.length === 0 ? (
          <p className="fn-empty">No funds yet. Add the church's first one, like General Fund, to start entering gifts and expenses.</p>
        ) : (
          <div className="fn-table-wrap">
            <table className="fn-table fa-table">
              <thead>
                <tr>
                  <th>Fund</th>
                  <th className="num fa-io">In {year}</th>
                  <th className="num fa-io">Out {year}</th>
                  <th className="num">Balance</th>
                  <th className="fa-actions"><span className="fa-sr">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {sorted.map(f => (
                  <tr key={f.id} className={f.active ? '' : 'fa-inactive'}>
                    <td>
                      <div className="fa-name-cell">
                        <div className="fa-name-line">
                          <strong className="fa-name">{f.name}</strong>
                          {f.is_dinner && <span className="fn-chip blue">Dinner money</span>}
                          {!f.active && <span className="fn-chip">Inactive</span>}
                        </div>
                        {f.description && <span className="fa-desc">{f.description}</span>}
                        <span className="fa-mobile-sub">In {money(f.in)} · Out {money(f.out)}</span>
                      </div>
                    </td>
                    <td className="num fa-io fa-in">{money(f.in)}</td>
                    <td className="num fa-io">{money(f.out)}</td>
                    <td className={`num fa-bal${Number(f.balance) < 0 ? ' fa-neg' : ''}`}>{money(f.balance)}</td>
                    <td className="fa-actions">
                      <button type="button" className="fn-icon-btn" onClick={() => setSheet(f)} disabled={busyId === f.id}
                        aria-label={`Edit ${f.name}`}>
                        <Icon d={P.edit} size={16} />
                      </button>
                      <button type="button" className="fn-icon-btn danger" onClick={() => remove(f)} disabled={!!busyId}
                        aria-label={`Delete ${f.name}`}>
                        <Icon d={P.trash} size={16} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td>
                    All funds
                    <span className="fa-mobile-sub">In {money(totalIn)} · Out {money(totalOut)}</span>
                  </td>
                  <td className="num fa-io fa-in">{money(totalIn)}</td>
                  <td className="num fa-io">{money(totalOut)}</td>
                  <td className={`num fa-bal${totalBalance < 0 ? ' fa-neg' : ''}`}>{money(totalBalance)}</td>
                  <td className="fa-actions" />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>

      {sheet && (
        <FundSheet
          fund={sheet.id ? sheet : null}
          funds={fundList}
          onClose={() => setSheet(null)}
          onSaved={async label => { setSheet(null); await afterWrite(label); }}
        />
      )}
    </>
  );
}

/* ── Add or edit a fund ── */

/* What a failed save means, in plain words. */
function fundError(err, dinner) {
  const msg = String(err?.message || '');
  if (err?.code === '23505' || /duplicate key|unique/i.test(msg)) {
    if (/one_dinner|is_dinner/i.test(msg)) return 'Another fund already takes the dinner money.';
    if (/name/i.test(msg)) return 'Another fund already has that name.';
    return dinner ? 'Another fund already takes the dinner money.' : 'Another fund already has that name.';
  }
  if (err?.code === '23514' || /check constraint/i.test(msg)) return 'The name can be up to 80 characters.';
  return msg || 'Could not save the fund. Try again.';
}

const amountText = n => {
  const v = Number(n || 0);
  if (!v) return '';
  return Number.isInteger(v) ? String(v) : v.toFixed(2);
};

function FundSheet({ fund, funds, onClose, onSaved }) {
  const editing = !!fund?.id;
  const [name, setName] = useState(fund?.name || '');
  const [description, setDescription] = useState(fund?.description || '');
  const [opening, setOpening] = useState(amountText(fund?.opening_balance));
  const [active, setActive] = useState(fund ? fund.active !== false : true);
  const [dinner, setDinner] = useState(!!fund?.is_dinner);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const otherDinner = funds.find(f => f.is_dinner && f.id !== fund?.id);
  const nextSort = funds.reduce((m, f) => Math.max(m, Number(f.sort) || 0), -1) + 1;

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = e => { if (e.key === 'Escape' && !saving) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => { document.body.style.overflow = prev; window.removeEventListener('keydown', onKey); };
  }, [onClose, saving]);

  const close = () => { if (!saving) onClose(); };

  async function save(e) {
    e?.preventDefault();
    if (saving) return;
    const n = name.trim();
    if (!n) return setError('Give the fund a name.');
    if (funds.some(f => f.id !== fund?.id && String(f.name || '').trim().toLowerCase() === n.toLowerCase())) {
      return setError('Another fund already has that name.');
    }
    const amount = opening.trim() === '' ? 0 : parseMoney(opening);
    if (Number.isNaN(amount) || amount < 0) return setError('Enter an opening balance of $0 or more.');
    if (amount >= 10000000000) return setError('That opening balance is too large.');
    if (dinner && otherDinner) return setError('Another fund already takes the dinner money.');

    setSaving(true);
    setError('');
    const { error: err } = await saveFund({
      ...(editing ? { id: fund.id } : { sort: nextSort }),
      name: n, description: description.trim(), opening_balance: amount, active, is_dinner: dinner,
    });
    setSaving(false);
    if (err) return setError(fundError(err, dinner));
    onSaved(editing ? 'Fund saved' : 'Fund added');
  }

  return (
    <div className="modal-overlay" onClick={close}>
      <div className="modal sheet sf fa-sheet" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true"
        aria-label={editing ? 'Edit fund' : 'Add a fund'}>
        <div className="modal-grab" />
        <div className="modal-head">
          <h2>{editing ? <>Edit <em>fund</em></> : <>Add a <em>fund</em></>}</h2>
          <button type="button" className="modal-x" onClick={close} aria-label="Close"><Icon d={P.close} size={20} /></button>
        </div>

        <form className="fa-form" onSubmit={save} noValidate>
          <div className="modal-body">
            <label className="field-group">
              <span>Name</span>
              <input value={name} maxLength={80} autoFocus placeholder="Building Fund"
                onChange={e => { setName(e.target.value); setError(''); }} />
            </label>
            <label className="field-group">
              <span>Description <em>(optional)</em></span>
              <input value={description} maxLength={200} placeholder="The building and its upkeep"
                onChange={e => setDescription(e.target.value)} />
            </label>
            <label className="field-group">
              <span>Opening balance</span>
              <input value={opening} inputMode="decimal" placeholder="0.00" className="fa-money-input"
                onChange={e => { setOpening(e.target.value); setError(''); }} />
            </label>
            <p className="sf-note">What the fund held before you began keeping it in Pillar. Leave it empty for $0.</p>

            <label className="sf-toggle">
              <span className="sf-toggle-text">
                <strong>Active</strong>
                Shown when entering gifts and expenses
              </span>
              <input type="checkbox" checked={active} onChange={e => setActive(e.target.checked)} />
              <span className="sf-toggle-track" aria-hidden="true"><span /></span>
            </label>

            <label className="sf-toggle">
              <span className="sf-toggle-text">
                <strong>Takes dinner money</strong>
                Money from the iPad dinner check-in counts here. Only one fund can.
                {otherDinner ? ` ${otherDinner.name} takes it now.` : ''}
              </span>
              <input type="checkbox" checked={dinner} onChange={e => { setDinner(e.target.checked); setError(''); }} />
              <span className="sf-toggle-track" aria-hidden="true"><span /></span>
            </label>
            {editing && fund.is_dinner && !dinner && (
              <p className="sf-note">Dinner money will not count toward any fund until another fund takes it.</p>
            )}

            {error && <p className="modal-error" role="alert">{error}</p>}
          </div>

          <div className="modal-foot">
            <button type="button" className="btn-ghost" onClick={close} disabled={saving}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={saving}>
              {saving ? 'Saving…' : editing ? 'Save fund' : 'Add fund'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
