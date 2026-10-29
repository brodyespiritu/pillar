import { useEffect, useMemo, useState } from 'react';
import { P, Icon } from '../../../lib/icons';
import { confirmDialog } from '../../../lib/dialog';
import { flashSaved } from '../../../lib/flash';
import { useCountUp } from '../../../lib/useCountUp';
import DocPreviewModal from '../../../components/DocPreviewModal';
import { docShell, esc, C, FONT, metric } from '../../../lib/docTheme';
import {
  DINNER_METHODS, cents, money, moneyShort, fmtDay, yearRange, fetchDinnerMoney,
  unpaidOf, dinnerNights, resolveDinnerUnpaid, reopenDinnerUnpaid, editDinnerCheckin, parseMoney,
} from '../../../lib/financials';
import '../../../pages/care/Modal.css';
import '../../../styles/sheetForm.css';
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
 *
 * One card (user, 2026-10-22): the year's nights; tapping a night turns the
 * card into that night — everyone who came, and what each needs charging on
 * their card in the church's separate card system, the total first, with a
 * printout to tick off as each card is run.
 *
 * Each night is one line: its plates, what was taken, and what is unpaid
 * (user, 2026-10-28: "Simplify these rows immensly"); the full columns are on
 * the printout. In a night, anyone with something unpaid is in orange, and
 * tapping anyone opens what they paid; one with something unpaid can be
 * resolved there, saying what happened (dinner-unpaid-resolve.sql), and what
 * the iPad took can be fixed there too (dinner-edit-check-in.sql).
 */

const EMPTY = { nights: [], checkins: [], prepaidLog: [], prepaidPeople: [], prepaidBought: 0, prepaidOwed: 0 };

