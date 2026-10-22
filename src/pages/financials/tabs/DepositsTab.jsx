import { useEffect, useState } from 'react';
import { P, Icon } from '../../../lib/icons';
import { confirmDialog, alertDialog } from '../../../lib/dialog';
import { flashSaved } from '../../../lib/flash';
import { useCountUp } from '../../../lib/useCountUp';
import DocPreviewModal from '../../../components/DocPreviewModal';
import { docShell, esc, C, FONT, metric, h2 } from '../../../lib/docTheme';
import {
  cents, money, moneyShort, sum, today, fmtDay, yearRange,
  fetchDeposits, fetchBatches, fetchGifts, fetchDepositDinners, fetchDinnerMoney, createDeposit, deleteDeposit,
} from '../../../lib/financials';
import './DepositsTab.css';

/*
 * Deposits: trips to the bank, the way Realm keeps them. Only cash and checks
 * go to the bank — from closed giving batches, the cash and check gifts; from
 * the iPad dinner check-in, each night's cash and checks. Card and online
 * gifts and dinner card payments go through the card processor instead.
 *
 * Ready to deposit: every closed batch not yet in a deposit, and every dinner
 * night with cash or checks not yet in one, all ticked; untick what is not
 * going today, fill in the date and the account, and Make deposit. Below, the
 * year's deposits, each opening to show what it carried, with a printed
 * summary for the counters to sign, and Delete, which sends its batches and
 * nights back to Ready to deposit.
 */

const LONG = { month: 'long', day: 'numeric', year: 'numeric' };
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const byDate = (a, b) => String(a.date).localeCompare(String(b.date)) || String(a.name).localeCompare(String(b.name));

async function loadAll() {
  try {
    const [deps, batches, gifts, links, dinner] = await Promise.all([
      fetchDeposits(), fetchBatches(), fetchGifts(), fetchDepositDinners(),
      /* The dinner money is read on its own terms: if it fails, giving can still be deposited. */
      fetchDinnerMoney().catch(e => ({ nights: [], missing: false, error: e })),
    ]);
    const err = deps.error || batches.error || gifts.error || links.error;
    /* No dinner check-in set up yet is not a problem here: just no nights.
       Whatever nights were read are still used (a missing prepaid log does
       not hide the check-ins). */
    const dinnerErr = dinner?.missing ? null : dinner?.error;
    return {
      deposits: deps.rows, batches: batches.rows, gifts: gifts.rows, links: links.rows,
      nights: dinner?.nights || [],
      missing: deps.missing || batches.missing || gifts.missing || links.missing,
      error: err?.message || (err ? String(err) : ''),
      dinnerError: dinnerErr?.message || (dinnerErr ? String(dinnerErr) : ''),
    };
  } catch (e) {
    return { deposits: [], batches: [], gifts: [], links: [], nights: [], missing: false, error: e?.message || 'Could not load deposits.', dinnerError: '' };
  }
}

