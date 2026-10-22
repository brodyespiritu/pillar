import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { P, Icon } from '../../../lib/icons';
import { confirmDialog, alertDialog } from '../../../lib/dialog';
import { flashSaved } from '../../../lib/flash';
import { useCountUp } from '../../../lib/useCountUp';
import { fetchChurchMembers } from '../../../lib/members';
import {
  GIFT_METHODS, money, moneyShort, sum, parseMoney, today, fmtDay, yearRange, thisYear,
  fetchBatches, createBatch, updateBatch, deleteBatch, fetchGifts, saveGift, deleteGift,
} from '../../../lib/financials';
import '../../../pages/care/Modal.css';
import '../../../styles/sheetForm.css';
import './GivingTab.css';

/*
 * Financials → Giving. Gifts are entered in weekly batches, the way Realm
 * does it: start a batch for Sunday's offering, enter each check and the cash
 * as it is counted, then close the batch so it matches what goes to the bank.
 *
 * The tiles sum the year picked at the top of the page. The main column is
 * the year's batches, or one batch opened for entry; beside it, the year's
 * giving by fund and a search for one giver's gifts.
 *
 * A giver typed in the entry row is matched against the Directory as they
 * type; picking a name links the gift to that person. A name not picked stays
 * a name-only gift, and a blank one is loose offering.
 */

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const batchLabel = b => String(b?.name || '').trim() || `${fmtDay(b?.date, { weekday: 'long' })} batch`;
const statusOf = b => (b.deposit_id ? 'deposited' : b.closed ? 'closed' : 'open');
const STATUS = {
  open: { label: 'Open', cls: 'blue' },
  closed: { label: 'Closed', cls: '' },
  deposited: { label: 'Deposited', cls: 'green' },
};
const giverOf = g => String(g.giver_name || '').trim();
const giverKey = g => g.member_id || (giverOf(g) ? `n:${giverOf(g).toLowerCase()}` : '');
const methodText = g => `${GIFT_METHODS[g.method] || 'Other'}${g.method === 'check' && g.check_number ? ` #${g.check_number}` : ''}`;
const METHOD_GROUPS = ['Cash', 'Checks', 'Other'];
const methodGroup = m => (m === 'cash' ? 'Cash' : m === 'check' ? 'Checks' : 'Other');
const AMOUNT_HELP = 'Enter an amount, like 50 or 25.00.';
const onEnter = fn => e => { if (e.key === 'Enter') { e.preventDefault(); fn(); } };

/* Gifts by fund, biggest first: [{ id, name, count, total }]. */
function fundTotals(gifts, fundName) {
  const m = new Map();
  for (const g of gifts) {
    const e = m.get(g.fund_id) || { id: g.fund_id, name: fundName(g.fund_id), rows: [] };
    e.rows.push(g);
    m.set(g.fund_id, e);
  }
  return [...m.values()].map(e => ({ id: e.id, name: e.name, count: e.rows.length, total: sum(e.rows) }))
    .sort((a, b) => b.total - a.total);
}

/* A title with its last word in italic serif. */
function Title({ text, className = 'fn-card-title', as: Tag = 'h2' }) {
  const words = String(text || '').trim().split(/\s+/);
  const last = words.pop();
  return <Tag className={className}>{words.length > 0 && `${words.join(' ')} `}<em>{last}</em></Tag>;
}