const nightDay = iso => fmtDay(iso, { weekday: 'short', month: 'short', day: 'numeric' });
const longDay = iso => fmtDay(iso, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
const platesWord = n => (n === 1 ? 'plate' : 'plates');
const peopleWord = n => (n === 1 ? 'person' : 'people');
/* What a check-in put on a card: the amount to run in the card system. */
const onCard = c => cents((c.payments || []).filter(p => p.method === 'card').reduce((n, p) => n + Number(p.amount || 0), 0));
/* Everything else they paid: "$10.00 cash + $5.00 from prepaid". */
const otherWays = c => (c.payments || [])
  .filter(p => p.method !== 'card' && Number(p.amount) > 0)
  .map(p => `${money(p.amount)} ${p.method === 'prepaid' ? 'from prepaid' : String(DINNER_METHODS[p.method] || p.method || '').toLowerCase()}`)
  .join(' + ');

/* One check-in's credit given and anything left unpaid, the way fetchDinnerMoney counts a night. */
function checkinMoney(c) {
  return { credit: cents(Number(c.credit || 0)), ...unpaidOf(c) };
}

const byName = (a, b) => String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base' });

/* ── The printed year: the nights table, as the Dinner sheets print ── */
function buildPrint({ year, nights, totals, showCredit, showUnpaid, showFree, prepaidBought }) {
  const cell = `padding:7px 8px;border-bottom:1px solid ${C.line};font-family:${FONT};font-size:9pt;color:${C.ink};vertical-align:top;`;
  const num = `${cell}text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums;`;
  const head = `${cell}background:${C.gray};font-size:7.5pt;font-weight:700;text-transform:uppercase;letter-spacing:0.5px;border-bottom:1px solid ${C.rule};`;
  const foot = `border-top:2px solid #111;font-weight:700;`;
  const heads = [['Night'], ['People', 1], ['Plates', 1], ...(showFree ? [['No charge', 1]] : []), ['Walk-ins', 1], ['Cash', 1], ['Card', 1], ['Check', 1], ['From prepaid', 1], ['Taken', 1],
    ...(showCredit ? [['Credit', 1]] : []), ...(showUnpaid ? [['Unpaid', 1]] : [])];
  const plates = (p, g) => `${p}${g ? `<span style="color:${C.mute};font-weight:400;"> · ${g} to go</span>` : ''}`;
  const row = (n, style = '') => [
    `<td style="${num}${style}">${n.people}</td>`,
    `<td style="${num}${style}">${plates(n.plates, n.toGo)}</td>`,
    showFree ? `<td style="${num}${style}">${n.noCharge || 0}</td>` : '',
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

/* ── One night's cards, printed to tick off as each is run ── */
function buildNightPrint({ night, people, cardTotal }) {
  const cell = `padding:9px 8px;border-bottom:1px solid ${C.line};font-family:${FONT};font-size:10pt;color:${C.ink};vertical-align:middle;`;
  const head = `${cell}background:${C.gray};font-size:7.5pt;font-weight:700;text-transform:uppercase;letter-spacing:0.5px;border-bottom:1px solid ${C.rule};`;
  const box = '<span style="display:inline-block;width:14px;height:14px;border:1.5px solid #333;border-radius:2px;"></span>';
  const rows = people.map(c => `<tr>
    <td style="${cell}text-align:center;">${onCard(c) > 0 ? box : ''}</td>
    <td style="${cell}"><b>${esc(c.name || 'No name')}</b></td>
    <td style="${cell}text-align:center;">${c.plates}</td>
    <td style="${cell}text-align:right;font-weight:700;">${onCard(c) > 0 ? esc(money(onCard(c))) : ''}</td>
    <td style="${cell}color:${C.mute};">${esc(otherWays(c))}</td></tr>`).join('');
  return docShell({
    docTitle: `Dinner cards ${night}`,
    heading: 'Cards to charge',
    subheading: longDay(night),
    today: longDay(night),
    footer: false,
    metricsRow: metric(esc(money(cardTotal)), 'On cards') + metric(people.length, people.length === 1 ? 'Person' : 'People'),
    body: `<tr><td style="padding-top:16px;"><table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;table-layout:fixed;">
      <colgroup><col style="width:44px"><col><col style="width:60px"><col style="width:90px"><col style="width:200px"></colgroup>
      <thead><tr><th style="${head}text-align:center;">Done</th><th style="${head}text-align:left;">Name</th><th style="${head}text-align:center;">Plates</th><th style="${head}text-align:right;">Card</th><th style="${head}text-align:left;">Paid other ways</th></tr></thead>
      <tbody>${rows}</tbody></table></td></tr>`,
  });
}

export default function DinnerTab({ year }) {
  const [state, setState] = useState({ year: null, data: null });
  const [tries, setTries] = useState(0);
  const [picked, setPicked] = useState(null);       // the night the card is showing, or the year's nights
  const [printing, setPrinting] = useState(null);   // 'year' | 'night'
  const [openId, setOpenId] = useState(null);       // the check-in open in its sheet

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
      people: add('people'), plates: add('plates'), toGo: add('toGo'), noCharge: add('noCharge'), walkIns: add('walkIns'),
      cash: add('cash'), card: add('card'), check: add('check'), prepaid: add('prepaid'),
      taken: add('taken'), credit: add('credit'), unpaid: add('unpaid'),
    };
    const byNight = new Map();
    for (const c of data.checkins || []) {
      if (!byNight.has(c.night)) byNight.set(c.night, []);
      byNight.get(c.night).push(c);
    }
    /* Anyone with something to charge on a card first, then everyone else; A to Z within each. */
    for (const list of byNight.values()) list.sort((a, b) => (onCard(b) > 0) - (onCard(a) > 0) || byName(a, b));
    const held = (data.prepaidPeople || []).filter(p => Number(p.dinner_prepaid) > 0);
    return { nights, totals, byNight, held };
  }, [data]);

  const { nights, totals, byNight, held } = view;
  const owed = Number(data.prepaidOwed || 0);
  const prepaidBought = Number(data.prepaidBought || 0);

  /* Hooks first: the tiles' animated figures. */
  const takenShown = useCountUp(totals.taken);
  const platesShown = useCountUp(totals.plates);
  const boughtShown = useCountUp(prepaidBought);
  const owedShown = useCountUp(owed);

  const showCredit = totals.credit > 0;
  const showUnpaid = totals.unpaid > 0;

  /* A new year starts on its list of nights. */
  useEffect(() => { setPicked(null); }, [year]);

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

  /* A check-in changed (resolved, or put back): the night and the year follow at once. */
  const patchCheckin = changed => setState(st => {
    const checkins = st.data.checkins.map(c => (c.id === changed.id ? changed : c));
    return { ...st, data: { ...st.data, checkins, nights: dinnerNights(checkins) } };
  });
  const opened = openId ? (data.checkins || []).find(c => c.id === openId) : null;
  const night = picked ? nights.find(n => n.night === picked) : null;
  const people = night ? byNight.get(night.night) || [] : [];
  const cardTotal = cents(people.reduce((n, c) => n + onCard(c), 0));
  const withCard = people.filter(c => onCard(c) > 0).length;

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
            {totals.noCharge > 0 ? ` · ${totals.noCharge} no charge` : ''}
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

      {night ? (
        /* ── One night: who came, and what to charge on their cards ── */
        <div className="fn-card fd-night-card" key={night.night}>
          <div className="fn-card-head">
            <div className="fd-night-title">
              <button type="button" className="fd-back" onClick={() => setPicked(null)}><Icon d={P.chevL} size={18} />All nights</button>
              <h2 className="fn-card-title">{fmtDay(night.night, { weekday: 'long' })} <em>night</em></h2>
              <span className="fd-date">{longDay(night.night)}</span>
            </div>
            <div className="fn-tools">
              <button type="button" className="fn-btn ghost" onClick={() => setPrinting('night')} disabled={!people.length}>
                <Icon d={P.print} size={16} />Print
              </button>
            </div>
          </div>

          <div className="fd-charge">
            <span className="fd-charge-label">To charge on cards</span>
            <span className="fd-charge-value">{money(cardTotal)}</span>
            <span className="fd-charge-sub">
              {withCard} of {people.length} {peopleWord(people.length)} · {night.plates} {platesWord(night.plates)}
              {night.noCharge > 0 && ` · ${night.noCharge} no charge`}
              {night.unpaid > 0 && <span className="fd-charge-owed"> · {money(night.unpaid)} unpaid</span>}
            </span>
          </div>

          {people.length === 0 ? (
            <p className="fn-empty">No check-ins were found for this night.</p>
          ) : (
            <ul className="fd-who-list">
              {people.map((c, i) => {
                const card = onCard(c);
                const { credit, unpaid, resolved } = checkinMoney(c);
                const rest = otherWays(c);
                return (
                  <li key={c.id || `${c.night}-${c.name}`} style={{ '--i': Math.min(i, 20) }}>
                    <button type="button" onClick={() => setOpenId(c.id)}
                      className={`fd-who-row${card > 0 ? ' fd-has-card' : ''}${unpaid > 0 ? ' fd-owes' : ''}`}>
                      <span className="fd-who">
                        <b>{c.name || 'No name'}</b>
                        <span className="fd-sub">
                          {c.plates} {platesWord(c.plates)}{c.to_go > 0 ? ` · ${c.to_go} to go` : ''}{c.no_charge > 0 ? ` · ${c.no_charge} no charge` : ''}{c.reserved == null ? ' · Walk-in' : ''}
                          {rest ? ` · ${rest}` : ''}
                          {credit > 0 ? ` · ${money(credit)} credit` : ''}
                          {resolved ? ' · Unpaid resolved' : ''}
                          {unpaid > 0 && <span className="fd-owed"> · {money(unpaid)} unpaid</span>}
                        </span>
                      </span>
                      <span className={`fd-card-amt${card > 0 ? '' : ' none'}`}>{card > 0 ? money(card) : 'No card'}</span>
                      <span className="fd-caret"><Icon d={P.chevR} size={18} /></span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : (
        /* ── The year's nights ── */
        <div className="fn-card" key="nights">
          <div className="fn-card-head">
            <h2 className="fn-card-title">Dinner <em>nights</em></h2>
            <div className="fn-tools">
              <button type="button" className="fn-btn ghost" onClick={() => setPrinting('year')} disabled={!nights.length}>
                <Icon d={P.print} size={16} />Print
              </button>
            </div>
          </div>

          {nights.length === 0 ? (
            <p className="fn-empty">No dinner nights were checked in on the iPad in {year}.</p>
          ) : (
            <ul className="fd-nights">
              {nights.map((n, i) => (
                <li key={n.night} style={{ '--i': Math.min(i, 20) }}>
                  <button type="button" className="fd-night-row" onClick={() => setPicked(n.night)}
                    aria-label={`${longDay(n.night)}: ${n.plates} ${platesWord(n.plates)}, ${money(n.taken)} taken${n.unpaid > 0 ? `, ${money(n.unpaid)} unpaid` : ''}`}>
                    <span className="fd-night-day">{nightDay(n.night)}</span>
                    <span className="fd-night-fact plates">{n.plates} {platesWord(n.plates)}</span>
                    <span className="fd-night-fact taken"><b>{money(n.taken)}</b> taken</span>
                    <span className="fd-night-fact owed fd-owed">{n.unpaid > 0 ? `${money(n.unpaid)} unpaid` : ''}</span>
                    <span className="fd-caret"><Icon d={P.chevR} size={18} /></span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {opened && (
        <PersonSheet checkin={opened} onClose={() => setOpenId(null)}
          onChanged={c => { patchCheckin(c); setTries(t => t + 1); }} />
      )}

      {printing === 'year' && (
        <DocPreviewModal
          docs={[{ html: buildPrint({ year, nights, totals, showCredit, showUnpaid, showFree: totals.noCharge > 0, prepaidBought }) }]}
          filename={`dinner-money-${year}`}
          title={`Dinner money — ${year}`}
          onClose={() => setPrinting(null)}
        />
      )}
      {printing === 'night' && night && (
        <DocPreviewModal
          docs={[{ html: buildNightPrint({ night: night.night, people, cardTotal }) }]}
          filename={`dinner-cards-${night.night}`}
          title={`Cards to charge — ${nightDay(night.night)}`}
          onClose={() => setPrinting(null)}
        />
      )}
    </>
  );
}

/* The ways to pay, in the order the edit form asks for them. */
const PAY_ORDER = ['cash', 'card', 'check', 'prepaid'];
const PAY_LABEL = { cash: 'Cash', card: 'Card', check: 'Check', prepaid: 'From prepaid' };
/* $5 a plate, $20 at most a family: dinner_due in dinner-checkin.sql. */
const dueFor = plates => Math.min(Math.max(plates || 0, 0) * 5, 20);

/* A check-in as the edit form holds it: each way to pay once, its amounts added up. */
function formOf(c) {
  const by = m => cents((c.payments || []).filter(p => p.method === m).reduce((n, p) => n + Number(p.amount || 0), 0));
  const form = { name: c.name || '', plates: String(c.plates || 1), toGo: String(c.to_go || 0), free: String(c.no_charge || 0) };
  for (const m of PAY_ORDER) form[m] = by(m) ? by(m).toFixed(2) : '';
  return form;
}

/*
 * One person's night: their plates and what they paid, and anything unpaid —
 * which an admin can resolve, saying what happened (user, 2026-10-28: "there
 * should be the ability to 'Resolve' the unpaid balance with a description
 * needed"), or, once resolved, put back. Edit fixes what the iPad took (user,
 * 2026-10-28: "allow user to fix what was put in via the ipad but on Pillar
 * desktop"): the name, plates, plates to go and each way they paid.
 */
function PersonSheet({ checkin: c, onClose, onChanged }) {
  const { credit, owed, unpaid, resolved } = checkinMoney(c);
  const [note, setNote] = useState('');
  const [form, setForm] = useState(null);          // the edit form while open
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const close = () => { if (!saving) onClose(); };
  const editing = !!form;

  useEffect(() => {
    const onKey = e => {
      if (e.key !== 'Escape' || saving) return;
      if (editing) { setForm(null); setError(''); } else onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [saving, onClose, editing]);

  const set = (k, v) => { setForm(f => ({ ...f, [k]: v })); setError(''); };
  /* What the form adds up to as it is filled in. */
  const draft = useMemo(() => {
    if (!form) return null;
    const plates = Number(form.plates);
    const free = Number(form.free) || 0;
    const due = dueFor(Number.isInteger(plates) ? plates - free : 0);
    const paid = cents(PAY_ORDER.reduce((n, m) => n + (parseMoney(form[m]) || 0), 0));
    return { due, paid, unpaid: cents(Math.max(due - paid, 0)), credit: cents(Math.max(paid - due, 0)) };
  }, [form]);

  async function save(e) {
    e.preventDefault();
    if (saving) return;
    const plates = Number(form.plates);
    const toGo = form.toGo.trim() === '' ? 0 : Number(form.toGo);
    if (!Number.isInteger(plates) || plates < 1 || plates > 99) return setError('Enter the plates, from 1 to 99.');
    if (!Number.isInteger(toGo) || toGo < 0 || toGo > plates) return setError(`Plates to go can be 0 to ${plates}.`);
    const free = form.free.trim() === '' ? 0 : Number(form.free);
    if (!Number.isInteger(free) || free < 0 || free > plates) return setError(`No-charge plates can be 0 to ${plates}.`);
    const payments = [];
    for (const m of PAY_ORDER) {
      if (!form[m].trim()) continue;
      const amount = parseMoney(form[m]);
      if (Number.isNaN(amount) || amount < 0 || amount > 1000) return setError(`Check the ${PAY_LABEL[m].toLowerCase()} amount.`);
      if (amount > 0) payments.push({ amount, method: m });
    }
    setSaving(true); setError('');
    /* Sent only when there are some, or were: a database without no-charge plates yet still saves the rest. */
    const noCharge = free > 0 || c.no_charge > 0 ? free : undefined;
    const res = await editDinnerCheckin({ id: c.id, name: form.name.trim(), plates, toGo, payments, noCharge }).catch(err => ({ error: err }));
    setSaving(false);
    if (res.error) return setError(res.error.message || String(res.error));
    onChanged(res.row || { ...c, name: form.name.trim() || c.name, plates, to_go: toGo, no_charge: free, payments });
    setForm(null);
    flashSaved('Saved');
  }

  async function resolve(e) {
    e.preventDefault();
    if (saving || !unpaid) return;
    const said = note.trim();
    if (said.length < 3) return setError('Say what happened.');
    setSaving(true); setError('');
    const res = await resolveDinnerUnpaid(c.id, said).catch(err => ({ error: err }));
    setSaving(false);
    if (res.error) return setError(res.error.message || String(res.error));
    onChanged({ ...c, unpaid_resolved_at: res.at || new Date().toISOString(), unpaid_resolved_note: said });
    flashSaved('Resolved');
    onClose();
  }

  async function reopen() {
    if (saving) return;
    if (!(await confirmDialog({ title: 'Put this back as unpaid?', message: `${c.name || 'They'} will show ${money(owed)} unpaid again.`, confirmLabel: 'Put back' }))) return;
    setSaving(true); setError('');
    const res = await reopenDinnerUnpaid(c.id).catch(err => ({ error: err }));
    setSaving(false);
    if (res.error) return setError(res.error.message || String(res.error));
    onChanged({ ...c, unpaid_resolved_at: null, unpaid_resolved_by: null, unpaid_resolved_name: null, unpaid_resolved_note: null });
  }

  const pays = (c.payments || []).filter(p => Number(p.amount) > 0);
  const when = iso => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

  const hasPrepaid = !!c.member_id || Number(c.prepaid_used) > 0;

  return (
    <div className="modal-overlay" onClick={close}>
      <form className="modal sheet sf fd-sheet" onClick={e => e.stopPropagation()} onSubmit={editing ? save : resolve} noValidate
        role="dialog" aria-modal="true" aria-label={`${c.name || 'No name'}, ${longDay(c.night)}`}>
        <div className="modal-grab" />
        <div className="modal-head">
          <h2>{editing ? <>Edit <em>check-in</em></> : c.name || 'No name'}</h2>
          <button type="button" className="modal-x" onClick={close} aria-label="Close"><Icon d={P.close} size={20} /></button>
        </div>

        {editing ? (
          <div className="modal-body">
            <p className="fd-sheet-day">{longDay(c.night)}{c.reserved == null ? ' · Walk-in' : ''}</p>
            <label className="field-group">
              <span>Name</span>
              <input value={form.name} onChange={e => set('name', e.target.value)} maxLength={200} />
            </label>
            <div className="field-row">
              <label className="field-group">
                <span>Plates</span>
                <input type="number" min={1} max={99} inputMode="numeric" value={form.plates} onChange={e => set('plates', e.target.value)} />
              </label>
              <label className="field-group">
                <span>To go</span>
                <input type="number" min={0} max={99} inputMode="numeric" value={form.toGo} onChange={e => set('toGo', e.target.value)} />
              </label>
              <label className="field-group">
                <span>No charge</span>
                <input type="number" min={0} max={99} inputMode="numeric" value={form.free} onChange={e => set('free', e.target.value)} />
              </label>
            </div>
            <div className="fd-pay-grid">
              {PAY_ORDER.filter(m => m !== 'prepaid' || hasPrepaid).map(m => (
                <label key={m} className="field-group">
                  <span>{PAY_LABEL[m]}</span>
                  <input inputMode="decimal" placeholder="0.00" value={form[m]} onChange={e => set(m, e.target.value)} />
                </label>
              ))}
            </div>
            <p className="fd-edit-sum">
              Due {money(draft.due)} · Paid {money(draft.paid)}
              {draft.unpaid > 0 && <span className="fd-owed"> · {money(draft.unpaid)} unpaid</span>}
              {draft.credit > 0 && <> · {money(draft.credit)} credit</>}
            </p>
            {error && <p className="modal-error" role="alert">{error}</p>}
          </div>
        ) : (
        <div className="modal-body">
          <div className="fd-sheet-top">
            <p className="fd-sheet-day">{longDay(c.night)}{c.reserved == null ? ' · Walk-in' : ''}</p>
            <button type="button" className="fd-edit" onClick={() => { setForm(formOf(c)); setError(''); }} disabled={saving}>
              <Icon d={P.edit} size={15} />Edit
            </button>
          </div>
          <dl className="fd-facts">
            <div><dt>Plates</dt><dd>{c.plates}{c.to_go > 0 ? ` · ${c.to_go} to go` : ''}{c.no_charge > 0 ? ` · ${c.no_charge} no charge` : ''}{c.reserved != null && c.reserved !== c.plates ? ` · reserved ${c.reserved}` : ''}</dd></div>
            <div><dt>Due</dt><dd>{money(c.due)}</dd></div>
            <div>
              <dt>Paid</dt>
              <dd>{pays.length ? pays.map((p, i) => (
                <span key={i} className="fd-pay">{money(p.amount)} {p.method === 'prepaid' ? 'from prepaid' : String(DINNER_METHODS[p.method] || p.method || '').toLowerCase()}</span>
              )) : 'Nothing'}</dd>
            </div>
            {credit > 0 && <div><dt>Credit</dt><dd>{money(credit)} kept on their account</dd></div>}
            {owed > 0 && <div className={unpaid > 0 ? 'fd-owed' : ''}><dt>Unpaid</dt><dd>{money(owed)}{resolved ? ' · Resolved' : ''}</dd></div>}
          </dl>

          {resolved && (
            <div className="fd-resolved">
              <b>Resolved{c.unpaid_resolved_name ? ` by ${c.unpaid_resolved_name}` : ''} · {when(c.unpaid_resolved_at)}</b>
              <p>{c.unpaid_resolved_note}</p>
            </div>
          )}
          {unpaid > 0 && (
            <label className="field-group">
              <span>What happened</span>
              <textarea rows={3} value={note} onChange={e => { setNote(e.target.value); setError(''); }} maxLength={300}
                placeholder="Paid the rest in cash on Sunday" autoFocus />
            </label>
          )}
          {c.edited_at && (
            <p className="fd-edited">Changed{c.edited_by_name ? ` by ${c.edited_by_name}` : ''} · {when(c.edited_at)}</p>
          )}
          {error && <p className="modal-error" role="alert">{error}</p>}
        </div>
        )}

        {editing ? (
          <div className="modal-foot">
            <button type="button" className="btn-ghost" onClick={() => { setForm(null); setError(''); }} disabled={saving}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save changes'}</button>
          </div>
        ) : (
          <div className="modal-foot">
            {resolved && <button type="button" className="btn-ghost fd-reopen" onClick={reopen} disabled={saving}>Put back as unpaid</button>}
            <button type="button" className="btn-ghost" onClick={close} disabled={saving}>{unpaid > 0 ? 'Cancel' : 'Close'}</button>
            {unpaid > 0 && (
              <button type="submit" className="btn-primary" disabled={saving}>{saving ? 'Resolving…' : `Resolve ${money(unpaid)}`}</button>
            )}
          </div>
        )}
      </form>
    </div>
  );
}