/* Everything the tab shows, worked out from what was read. Safe on nothing. */
function derive(data, year) {
  const deposits = data?.deposits || [];
  const batches = data?.batches || [];
  const gifts = data?.gifts || [];
  const links = data?.links || [];
  const nights = data?.nights || [];

  const giftsByBatch = new Map();
  for (const g of gifts) {
    if (!g.batch_id) continue;
    if (!giftsByBatch.has(g.batch_id)) giftsByBatch.set(g.batch_id, []);
    giftsByBatch.get(g.batch_id).push(g);
  }
  const nightByDate = new Map(nights.map(n => [n.night, n]));

  const batchItem = b => {
    const list = giftsByBatch.get(b.id) || [];
    const cashGifts = list.filter(g => g.method === 'cash');
    const checkGifts = list.filter(g => g.method === 'check');
    return {
      key: `b:${b.id}`, kind: 'batch', id: b.id, date: b.date, name: b.name || 'Giving batch',
      detail: `Batch · ${plural(list.length, 'gift', 'gifts')}`,
      cash: sum(cashGifts), checks: sum(checkGifts),
      checkList: checkGifts.map(g => ({ name: g.giver_name || 'No name', number: g.check_number || '', amount: cents(g.amount) })),
    };
  };
  const nightItem = n => ({
    key: `n:${n.night}`, kind: 'night', night: n.night, date: n.night, name: n.label || 'Dinner',
    detail: `Dinner night · ${plural(n.plates || 0, 'plate', 'plates')}`,
    cash: cents(n.cash), checks: cents(n.check), checkList: [],
  });
  const linkItem = l => {
    const n = nightByDate.get(l.night);
    return {
      key: `n:${l.night}`, kind: 'night', night: l.night, date: l.night, name: n?.label || 'Dinner',
      detail: 'Dinner night', cash: cents(l.cash), checks: cents(l.checks), checkList: [],
    };
  };

  const linked = new Set(links.map(l => l.night));
  const readyBatches = batches.filter(b => b.closed && !b.deposit_id).map(batchItem).sort(byDate);
  const readyNights = nights
    .filter(n => !linked.has(n.night) && cents(Number(n.cash || 0) + Number(n.check || 0)) > 0)
    .map(nightItem).sort(byDate);
  const ready = [...readyBatches, ...readyNights];
  const openBatches = batches.filter(b => !b.closed).length;

  const { from, to } = yearRange(year);
  const rows = deposits.filter(d => d.date >= from && d.date <= to).map(d => {
    const inB = batches.filter(b => b.deposit_id === d.id).map(batchItem).sort(byDate);
    const inN = links.filter(l => l.deposit_id === d.id).map(linkItem).sort(byDate);
    const items = [...inB, ...inN];
    const cash = sum(items, i => i.cash);
    const checks = sum(items, i => i.checks);
    return { ...d, items, batchCount: inB.length, nightCount: inN.length, cash, checks, total: cents(cash + checks) };
  });

  const accounts = [...new Set(deposits.map(d => String(d.account || '').trim()).filter(Boolean))];
  return {
    ready, openBatches, rows, accounts,
    readyBatchCount: readyBatches.length, readyNightCount: readyNights.length,
    lastAccount: accounts[0] || '',
    last: rows[0] || null,   // the year's latest, beside the year's count
    readyTotal: sum(ready, i => i.cash + i.checks),
    yearCash: sum(rows, r => r.cash),
    yearChecks: sum(rows, r => r.checks),
    yearTotal: sum(rows, r => r.total),
  };
}

const carried = d => [
  d.batchCount ? plural(d.batchCount, 'batch', 'batches') : '',
  d.nightCount ? plural(d.nightCount, 'dinner night', 'dinner nights') : '',
].filter(Boolean).join(' · ') || 'Nothing';

