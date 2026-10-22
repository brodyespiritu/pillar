import { Fragment, useEffect, useMemo, useState } from 'react';
import { P, Icon } from '../../../lib/icons';
import { useCountUp } from '../../../lib/useCountUp';
import DocPreviewModal from '../../../components/DocPreviewModal';
import { docShell, esc, C, FONT, metric } from '../../../lib/docTheme';
import { DINNER_METHODS, cents, money, moneyShort, sum, today, fmtDay, yearRange, fetchDinnerMoney } from '../../../lib/financials';
import './DinnerTab.css';

/*
 * Financials > Dinner: the money from the Wednesday dinner check-in on the
 * iPad, for the year picked in the page header. Each plate is $5, and a family
 * pays $20 at most; paying over what is due is kept on their account as credit
 * (user, 2026-10-22). Taken at the table is new money (cash, card, check);
 * what came off prepaid balances was counted when the prepaid money was bought.
 *
 * Read only: check-ins are made on the iPad, and prepaid money is added under
 * a person's Financial tab in the Directory.
 */

const HELD_SHOWN = 8;
const EMPTY = { nights: [], checkins: [], prepaidLog: [], prepaidPeople: [], prepaidBought: 0, prepaidOwed: 0 };

const nightDay = iso => fmtDay(iso, { weekday: 'short', month: 'short', day: 'numeric' });
const longDay = iso => fmtDay(iso, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
/* A log line's day where the computer is (as a person's Financial tab shows it), not the UTC day of its timestamp. */
const loggedDay = ts => { const d = new Date(ts || ''); return Number.isNaN(d.getTime()) ? '' : fmtDay(today(d)); };
const platesWord = n => (n === 1 ? 'plate' : 'plates');
const peopleWord = n => (n === 1 ? 'person' : 'people');

/* "$15.00 card + $5.00 from prepaid" */
const howPaid = c => (c.payments || [])
  .filter(p => Number(p.amount) > 0)
  .map(p => `${money(p.amount)} ${p.method === 'prepaid' ? 'from prepaid' : String(DINNER_METHODS[p.method] || p.method || '').toLowerCase()}`)
  .join(' + ') || 'Nothing paid';

/* One check-in's credit given and anything left unpaid, the way fetchDinnerMoney counts a night. */
function checkinMoney(c) {
  const paid = sum(c.payments || []);
  const due = Number(c.due || 0);
  return { credit: cents(Number(c.credit || 0)), unpaid: cents(Math.max(0, due - paid)) };
}

const byName = (a, b) => String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base' });

/* ── The printed year: the nights table, as the Dinner sheets print ── */
function buildPrint({ year, nights, totals, showCredit, showUnpaid, prepaidBought }) {
  const cell = `padding:7px 8px;border-bottom:1px solid ${C.line};font-family:${FONT};font-size:9pt;color:${C.ink};vertical-align:top;`;
  const num = `${cell}text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums;`;
  const head = `${cell}background:${C.gray};font-size:7.5pt;font-weight:700;text-transform:uppercase;letter-spacing:0.5px;border-bottom:1px solid ${C.rule};`;
  const foot = `border-top:2px solid #111;font-weight:700;`;
  const heads = [['Night'], ['People', 1], ['Plates', 1], ['Walk-ins', 1], ['Cash', 1], ['Card', 1], ['Check', 1], ['From prepaid', 1], ['Taken', 1],
    ...(showCredit ? [['Credit', 1]] : []), ...(showUnpaid ? [['Unpaid', 1]] : [])];
  const plates = (p, g) => `${p}${g ? `<span style="color:${C.mute};font-weight:400;"> · ${g} to go</span>` : ''}`;
  const row = (n, style = '') => [
    `<td style="${num}${style}">${n.people}</td>`,
    `<td style="${num}${style}">${plates(n.plates, n.toGo)}</td>`,
    `<td style="${num}${style}">${n.walkIns}</td>`,
    `<td style="${num}${style}">${money(n.cash)}</td>`,
    `<td style="${num}${style}">${money(n.card)}</td>`,
    `<td style="${num}${style}">${money(n.check)}</td>`,
    `<td style="${num}${style}">${money(n.prepaid)}</td>`,
    `<td style="${num}${style}font-weight:700;">${money(n.taken)}</td>`,
    showCredit ? `<td style="${num}${style}">${money(n.credit)}</td>` : '',
    showUnpaid ? `<td style="${num}${style}">${money(n.unpaid)}</td>` : '',
  ].join('');
  const body = nights.map(n => `<tr><td style="${cell}"><b>${esc(nightDay(n.night))}</b>${n.label
    ? `<div style="color:${C.mute};font-size:8pt;margin-top:2px;">${esc(n.label)}</div>` : ''}</td>${row(n)}</tr>`).join('');
  const table = `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;">
    <thead><tr>${heads.map(([t, right]) => `<th style="${head}text-align:${right ? 'right' : 'left'};">${t}</th>`).join('')}</tr></thead>
    <tbody>${body}</tbody>
    <tfoot><tr><td style="${cell}${foot}">${nights.length} ${nights.length === 1 ? 'night' : 'nights'}</td>${row(totals, foot)}</tr></tfoot>
  </table>`;
  return docShell({
    docTitle: `Dinner money ${year}`,
    heading: 'Dinner money',
    subheading: String(year),
    today: new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }),
    metricsRow: metric(esc(moneyShort(totals.taken)), 'Taken at the table')
      + metric(totals.plates, 'Plates')
      + metric(nights.length, nights.length === 1 ? 'Night' : 'Nights')
      + metric(esc(moneyShort(prepaidBought)), 'Prepaid bought'),
    body: `<tr><td style="padding-top:16px;">${table}</td></tr>`,
  });
}