/* Close a sheet with Escape. */
function useEscape(fn) {
  useEffect(() => {
    const k = e => { if (e.key === 'Escape') fn(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [fn]);
}

export default function GivingTab({ year, funds = [], fundsLoaded }) {
  const [data, setData] = useState({ year: null, batches: [], gifts: [], error: null, missing: false });
  const [members, setMembers] = useState([]);
  const [open, setOpen] = useState(null);          // { id, year } of the batch opened for entry
  const [newBatch, setNewBatch] = useState(false);
  const seq = useRef(0);

  const load = useCallback(async () => {
    const n = ++seq.current;
    const range = yearRange(year);
    const [b, g] = await Promise.all([fetchBatches(range), fetchGifts(range)]);
    if (n !== seq.current) return;
    setData({
      year, batches: b.rows || [], gifts: g.rows || [],
      error: b.error || g.error || null, missing: !!(b.missing || g.missing),
    });
  }, [year]);
  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    let live = true;
    fetchChurchMembers('id, name, email, address').then(r => {
      if (live) setMembers((r?.rows || []).filter(m => m && String(m.name || '').trim()));
    });
    return () => { live = false; };
  }, []);

  const fundList = useMemo(() => funds || [], [funds]);
  const fundName = useMemo(() => {
    const m = new Map(fundList.map(f => [f.id, f.name]));
    return id => m.get(id) || 'Unknown fund';
  }, [fundList]);
  const byBatch = useMemo(() => {
    const m = new Map();
    for (const g of data.gifts) {
      if (!g.batch_id) continue;
      if (!m.has(g.batch_id)) m.set(g.batch_id, []);
      m.get(g.batch_id).push(g);
    }
    return m;
  }, [data.gifts]);

  if (data.year !== year) {
    return <div className="fn-card fn-loading"><span className="fn-spin" />Loading giving…</div>;
  }
  if (data.missing) {
    return (
      <div className="fn-card">
        <Title text="Set up giving" />
        <p className="fn-empty">Giving starts once an admin runs supabase/financials.sql.</p>
      </div>
    );
  }

  const batch = open && open.year === year ? data.batches.find(b => b.id === open.id) : null;

  async function created(b) {
    setNewBatch(false);
    flashSaved('Batch started');
    await load();
    const y = Number(String(b.date).slice(0, 4));
    setOpen({ id: b.id, year: y });
    if (y !== year) {
      alertDialog({ title: 'Batch started', message: `It is dated ${fmtDay(b.date)}, so it is kept under ${y}. Pick ${y} at the top of the page to enter its gifts.` });
    }
  }

  return (
    <>
      <Tiles year={year} gifts={data.gifts} batches={data.batches} />

      {data.error && (
        <div className="fn-card fg-load-error" role="alert">
          <p>Some of the giving could not be loaded: {data.error.message}</p>
          <button type="button" className="fn-btn ghost" onClick={load}>Try again</button>
        </div>
      )}

      <div className="fn-grid">
        <div className="fn-col">
          {batch ? (
            <BatchPanel key={batch.id} batch={batch} gifts={byBatch.get(batch.id) || []} funds={fundList} fundsLoaded={fundsLoaded}
              fundName={fundName} members={members} reload={load}
              onBack={() => setOpen(null)}
              onDeleted={() => { setOpen(null); load(); }} />
          ) : (
            <BatchList year={year} batches={data.batches} byBatch={byBatch}
              onOpen={b => setOpen({ id: b.id, year })} onNew={() => setNewBatch(true)} />
          )}
        </div>
        <div className="fn-col">
          <ByFund year={year} gifts={data.gifts} fundName={fundName} />
          <FindGiver year={year} gifts={data.gifts} fundName={fundName} />
        </div>
      </div>

      {newBatch && <BatchSheet onClose={() => setNewBatch(false)} onCreated={created} />}
    </>
  );
}

/* ── The big numbers ── */

function Tiles({ year, gifts, batches }) {
  const total = sum(gifts);
  const current = year === thisYear();
  const month = today().slice(0, 7);
  const monthTotal = sum(gifts.filter(g => String(g.date || '').startsWith(month)));
  const average = gifts.length ? total / gifts.length : 0;
  const givers = new Set(gifts.map(giverKey).filter(Boolean)).size;
  const openCount = batches.filter(b => statusOf(b) === 'open').length;

  const second = current ? monthTotal : average;
  const shownTotal = useCountUp(total);
  const shownSecond = useCountUp(second);
  const shownGivers = useCountUp(givers);
  const shownOpen = useCountUp(openCount);
  /* How many characters each figure ends on, so a six-figure year shrinks to
     fit its tile instead of breaking over two lines (GivingTab.css). */
  const fit = text => ({ '--fg-n': Math.max(String(text).length, 4) });

  return (
    <div className="fn-tiles fg-tiles">
      <div className="fn-tile navy" style={{ '--i': 0 }}>
        <span className="fn-tile-label">Given in {year}</span>
        <span className="fn-tile-value" style={fit(moneyShort(total))}>{moneyShort(shownTotal)}</span>
        <span className="fn-tile-sub">{plural(gifts.length, 'gift')}</span>
      </div>
      {current ? (
        <div className="fn-tile green" style={{ '--i': 1 }}>
          <span className="fn-tile-label">Given this month</span>
          <span className="fn-tile-value" style={fit(moneyShort(second))}>{moneyShort(shownSecond)}</span>
          <span className="fn-tile-sub">{new Date().toLocaleDateString('en-US', { month: 'long' })} so far</span>
        </div>
      ) : (
        <div className="fn-tile green" style={{ '--i': 1 }}>
          <span className="fn-tile-label">Average gift</span>
          <span className="fn-tile-value" style={fit(moneyShort(second))}>{moneyShort(shownSecond)}</span>
          <span className="fn-tile-sub">{gifts.length ? `Across ${plural(gifts.length, 'gift')}` : 'No gifts that year'}</span>
        </div>
      )}
      <div className="fn-tile soft" style={{ '--i': 2 }}>
        <span className="fn-tile-label">Givers in {year}</span>
        <span className="fn-tile-value" style={fit(givers.toLocaleString('en-US'))}>{Math.round(shownGivers).toLocaleString('en-US')}</span>
        <span className="fn-tile-sub">People and families who gave</span>
      </div>
      <div className="fn-tile" style={{ '--i': 3 }}>
        <span className="fn-tile-label">Open batches</span>
        <span className="fn-tile-value" style={fit(openCount)}>{Math.round(shownOpen)}</span>
        <span className="fn-tile-sub">{openCount ? 'Still being entered' : 'All closed'}</span>
      </div>
    </div>
  );
}

/* ── The year's batches ── */

function BatchList({ year, batches, byBatch, onOpen, onNew }) {
  const allGifts = batches.flatMap(b => byBatch.get(b.id) || []);
  return (
    <section className="fn-card">
      <div className="fn-card-head">
        <Title text="Weekly batches" />
        <div className="fn-tools">
          <button type="button" className="fn-btn blue" onClick={onNew}><Icon d={P.plus} size={16} />New batch</button>
        </div>
      </div>
      {batches.length === 0 ? (
        <p className="fn-empty">No batches in {year} yet. Start one with New batch, then enter each check and the cash as you count them.</p>
      ) : (<>
        <p className="fn-card-sub">{plural(batches.length, 'batch', 'batches')} in {year}. Tap one to enter or check its gifts.</p>
        <div className="fn-table-wrap">
          <table className="fn-table">
            <thead>
              <tr><th>Date</th><th>Batch</th><th className="num">Gifts</th><th className="num">Total</th><th>Status</th></tr>
            </thead>
            <tbody>
              {batches.map(b => {
                const gs = byBatch.get(b.id) || [];
                const s = STATUS[statusOf(b)];
                return (
                  <tr key={b.id} className="fg-click" onClick={() => onOpen(b)}>
                    <td className="muted fg-nowrap">{fmtDay(b.date)}</td>
                    <td>
                      <button type="button" className="fg-link" onClick={e => { e.stopPropagation(); onOpen(b); }}>{batchLabel(b)}</button>
                    </td>
                    <td className="num">{gs.length}</td>
                    <td className="num">{money(sum(gs))}</td>
                    <td><span className={`fn-chip ${s.cls}`}>{s.label}</span></td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={2}>All batches</td>
                <td className="num">{allGifts.length}</td>
                <td className="num">{money(sum(allGifts))}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      </>)}
    </section>
  );
}

/* ── One batch, opened for entry ── */

function BatchPanel({ batch, gifts, funds, fundsLoaded, fundName, members, reload, onBack, onDeleted }) {
  const uid = useId();
  const st = statusOf(batch);
  const s = STATUS[st];
  const locked = st !== 'open';
  const active = funds.filter(f => f.active !== false);
  const firstFund = active.find(f => !f.is_dinner) || active[0];

  const [giver, setGiver] = useState({ name: '', memberId: null });
  const [amount, setAmount] = useState('');
  const [fundId, setFundId] = useState('');
  const [method, setMethod] = useState('check');
  const [checkNo, setCheckNo] = useState('');
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(null);
  const addingRef = useRef(false);
  const giverRef = useRef(null);
  const amountRef = useRef(null);

  const fund = active.some(f => f.id === fundId) ? fundId : (firstFund?.id || '');
  const total = sum(gifts);
  const label = batchLabel(batch);

  async function add() {
    if (addingRef.current || locked) return;
    if (!fund) { setError(fundsLoaded ? 'Add a fund under Accounts first.' : 'The funds are still loading. Try again in a moment.'); return; }
    const n = parseMoney(amount);
    if (!Number.isFinite(n) || n <= 0) { setError(AMOUNT_HELP); amountRef.current?.focus(); return; }
    addingRef.current = true; setAdding(true); setError('');
    const { error: err } = await saveGift({
      batch_id: batch.id, date: batch.date, member_id: giver.memberId, giver_name: giver.name,
      amount: n, fund_id: fund, method, check_number: method === 'check' ? checkNo : '', note: '',
    });
    addingRef.current = false; setAdding(false);
    if (err) { setError(err.message); return; }
    setGiver({ name: '', memberId: null }); setAmount(''); setCheckNo('');
    giverRef.current?.focus();
    flashSaved('Gift added');
    reload();
  }

  async function removeGift(g) {
    const ok = await confirmDialog({
      title: 'Delete this gift?',
      message: `${giverOf(g) || 'Loose offering'}, ${money(g.amount)} to ${fundName(g.fund_id)}. This can't be undone.`,
      confirmLabel: 'Delete', danger: true,
    });
    if (!ok) return;
    setBusy(true);
    const { error: err } = await deleteGift(g.id);
    setBusy(false);
    if (err) { alertDialog({ title: "Couldn't delete the gift", message: err.message }); return; }
    flashSaved('Gift deleted');
    reload();
  }

  async function setClosed(closed) {
    if (closed) {
      const ok = await confirmDialog({
        title: 'Close this batch?',
        message: `${plural(gifts.length, 'gift')}, ${money(total)}. A closed batch can't be changed, so it stays the same as what goes to the bank. You can reopen it until it is deposited.`,
        confirmLabel: 'Close batch',
      });
      if (!ok) return;
    }
    setBusy(true);
    const { error: err } = await updateBatch(batch.id, { closed });
    setBusy(false);
    if (err) { alertDialog({ title: closed ? "Couldn't close the batch" : "Couldn't reopen the batch", message: err.message }); return; }
    flashSaved(closed ? 'Batch closed' : 'Batch reopened');
    reload();
  }

  async function removeBatch() {
    const ok = await confirmDialog({
      title: 'Delete this batch?',
      message: gifts.length
        ? `${label} and the ${plural(gifts.length, 'gift')} in it (${money(total)}) will be deleted. This can't be undone.`
        : `${label} has no gifts in it. It will be deleted.`,
      confirmLabel: 'Delete batch', danger: true,
    });
    if (!ok) return;
    setBusy(true);
    const { error: err } = await deleteBatch(batch.id);
    setBusy(false);
    if (err) { alertDialog({ title: "Couldn't delete the batch", message: err.message }); return; }
    flashSaved('Batch deleted');
    onDeleted();
  }

  const byFund = fundTotals(gifts, fundName);
  const byMethod = METHOD_GROUPS.map(k => {
    const rows = gifts.filter(g => methodGroup(g.method) === k);
    return { label: k, count: rows.length, total: sum(rows) };
  });

  return (
    <section className="fn-card fg-batch">
      <div className="fg-top">
        <button type="button" className="fn-btn ghost" onClick={onBack}><Icon d={P.chevL} size={16} />All batches</button>
        <div className="fn-tools">
          {st === 'open' && (
            <button type="button" className="fn-btn" onClick={() => setClosed(true)} disabled={busy}><Icon d={P.lock} size={16} />Close batch</button>
          )}
          {st === 'closed' && (
            <button type="button" className="fn-btn ghost" onClick={() => setClosed(false)} disabled={busy}><Icon d={P.repeat} size={16} />Reopen</button>
          )}
          {st !== 'deposited' && (
            <button type="button" className="fn-btn ghost fg-danger" onClick={removeBatch} disabled={busy}><Icon d={P.trash} size={16} />Delete batch</button>
          )}
        </div>
      </div>

      <div className="fn-card-head">
        <div className="fg-head-l">
          <Title text={label} />
          <div className="fg-meta">
            <span>{fmtDay(batch.date, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</span>
            <span className={`fn-chip ${s.cls}`}>{s.label}</span>
          </div>
        </div>
        <div className="fg-total">
          <b>{money(total)}</b>
          <span>{plural(gifts.length, 'gift')}</span>
        </div>
      </div>

      {st === 'open' ? (
        <div className="fg-entry" role="group" aria-label="Add a gift">
          <div className="fn-row">
            <div className="fn-field fg-giver">
              <span id={`${uid}-giver`}>Giver</span>
              <GiverInput inputRef={giverRef} labelledBy={`${uid}-giver`} members={members} value={giver}
                onChange={v => { setGiver(v); setError(''); }} onDone={() => amountRef.current?.focus()}
                placeholder="Start typing a name" autoFocus />
            </div>
            <label className="fn-field fg-amount">
              <span>Amount</span>
              <input ref={amountRef} value={amount} inputMode="decimal" placeholder="$0.00" autoComplete="off"
                onChange={e => { setAmount(e.target.value); setError(''); }} onKeyDown={onEnter(add)} />
            </label>
            <label className="fn-field fg-fund">
              <span>Fund</span>
              <select value={fund} onChange={e => setFundId(e.target.value)} disabled={!active.length}>
                {!active.length && <option value="">{fundsLoaded ? 'No funds yet' : 'Loading…'}</option>}
                {active.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
              </select>
            </label>
            <label className="fn-field fg-method">
              <span>Method</span>
              <select value={method} onChange={e => setMethod(e.target.value)}>
                {Object.entries(GIFT_METHODS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
            {method === 'check' && (
              <label className="fn-field fg-check">
                <span>Check #</span>
                <input value={checkNo} inputMode="numeric" maxLength={20} placeholder="1043" autoComplete="off"
                  onChange={e => setCheckNo(e.target.value)} onKeyDown={onEnter(add)} />
              </label>
            )}
            <button type="button" className="fn-btn blue fg-add" onClick={add} disabled={adding || !fund} aria-busy={adding}>
              <Icon d={P.plus} size={16} />Add
            </button>
          </div>
          {error && <p className="fg-err" role="alert">{error}</p>}
          {!active.length && fundsLoaded && <p className="fg-hint">There are no funds to give to yet. Add one under Accounts.</p>}
          <p className="fg-hint">Pick a name from the Directory, or type one that isn’t in it. Leave Giver blank for loose cash. Enter in Amount adds the gift.</p>
        </div>
      ) : (
        <p className="fg-locked">
          <Icon d={P.lock} size={16} />
          {st === 'deposited'
            ? 'This batch is in a bank deposit, so it can’t be changed. To change it, remove the deposit under Deposits first.'
            : 'This batch is closed, so it can’t be changed. Reopen it to add or fix a gift.'}
        </p>
      )}

      {gifts.length === 0 ? (
        <p className="fn-empty">{locked ? 'There are no gifts in this batch.' : 'No gifts in this batch yet. Enter the first one above.'}</p>
      ) : (<>
        <div className="fn-table-wrap">
          <table className="fn-table">
            <thead>
              <tr>
                <th>Giver</th><th>Fund</th><th>Method</th><th className="num">Amount</th>
                {!locked && <th><span className="fg-sr">Change</span></th>}
              </tr>
            </thead>
            <tbody>
              {gifts.map(g => (
                <tr key={g.id}>
                  <td>
                    <span className={giverOf(g) ? 'fg-name' : 'fg-name muted'}>{giverOf(g) || 'Loose offering'}</span>
                    {g.note && <span className="fg-sub">{g.note}</span>}
                  </td>
                  <td className="muted">{fundName(g.fund_id)}</td>
                  <td className="muted fg-nowrap">{methodText(g)}</td>
                  <td className="num">{money(g.amount)}</td>
                  {!locked && (
                    <td className="fg-acts">
                      <button type="button" className="fn-icon-btn" onClick={() => setEditing(g)} disabled={busy}
                        aria-label={`Edit the gift from ${giverOf(g) || 'loose offering'}`}><Icon d={P.edit} size={16} /></button>
                      <button type="button" className="fn-icon-btn danger" onClick={() => removeGift(g)} disabled={busy}
                        aria-label={`Delete the gift from ${giverOf(g) || 'loose offering'}`}><Icon d={P.trash} size={16} /></button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={3}>{plural(gifts.length, 'gift')}</td>
                <td className="num">{money(total)}</td>
                {!locked && <td />}
              </tr>
            </tfoot>
          </table>
        </div>

        <div className="fg-subs">
          <div className="fg-subbox">
            <h3>By fund</h3>
            <ul>
              {byFund.map(f => (
                <li key={f.id || f.name}><span>{f.name} <i>{f.count}</i></span><b>{money(f.total)}</b></li>
              ))}
            </ul>
          </div>
          <div className="fg-subbox">
            <h3>By method</h3>
            <ul>
              {byMethod.map(m => (
                <li key={m.label}><span>{m.label} <i>{m.count}</i></span><b>{money(m.total)}</b></li>
              ))}
            </ul>
          </div>
        </div>
      </>)}

      {editing && (
        <GiftSheet gift={editing} batch={batch} funds={funds} members={members}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); flashSaved('Gift saved'); reload(); }} />
      )}
    </section>
  );
}

/* ── The giver box: a name, with Directory people suggested as you type ── */

function GiverInput({ value, onChange, members, inputRef, labelledBy, onDone, placeholder, inline = false, autoFocus = false }) {
  const [listOpen, setListOpen] = useState(false);
  const [hi, setHi] = useState(-1);
  const listId = useId();
  const needle = value.name.trim().toLowerCase();

  const matches = useMemo(() => {
    if (!needle || value.memberId) return [];
    const starts = [], words = [], rest = [];
    for (const m of members) {
      const n = String(m.name).toLowerCase();
      if (!n.includes(needle)) continue;
      if (n.startsWith(needle)) starts.push(m);
      else if (n.split(/\s+/).some(w => w.startsWith(needle))) words.push(m);
      else rest.push(m);
      if (starts.length >= 6) break;
    }
    return [...starts, ...words, ...rest].slice(0, 6);
  }, [members, needle, value.memberId]);

  const shown = listOpen && matches.length > 0;
  const pick = m => { onChange({ name: m.name, memberId: m.id }); setListOpen(false); setHi(-1); onDone?.(); };

  function onKeyDown(e) {
    if (e.key === 'ArrowDown' && matches.length) {
      e.preventDefault();
      setListOpen(true);
      setHi(h => (shown ? (h + 1) % matches.length : 0));
    } else if (e.key === 'ArrowUp' && shown) {
      e.preventDefault();
      setHi(h => (h <= 0 ? matches.length - 1 : h - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      /* Enter picks the highlighted name, or the one name that matches exactly.
         Otherwise the typed name stays as it is (not everyone is in the Directory). */
      const exact = matches.filter(m => String(m.name).trim().toLowerCase() === needle);
      if (shown && hi >= 0 && matches[hi]) pick(matches[hi]);
      else if (exact.length === 1) pick(exact[0]);
      else { setListOpen(false); onDone?.(); }
    } else if (e.key === 'Escape' && shown) {
      e.preventDefault();
      e.stopPropagation();
      setListOpen(false);
    }
  }

  const sub = m => [m.email, typeof m.address === 'string' ? m.address : ''].map(x => String(x || '').trim()).find(Boolean) || '';

  return (
    <div className="fg-ac-wrap">
      <div className={`fg-ac-box${value.memberId ? ' fg-is-linked' : ''}`}>
        <input ref={inputRef} value={value.name} placeholder={placeholder} maxLength={120} autoComplete="off" autoFocus={autoFocus}
          role="combobox" aria-labelledby={labelledBy} aria-autocomplete="list" aria-expanded={shown} aria-controls={listId}
          aria-activedescendant={shown && hi >= 0 ? `${listId}-${hi}` : undefined}
          onChange={e => { onChange({ name: e.target.value, memberId: null }); setListOpen(true); setHi(-1); }}
          onFocus={() => setListOpen(true)} onBlur={() => setListOpen(false)} onKeyDown={onKeyDown} />
        {value.memberId && (
          <span className="fg-linked" title="In the Directory"><Icon d={P.person} size={15} /><span className="fg-sr">In the Directory</span></span>
        )}
      </div>
      <ul className={`fg-ac${inline ? ' fg-ac-inline' : ''}`} id={listId} role="listbox" aria-label="People in the Directory" hidden={!shown}>
        {shown && matches.map((m, i) => (
          <li key={m.id} id={`${listId}-${i}`} role="option" aria-selected={i === hi} className={i === hi ? 'fg-on' : ''}
            onMouseDown={e => { e.preventDefault(); pick(m); }} onMouseEnter={() => setHi(i)}>
            <span className="fg-ac-name">{m.name}</span>
            {sub(m) && <span className="fg-ac-sub">{sub(m)}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ── Sheets ── */

function BatchSheet({ onClose, onCreated }) {
  const [date, setDate] = useState(today());
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEscape(onClose);

  async function save() {
    if (saving) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { setError('Pick the date of the offering.'); return; }
    setSaving(true); setError('');
    const { data, error: err } = await createBatch({ date, name });
    if (err || !data) { setSaving(false); setError(err?.message || 'The batch could not be started.'); return; }
    onCreated(data);
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal sheet sf fg-sheet" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="New batch">
        <div className="modal-grab" />
        <div className="modal-head">
          <h2>New <em>batch</em></h2>
          <button type="button" className="modal-x" onClick={onClose} aria-label="Close"><Icon d={P.close} size={20} /></button>
        </div>
        <div className="modal-body">
          <label className="field-group">
            <span>Date of the offering</span>
            <input type="date" value={date} onChange={e => { setDate(e.target.value); setError(''); }} />
          </label>
          <label className="field-group">
            <span>Name <em>(optional)</em></span>
            <input value={name} maxLength={80} placeholder="Sunday morning" autoFocus
              onChange={e => setName(e.target.value)} onKeyDown={onEnter(save)} />
          </label>
          {error && <p className="modal-error" role="alert">{error}</p>}
        </div>
        <div className="modal-foot">
          <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          <button type="button" className="btn-primary" onClick={save} disabled={saving}>{saving ? 'Starting…' : 'Start batch'}</button>
        </div>
      </div>
    </div>
  );
}

function GiftSheet({ gift, batch, funds, members, onClose, onSaved }) {
  const uid = useId();
  const [giver, setGiver] = useState({ name: gift.giver_name || '', memberId: gift.member_id || null });
  const [amount, setAmount] = useState(gift.amount == null ? '' : String(gift.amount));
  const [fundId, setFundId] = useState(gift.fund_id || '');
  const [method, setMethod] = useState(GIFT_METHODS[gift.method] ? gift.method : 'check');
  const [checkNo, setCheckNo] = useState(gift.check_number || '');
  const [note, setNote] = useState(gift.note || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const options = funds.filter(f => f.active !== false || f.id === gift.fund_id);
  useEscape(onClose);

  async function save() {
    if (saving) return;
    const n = parseMoney(amount);
    if (!Number.isFinite(n) || n <= 0) { setError(AMOUNT_HELP); return; }
    if (!fundId) { setError('Pick a fund.'); return; }
    setSaving(true); setError('');
    const { error: err } = await saveGift({
      id: gift.id, batch_id: batch.id, date: batch.date, member_id: giver.memberId, giver_name: giver.name,
      amount: n, fund_id: fundId, method, check_number: method === 'check' ? checkNo : '', note,
    });
    setSaving(false);
    if (err) { setError(err.message); return; }
    onSaved();
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal sheet sf fg-sheet" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Edit gift">
        <div className="modal-grab" />
        <div className="modal-head">
          <h2>Edit <em>gift</em></h2>
          <button type="button" className="modal-x" onClick={onClose} aria-label="Close"><Icon d={P.close} size={20} /></button>
        </div>
        <div className="modal-body">
          <div className="field-group">
            <span id={`${uid}-giver`}>Giver</span>
            <GiverInput inline labelledBy={`${uid}-giver`} members={members} value={giver}
              onChange={v => { setGiver(v); setError(''); }} placeholder="Name, or blank for loose cash" />
          </div>
          <div className="field-row">
            <label className="field-group">
              <span>Amount</span>
              <input value={amount} inputMode="decimal" placeholder="$0.00" autoComplete="off"
                onChange={e => { setAmount(e.target.value); setError(''); }} onKeyDown={onEnter(save)} />
            </label>
            <label className="field-group">
              <span>Fund</span>
              <select value={fundId} onChange={e => { setFundId(e.target.value); setError(''); }}>
                {!options.some(f => f.id === fundId) && <option value="">Pick a fund</option>}
                {options.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
              </select>
            </label>
          </div>
          <div className="field-row">
            <label className="field-group">
              <span>Method</span>
              <select value={method} onChange={e => setMethod(e.target.value)}>
                {Object.entries(GIFT_METHODS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
            {method === 'check' ? (
              <label className="field-group">
                <span>Check #</span>
                <input value={checkNo} inputMode="numeric" maxLength={20} autoComplete="off" onChange={e => setCheckNo(e.target.value)} />
              </label>
            ) : <div />}
          </div>
          <label className="field-group">
            <span>Note <em>(optional)</em></span>
            <input value={note} maxLength={200} placeholder="In memory of…" onChange={e => setNote(e.target.value)} />
          </label>
          {error && <p className="modal-error" role="alert">{error}</p>}
        </div>
        <div className="modal-foot">
          <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          <button type="button" className="btn-primary" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
        </div>
      </div>
    </div>
  );
}

/* ── Beside: the year by fund, and one giver's gifts ── */

function ByFund({ year, gifts, fundName }) {
  const total = sum(gifts);
  const rows = useMemo(() => fundTotals(gifts, fundName), [gifts, fundName]);

  return (
    <section className="fn-card">
      <Title text="By fund" />
      {rows.length === 0 ? (
        <p className="fn-empty">Nothing given in {year} yet. Each fund’s share shows here once gifts are entered.</p>
      ) : (
        <ul className="fg-funds">
          {rows.map(r => {
            const pct = total > 0 ? (r.total / total) * 100 : 0;
            return (
              <li key={r.id || r.name}>
                <div className="fg-fund-line"><span>{r.name}</span><b>{money(r.total)}</b></div>
                <div className="fn-bar" role="img" aria-label={`${Math.round(pct)}% of giving`}><span style={{ width: `${pct}%` }} /></div>
                <span className="fg-sub">{pct < 1 && pct > 0 ? 'Under 1%' : `${Math.round(pct)}%`} of giving in {year}</span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

const SHOW_GIVERS = 8;

function FindGiver({ year, gifts, fundName }) {
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState(null);
  const needle = q.trim().toLowerCase();

  const givers = useMemo(() => {
    if (!needle) return [];
    const m = new Map();
    for (const g of gifts) {
      const name = giverOf(g);
      if (!name || !name.toLowerCase().includes(needle)) continue;
      const k = giverKey(g);
      const e = m.get(k) || { key: k, name, gifts: [] };
      e.gifts.push(g);
      m.set(k, e);
    }
    return [...m.values()].map(e => ({ ...e, total: sum(e.gifts) })).sort((a, b) => a.name.localeCompare(b.name));
  }, [gifts, needle]);

  const one = givers.length === 1;

  return (
    <section className="fn-card">
      <Title text="Find a giver" />
      <label className="fn-field">
        <span>Name</span>
        <input type="search" value={q} placeholder="Search this year’s gifts" autoComplete="off"
          onChange={e => { setQ(e.target.value); setPicked(null); }} />
      </label>
      {!needle ? (
        <p className="fn-empty">Type a name to see what they gave in {year}.</p>
      ) : givers.length === 0 ? (
        <p className="fn-empty">No gifts in {year} from anyone named “{q.trim()}”.</p>
      ) : (
        <ul className="fg-found">
          {givers.slice(0, SHOW_GIVERS).map(p => {
            const isOpen = one || picked === p.key;
            return (
              <li key={p.key} className={isOpen ? 'fg-open' : ''}>
                <button type="button" className="fg-found-head" aria-expanded={isOpen} onClick={() => setPicked(isOpen ? null : p.key)}>
                  <span className="fg-found-name">
                    <span>{p.name}</span>
                    <span className="fg-sub">{plural(p.gifts.length, 'gift')}</span>
                  </span>
                  <b>{money(p.total)}</b>
                  {!one && <Icon d={P.chevron} size={16} />}
                </button>
                {isOpen && (
                  <ul className="fg-found-gifts">
                    {p.gifts.map(g => (
                      <li key={g.id}>
                        <span className="fg-found-day">{fmtDay(g.date, { month: 'short', day: 'numeric' })}</span>
                        <span className="fg-found-what">{fundName(g.fund_id)} <span className="fg-sub">{methodText(g)}</span></span>
                        <b>{money(g.amount)}</b>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
          {givers.length > SHOW_GIVERS && (
            <li className="fg-more">And {plural(givers.length - SHOW_GIVERS, 'more giver')}. Type more of the name.</li>
          )}
        </ul>
      )}
    </section>
  );
}