/* ── The printed summary ── */
function depositDoc(d) {
  const cell = `padding:7px 8px;border-bottom:1px solid ${C.line};font-family:${FONT};font-size:9.5pt;color:${C.ink};vertical-align:top;`;
  const head = `padding:6px 8px;border-bottom:1px solid ${C.rule};font-family:${FONT};font-size:7.5pt;font-weight:700;text-transform:uppercase;letter-spacing:0.5px;color:${C.mute};text-align:left;`;
  const num = 'text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums;';
  const foot = `padding:8px;border-top:2px solid ${C.rule};font-family:${FONT};font-size:9.5pt;font-weight:700;color:${C.ink};`;
  const tbl = inner => `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;">${inner}</table>`;
  const block = (title, inner) => `<tr><td style="padding-top:18px;">${h2(title)}${inner}</td></tr>`;

  const itemTable = list => tbl(
    `<tr><th style="${head}width:96px;">Date</th><th style="${head}">Name</th><th style="${head}${num}width:96px;">Cash</th><th style="${head}${num}width:96px;">Checks</th><th style="${head}${num}width:104px;">Total</th></tr>`
    + list.map(i => `<tr><td style="${cell}">${esc(fmtDay(i.date))}</td><td style="${cell}">${esc(i.name)}</td>`
      + `<td style="${cell}${num}">${money(i.cash)}</td><td style="${cell}${num}">${money(i.checks)}</td><td style="${cell}${num}">${money(i.cash + i.checks)}</td></tr>`).join('')
    + `<tr><td style="${foot}" colspan="2">Subtotal</td><td style="${foot}${num}">${money(sum(list, i => i.cash))}</td>`
    + `<td style="${foot}${num}">${money(sum(list, i => i.checks))}</td><td style="${foot}${num}">${money(sum(list, i => i.cash + i.checks))}</td></tr>`,
  );

  const batches = d.items.filter(i => i.kind === 'batch');
  const nights = d.items.filter(i => i.kind === 'night');

  /* Each check, so the slip can be filled in: the givers' from the batches, and each night's checks together. */
  const checks = [
    ...batches.flatMap(b => b.checkList.map(c => ({ ...c, from: b.name }))),
    ...nights.filter(n => n.checks > 0).map(n => ({ name: `${n.name}, ${fmtDay(n.date)}`, number: '', amount: n.checks, from: 'Dinner night' })),
  ];
  const checkTable = tbl(
    `<tr><th style="${head}">From</th><th style="${head}">Batch or night</th><th style="${head}width:96px;">Check no.</th><th style="${head}${num}width:104px;">Amount</th></tr>`
    + checks.map(c => `<tr><td style="${cell}">${esc(c.name)}</td><td style="${cell}color:${C.mute};">${esc(c.from)}</td><td style="${cell}">${esc(c.number)}</td><td style="${cell}${num}">${money(c.amount)}</td></tr>`).join('')
    + `<tr><td style="${foot}" colspan="3">${checks.length} ${checks.length === 1 ? 'check' : 'checks'}</td><td style="${foot}${num}">${money(d.checks)}</td></tr>`,
  );

  const totals = tbl(`<tr><td></td><td width="280">${tbl(
    [['Cash', d.cash], ['Checks', d.checks]].map(([label, n]) => `<tr><td style="${cell}">${label}</td><td style="${cell}${num}">${money(n)}</td></tr>`).join('')
    + `<tr><td style="${foot}font-size:11pt;">Total deposit</td><td style="${foot}${num}font-size:11pt;">${money(d.total)}</td></tr>`,
  )}</td></tr>`);

  const sign = label => `<td width="48%" style="padding-top:36px;"><div style="border-top:1px solid #111;padding-top:5px;font-family:${FONT};font-size:8pt;color:${C.mute};">${label}</div></td>`;
  const signatures = `<tr><td style="padding-top:14px;">${tbl(
    `<tr>${sign('Counter’s signature')}<td width="4%"></td>${sign('Date')}</tr>`
    + `<tr>${sign('Second counter’s signature')}<td width="4%"></td>${sign('Date')}</tr>`,
  )}</td></tr>`;

  return docShell({
    docTitle: `Deposit ${esc(d.date)}`,
    heading: 'Bank deposit',
    subheading: esc([fmtDay(d.date, LONG), d.account].filter(Boolean).join(' · ')),
    today: esc(fmtDay(today(), LONG)),
    metricsRow: metric(money(d.cash), 'Cash') + metric(money(d.checks), 'Checks') + metric(money(d.total), 'Total')
      + metric(d.items.length, d.items.length === 1 ? 'Batch or night' : 'Batches and nights'),
    body: (batches.length ? block('Giving batches', itemTable(batches)) : '')
      + (nights.length ? block('Dinner nights', itemTable(nights)) : '')
      + (checks.length ? block('Checks', checkTable) : '')
      + `<tr><td style="padding-top:18px;">${totals}</td></tr>`
      + (d.note ? `<tr><td style="padding-top:12px;font-family:${FONT};font-size:9.5pt;color:${C.ink};"><b>Note:</b> ${esc(d.note)}</td></tr>` : '')
      + signatures,
  });
}