export default function DinnerTab({ year }) {
  const [state, setState] = useState({ year: null, data: null });
  const [tries, setTries] = useState(0);
  const [open, setOpen] = useState(() => new Set());
  const [showAllHeld, setShowAllHeld] = useState(false);
  const [printing, setPrinting] = useState(false);

  useEffect(() => {
    let live = true;
    fetchDinnerMoney(yearRange(year))
      .then(d => { if (live) setState({ year, data: d }); })
      .catch(e => { if (live) setState({ year, data: { ...EMPTY, error: e } }); });
    return () => { live = false; };
  }, [year, tries]);

  const loading = state.year !== year || !state.data;
  const data = loading ? EMPTY : state.data;

  const view = useMemo(() => {
    const nights = [...(data.nights || [])].sort((a, b) => String(b.night).localeCompare(String(a.night)));
    const add = f => cents(nights.reduce((n, x) => n + Number(x[f] || 0), 0));
    const totals = {
      people: add('people'), plates: add('plates'), toGo: add('toGo'), walkIns: add('walkIns'),
      cash: add('cash'), card: add('card'), check: add('check'), prepaid: add('prepaid'),
      taken: add('taken'), credit: add('credit'), unpaid: add('unpaid'),
    };
    const byNight = new Map();
    for (const c of data.checkins || []) {
      if (!byNight.has(c.night)) byNight.set(c.night, []);
      byNight.get(c.night).push(c);
    }
    for (const list of byNight.values()) list.sort(byName);
    const held = [...(data.prepaidPeople || [])]
      .filter(p => Number(p.dinner_prepaid) > 0)
      .sort((a, b) => Number(b.dinner_prepaid) - Number(a.dinner_prepaid) || byName(a, b));
    const bought = (data.prepaidLog || []).filter(l => Number(l.amount) > 0 && !l.checkin_id);
    return { nights, totals, byNight, held, bought };
  }, [data]);

  const { nights, totals, byNight, held, bought } = view;
  const owed = Number(data.prepaidOwed || 0);
  const prepaidBought = Number(data.prepaidBought || 0);

  /* Hooks first: the tiles' animated figures. */
  const takenShown = useCountUp(totals.taken);
  const platesShown = useCountUp(totals.plates);
  const boughtShown = useCountUp(prepaidBought);
  const owedShown = useCountUp(owed);

  const showCredit = totals.credit > 0;
  const showUnpaid = totals.unpaid > 0;
  const cols = 9 + (showCredit ? 1 : 0) + (showUnpaid ? 1 : 0);

  const toggle = night => setOpen(s => {
    const next = new Set(s);
    if (next.has(night)) next.delete(night); else next.add(night);
    return next;
  });

  if (loading) {
    return <div className="fn-card fn-loading"><span className="fn-spin" />Loading dinner money…</div>;
  }
  if (data.missing) {
    return (
      <div className="fn-card fn-setup">
        <h2 className="fn-card-title">Set up <em>dinner</em></h2>
        <p>Dinner money shows here once an admin runs supabase/dinner-checkin.sql and nights are checked in on the iPad.</p>
      </div>
    );
  }
  if (data.error) {
    return (
      <div className="fn-card fn-setup">
        <h2 className="fn-card-title">Could not load <em>dinner</em></h2>
        <p role="alert">{data.error.message || 'Something went wrong reading the dinner check-ins.'}</p>
        <div className="fn-tools">
          <button type="button" className="fn-btn ghost" onClick={() => { setState({ year: null, data: null }); setTries(t => t + 1); }}>
            <Icon d={P.repeat} size={16} />Try again
          </button>
        </div>
      </div>
    );
  }

  const money0 = v => <td className={`num${Number(v) ? '' : ' muted'}`}>{money(v)}</td>;
  const heldList = showAllHeld ? held : held.slice(0, HELD_SHOWN);
  const boughtTotal = sum(bought);

  return (
    <>
      <div className="fn-tiles fd-tiles">
        <div className="fn-tile navy" style={{ '--i': 0 }}>
          <span className="fn-tile-label">Taken at the table in {year}</span>
          <span className="fn-tile-value">{moneyShort(takenShown)}</span>
          <span className="fn-tile-sub">Cash {moneyShort(totals.cash)} · Card {moneyShort(totals.card)} · Check {moneyShort(totals.check)}</span>
        </div>
        <div className="fn-tile soft" style={{ '--i': 1 }}>
          <span className="fn-tile-label">Plates served</span>
          <span className="fn-tile-value">{Math.round(platesShown).toLocaleString('en-US')}</span>
          <span className="fn-tile-sub">
            {nights.length} {nights.length === 1 ? 'night' : 'nights'}{totals.toGo > 0 ? ` · ${totals.toGo} to go` : ''}
          </span>
        </div>
        <div className="fn-tile green" style={{ '--i': 2 }}>
          <span className="fn-tile-label">Prepaid bought</span>
          <span className="fn-tile-value">{moneyShort(boughtShown)}</span>
          <span className="fn-tile-sub">Paid ahead by check, added by an admin</span>
        </div>
        <div className="fn-tile" style={{ '--i': 3 }}>
          <span className="fn-tile-label">Held for people</span>
          <span className="fn-tile-value">{moneyShort(owedShown)}</span>
          <span className="fn-tile-sub">{held.length} {peopleWord(held.length)} · prepaid and credit not used yet</span>
        </div>
      </div>

      <div className="fn-grid fd-grid">
        <div className="fn-col">
          <div className="fn-card">
            <div className="fn-card-head">
              <h2 className="fn-card-title">Dinner <em>nights</em></h2>
              <div className="fn-tools">
                <button type="button" className="fn-btn ghost" onClick={() => setPrinting(true)} disabled={!nights.length}>
                  <Icon d={P.print} size={16} />Print
                </button>
              </div>
            </div>
            <p className="fn-card-sub">$5 a plate, $20 at most a family. Tap a night to see who came.</p>

            {nights.length === 0 ? (
              <p className="fn-empty">No dinner nights were checked in on the iPad in {year}.</p>
            ) : (
              <div className="fn-table-wrap">
                <table className="fn-table fd-table">
                  <thead>
                    <tr>
                      <th>Night</th>
                      <th className="num">People</th>
                      <th className="num">Plates</th>
                      <th className="num">Walk-ins</th>
                      <th className="num">Cash</th>
                      <th className="num">Card</th>
                      <th className="num">Check</th>
                      <th className="num fd-th-wrap">From prepaid</th>
                      <th className="num">Taken</th>
                      {showCredit && <th className="num">Credit</th>}
                      {showUnpaid && <th className="num">Unpaid</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {nights.map(n => {
                      const isOpen = open.has(n.night);
                      const people = byNight.get(n.night) || [];
                      return (
                        <Fragment key={n.night}>
                          <tr className={`fd-night${isOpen ? ' fd-open' : ''}`} onClick={() => toggle(n.night)}>
                            <td>
                              <button type="button" className="fd-toggle" aria-expanded={isOpen}
                                aria-label={`${longDay(n.night)}, ${isOpen ? 'hide' : 'show'} who came`}>
                                <span className="fd-caret"><Icon d={P.chevR} size={18} /></span>
                                <span className="fd-day">
                                  <span>{nightDay(n.night)}</span>
                                  {n.label && <span className="fd-label">{n.label}</span>}
                                </span>
                              </button>
                            </td>
                            <td className="num">{n.people}</td>
                            <td className="num">{n.plates}{n.toGo > 0 && <span className="muted"> · {n.toGo} to go</span>}</td>
                            <td className={`num${n.walkIns ? '' : ' muted'}`}>{n.walkIns}</td>
                            {money0(n.cash)}
                            {money0(n.card)}
                            {money0(n.check)}
                            {money0(n.prepaid)}
                            <td className="num fd-strong">{money(n.taken)}</td>
                            {showCredit && money0(n.credit)}
                            {showUnpaid && (
                              <td className={`num${n.unpaid ? ' fd-unpaid' : ' muted'}`}>{money(n.unpaid)}</td>
                            )}
                          </tr>
                          {isOpen && (
                            <tr className="fd-detail">
                              <td colSpan={cols}>
                                {people.length === 0 ? (
                                  <p className="fd-none">No check-ins were found for this night.</p>
                                ) : (
                                  <ul className="fd-people">
                                    {people.map(c => {
                                      const { credit, unpaid } = checkinMoney(c);
                                      return (
                                        <li key={c.id || `${c.night}-${c.name}`}>
                                          <span className="fd-who">
                                            <b>{c.name || 'No name'}</b>
                                            <span className="fd-sub">
                                              {c.plates} {platesWord(c.plates)}
                                              {c.to_go > 0 ? ` · ${c.to_go} to go` : ''}
                                              {c.reserved == null ? ' · Walk-in' : ''}
                                            </span>
                                          </span>
                                          <span className="fd-paid">{howPaid(c)}</span>
                                          <span className="fd-flags">
                                            {credit > 0 && <span className="fn-chip green">{money(credit)} credit</span>}
                                            {unpaid > 0 && <span className="fn-chip amber">{money(unpaid)} unpaid</span>}
                                          </span>
                                        </li>
                                      );
                                    })}
                                  </ul>
                                )}
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td>{nights.length} {nights.length === 1 ? 'night' : 'nights'}</td>
                      <td className="num">{totals.people}</td>
                      <td className="num">{totals.plates}{totals.toGo > 0 && <span className="muted"> · {totals.toGo} to go</span>}</td>
                      <td className="num">{totals.walkIns}</td>
                      <td className="num">{money(totals.cash)}</td>
                      <td className="num">{money(totals.card)}</td>
                      <td className="num">{money(totals.check)}</td>
                      <td className="num">{money(totals.prepaid)}</td>
                      <td className="num">{money(totals.taken)}</td>
                      {showCredit && <td className="num">{money(totals.credit)}</td>}
                      {showUnpaid && <td className="num fd-unpaid">{money(totals.unpaid)}</td>}
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>
        </div>

        <div className="fn-col fd-side">
          <div className="fn-card">
            <div className="fn-card-head"><h2 className="fn-card-title">Held for <em>people</em></h2></div>
            <p className="fn-card-sub">Prepaid money and credit they have not used yet.</p>
            {held.length === 0 ? (
              <p className="fn-empty">Nobody has prepaid money or credit right now.</p>
            ) : (
              <>
                <ul className="fd-list">
                  {heldList.map(p => (
                    <li key={p.id}>
                      <span className="fd-list-text"><span>{p.name || 'No name'}</span></span>
                      <b>{money(p.dinner_prepaid)}</b>
                    </li>
                  ))}
                </ul>
                {held.length > HELD_SHOWN && (
                  <button type="button" className="fn-btn ghost fd-more" onClick={() => setShowAllHeld(v => !v)}>
                    {showAllHeld ? 'Show fewer' : `Show all ${held.length}`}
                  </button>
                )}
                <div className="fd-total"><span>Total</span><b>{money(owed)}</b></div>
              </>
            )}
          </div>

          <div className="fn-card">
            <div className="fn-card-head"><h2 className="fn-card-title">Prepaid <em>bought</em></h2></div>
            <p className="fn-card-sub">Money paid ahead in {year}, added under a person’s Financial tab.</p>
            {bought.length === 0 ? (
              <p className="fn-empty">No prepaid money was added in {year}.</p>
            ) : (
              <>
                <ul className="fd-list">
                  {bought.map(l => (
                    <li key={l.id}>
                      <span className="fd-list-text">
                        <span>{l.name || 'No name'}</span>
                        <span className="fd-sub">{loggedDay(l.created_at)}{l.note ? ` · ${l.note}` : ''}</span>
                      </span>
                      <b className="fd-plus">{money(l.amount)}</b>
                    </li>
                  ))}
                </ul>
                <div className="fd-total"><span>Total</span><b>{money(boughtTotal)}</b></div>
              </>
            )}
          </div>
        </div>
      </div>

      {printing && (
        <DocPreviewModal
          docs={[{ html: buildPrint({ year, nights, totals, showCredit, showUnpaid, prepaidBought }) }]}
          filename={`dinner-money-${year}`}
          title={`Dinner money — ${year}`}
          onClose={() => setPrinting(false)}
        />
      )}
    </>
  );
}