export default function DepositsTab({ year }) {
  const [data, setData] = useState(null);
  const [skip, setSkip] = useState(() => new Set());   // what is unticked; everything else goes
  const [date, setDate] = useState(today());
  const [account, setAccount] = useState(null);       // null until typed: the last account used
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [openId, setOpenId] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [printing, setPrinting] = useState(null);

  const reload = () => loadAll().then(setData);
  useEffect(() => {
    let live = true;
    loadAll().then(r => { if (live) setData(r); });
    return () => { live = false; };
  }, []);

  const v = derive(data, year);
  const picked = v.ready.filter(i => !skip.has(i.key));
  const pickedCash = sum(picked, i => i.cash);
  const pickedChecks = sum(picked, i => i.checks);
  const accountValue = account ?? v.lastAccount;

  const readyShown = useCountUp(Math.round(v.readyTotal));
  const yearShown = useCountUp(Math.round(v.yearTotal));
  const countShown = useCountUp(v.rows.length);

  if (!data) return <div className="fn-card fn-loading"><span className="fn-spin" />Loading deposits…</div>;
  if (data.missing) {
    return (
      <div className="fn-card">
        <h2 className="fn-card-title">Set up <em>deposits</em></h2>
        <p className="fn-empty">An admin needs to run supabase/financials.sql once. Then trips to the bank are kept here.</p>
      </div>
    );
  }

  const toggle = key => setSkip(s => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  const allPicked = v.ready.length > 0 && picked.length === v.ready.length;
  const toggleAll = () => setSkip(allPicked ? new Set(v.ready.map(i => i.key)) : new Set());

  async function makeDeposit() {
    if (saving) return;
    if (!date) return setFormError('Pick the day of the deposit.');
    if (!picked.length) return setFormError('Tick at least one batch or dinner night.');
    setSaving(true); setFormError('');
    try {
      const { error } = await createDeposit({
        date, account: accountValue, note,
        batchIds: picked.filter(i => i.kind === 'batch').map(i => i.id),
        nights: picked.filter(i => i.kind === 'night').map(i => ({ night: i.night, cash: i.cash, checks: i.checks })),
      });
      if (error) { setFormError(error.message || 'The deposit was not saved.'); return; }
      /* A deposit dated in another year is listed under that year. */
      flashSaved(String(date).slice(0, 4) === String(year) ? 'Deposit made' : `Deposit made, under ${String(date).slice(0, 4)}`);
      setNote(''); setSkip(new Set()); setDate(today()); setAccount(null);
      await reload();
    } catch (e) {
      setFormError(e?.message || 'The deposit was not saved.');
    } finally {
      setSaving(false);
    }
  }

  async function remove(d) {
    const ok = await confirmDialog({
      title: 'Delete this deposit?',
      message: 'Its batches and nights go back to Ready to deposit.',
      confirmLabel: 'Delete', danger: true,
    });
    if (!ok) return;
    setBusyId(d.id);
    try {
      const { error } = await deleteDeposit(d.id);
      if (error) { await alertDialog({ title: 'Not deleted', message: error.message }); return; }
      flashSaved('Deposit deleted');
      if (openId === d.id) setOpenId(null);
      await reload();
    } catch (e) {
      await alertDialog({ title: 'Not deleted', message: e?.message || 'The deposit was not deleted.' });
    } finally {
      setBusyId(null);
    }
  }

  function print(d) {
    setPrinting({ html: depositDoc(d), filename: `deposit-${d.date}`, title: `Deposit, ${fmtDay(d.date)}` });
  }

  const openLine = v.openBatches > 0 && (v.openBatches === 1
    ? '1 batch is still open. Close it under Giving to deposit it.'
    : `${v.openBatches} batches are still open. Close them under Giving to deposit them.`);

  return (
    <>
      {data.error && <div className="fn-card fdp-alert" role="alert">Some of this could not be read: {data.error}</div>}

      <div className="fn-tiles">
        <div className="fn-tile navy" style={{ '--i': 0 }}>
          <span className="fn-tile-label">Ready to deposit</span>
          <span className="fn-tile-value">{moneyShort(readyShown)}</span>
          <span className="fn-tile-sub">{v.ready.length ? carried({ batchCount: v.readyBatchCount, nightCount: v.readyNightCount }) : 'Nothing waiting'}</span>
        </div>
        <div className="fn-tile green" style={{ '--i': 1 }}>
          <span className="fn-tile-label">Deposited in {year}</span>
          <span className="fn-tile-value">{moneyShort(yearShown)}</span>
          <span className="fn-tile-sub">{money(v.yearCash)} cash · {money(v.yearChecks)} checks</span>
        </div>
        <div className="fn-tile white" style={{ '--i': 2 }}>
          <span className="fn-tile-label">Trips to the bank in {year}</span>
          <span className="fn-tile-value">{countShown}</span>
          <span className="fn-tile-sub">{v.last ? `Last on ${fmtDay(v.last.date)}` : `None in ${year} yet`}</span>
        </div>
      </div>

      <div className={v.ready.length ? 'fn-grid' : 'fn-col'}>
        <div className="fn-card">
          <div className="fn-card-head">
            <h2 className="fn-card-title">Ready to <em>deposit</em></h2>
          </div>
          <p className="fn-card-sub">Only cash and checks go to the bank. Card and online gifts, and dinner card payments, go through the card processor.</p>
          {openLine && <p className="fdp-warn">{openLine}</p>}
          {data.dinnerError && <p className="fdp-warn">Dinner nights could not be read: {data.dinnerError}</p>}

          {v.ready.length === 0 ? (
            <p className="fn-empty">Nothing is waiting to go to the bank. Closed batches, and dinner nights with cash or checks, show up here.</p>
          ) : (
            <div className="fn-table-wrap">
              <table className="fn-table fdp-ready">
                <thead>
                  <tr>
                    <th className="fdp-check-col">
                      <input type="checkbox" className="fdp-check" checked={allPicked} onChange={toggleAll} aria-label="Tick all" />
                    </th>
                    <th>Date</th>
                    <th>Batch or night</th>
                    <th className="num">Cash</th>
                    <th className="num">Checks</th>
                  </tr>
                </thead>
                <tbody>
                  {v.ready.map(i => {
                    const on = !skip.has(i.key);
                    return (
                      <tr key={i.key} className={`fdp-pick${on ? '' : ' off'}`} onClick={() => toggle(i.key)}>
                        <td className="fdp-check-col">
                          <input type="checkbox" className="fdp-check" checked={on} onChange={() => toggle(i.key)}
                            onClick={e => e.stopPropagation()} aria-label={`Deposit ${i.name}, ${fmtDay(i.date)}`} />
                        </td>
                        <td className="fdp-date">{fmtDay(i.date)}</td>
                        <td>
                          <span className="fdp-name">
                            <b>{i.name}</b>
                            <span>{i.detail}</span>
                          </span>
                        </td>
                        <td className="num">{money(i.cash)}</td>
                        <td className="num">{money(i.checks)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {v.ready.length > 0 && (
          <div className="fn-card fdp-form">
            <div className="fn-card-head"><h2 className="fn-card-title">New <em>deposit</em></h2></div>
            <label className="fn-field">
              <span>Date</span>
              <input type="date" value={date} onChange={e => { setDate(e.target.value); setFormError(''); }} />
            </label>
            <label className="fn-field">
              <span>Bank account</span>
              <input value={accountValue} onChange={e => setAccount(e.target.value)} list="fdp-accounts" maxLength={80} placeholder="Checking" />
              <datalist id="fdp-accounts">
                {v.accounts.map(a => <option key={a} value={a} />)}
              </datalist>
            </label>
            <label className="fn-field">
              <span>Note</span>
              <input value={note} onChange={e => setNote(e.target.value)} maxLength={200} placeholder="Who took it, the slip number" />
            </label>

            <div className="fdp-sum">
              <div className="fdp-sum-row"><span>Cash</span><b>{money(pickedCash)}</b></div>
              <div className="fdp-sum-row"><span>Checks</span><b>{money(pickedChecks)}</b></div>
              <div className="fdp-sum-row total"><span>Total</span><b>{money(pickedCash + pickedChecks)}</b></div>
              <p className="fdp-sum-note">{picked.length} of {v.ready.length} ticked</p>
            </div>

            {formError && <p className="fdp-error" role="alert">{formError}</p>}
            <button type="button" className="fn-btn blue fdp-go" onClick={makeDeposit} disabled={saving || !picked.length}>
              <Icon d={P.check} size={16} />
              {saving ? 'Saving…' : 'Make deposit'}
            </button>
          </div>
        )}
      </div>

      <div className="fn-card">
        <div className="fn-card-head">
          <h2 className="fn-card-title">{year} <em>deposits</em></h2>
        </div>
        {v.rows.length === 0 ? (
          <p className="fn-empty">No deposits in {year} yet. Make one above when the money goes to the bank.</p>
        ) : (
          <div className="fn-table-wrap">
            <table className="fn-table fdp-list">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Account</th>
                  <th>Carried</th>
                  <th className="num">Cash</th>
                  <th className="num">Checks</th>
                  <th className="num">Total</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {v.rows.map(d => {
                  const open = openId === d.id;
                  const busy = busyId === d.id;
                  return [
                    <tr key={d.id} className={`fdp-dep${open ? ' open' : ''}`} onClick={() => setOpenId(open ? null : d.id)}>
                      <td>
                        <button type="button" className="fdp-toggle" aria-expanded={open}
                          aria-label={`${open ? 'Hide' : 'Show'} what the ${fmtDay(d.date)} deposit carried`}
                          onClick={e => { e.stopPropagation(); setOpenId(open ? null : d.id); }}>
                          <Icon d={P.chevron} size={18} />
                          <span>{fmtDay(d.date)}</span>
                        </button>
                      </td>
                      <td className={d.account ? '' : 'muted'}>{d.account || 'No account'}</td>
                      <td className="muted">{carried(d)}</td>
                      <td className="num">{money(d.cash)}</td>
                      <td className="num">{money(d.checks)}</td>
                      <td className="num fdp-total">{money(d.total)}</td>
                      <td className="fdp-actions" onClick={e => e.stopPropagation()}>
                        <button type="button" className="fn-icon-btn" onClick={() => print(d)} disabled={busy}
                          aria-label={`Print the ${fmtDay(d.date)} deposit`}>
                          <Icon d={P.print} size={18} />
                        </button>
                        <button type="button" className="fn-icon-btn danger" onClick={() => remove(d)} disabled={busy}
                          aria-label={`Delete the ${fmtDay(d.date)} deposit`}>
                          <Icon d={P.trash} size={18} />
                        </button>
                      </td>
                    </tr>,
                    open && (
                      <tr key={`${d.id}-items`} className="fdp-items-row">
                        <td colSpan={7}>
                          <div className="fdp-items">
                            {d.items.length === 0 ? (
                              <p className="fdp-items-empty">Nothing is in this deposit any more.</p>
                            ) : d.items.map(i => (
                              <div className="fdp-item" key={i.key}>
                                <span className="fdp-name">
                                  <b>{i.name}</b>
                                  <span>{i.kind === 'batch' ? 'Batch' : 'Dinner night'} · {fmtDay(i.date)}</span>
                                </span>
                                <span className="fdp-item-num"><span>Cash</span>{money(i.cash)}</span>
                                <span className="fdp-item-num"><span>Checks</span>{money(i.checks)}</span>
                              </div>
                            ))}
                            {d.note && <p className="fdp-note">{d.note}</p>}
                          </div>
                        </td>
                      </tr>
                    ),
                  ];
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={3}>{plural(v.rows.length, 'deposit', 'deposits')}</td>
                  <td className="num">{money(v.yearCash)}</td>
                  <td className="num">{money(v.yearChecks)}</td>
                  <td className="num">{money(v.yearTotal)}</td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>

      {printing && (
        <DocPreviewModal html={printing.html} filename={printing.filename} title={printing.title} onClose={() => setPrinting(null)} />
      )}
    </>
  );
}
