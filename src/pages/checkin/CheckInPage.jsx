import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { P, Icon } from '../../lib/icons';
import { confirmDialog } from '../../lib/dialog';
import {
  fetchDinners, reservations, fetchPrepaid, memberFor, fetchCheckins, checkIn, undoCheckIn,
  tonight, paidLine, money, whole, platesWord, METHODS, AMOUNTS,
} from '../../lib/dinnerCheckin';
import './CheckIn.css';

/*
 * Dinner check-in, on the church iPad (user, 2026-10-22: "Now build it for
 * ipad. Like an internal or web based thing. Just this system though").
 *
 * The page alone — no menu around it — as drawn on the Dinner Check-in canvas:
 * tap the first letter of their last name, tap them, and their card comes up
 * with the plates they texted for as one large number (− and + beside it, and
 * Split for plates to go), what they paid — $5, $10, $15, $20 or Other, the
 * chosen box opening downward with Prepaid, Cash, Card or Check, and more than
 * one payment if they pay two ways — and Check in. Money paid ahead shows at
 * the top right of the card and comes off as they pay with it.
 *
 * Who is coming is the latest dinner text's answers, read as the printed
 * sheets read them. Tonight's check-ins are kept per person, so a second iPad
 * in the line sees them within seconds.
 */

const MAX_PLATES = 30;
const BOX_TOP = 72;              // an amount's box, closed
const METHOD_H = 42, GAP = 6;    // each way to pay inside it
const OTHER_H = 46;              // the typed amount, for Other
const REFRESH_INS = 15000;       // tonight's check-ins, from other iPads
const REFRESH_ALL = 60000;       // reservations still coming in, and prepaid money

export default function CheckInPage() {
  const navigate = useNavigate();
  const night = useMemo(() => tonight(), []);
  const [dinner, setDinner] = useState(undefined);      // undefined: loading; null: none sent
  const [people, setPeople] = useState([]);
  const [prepaid, setPrepaid] = useState({ ready: false, byPhone: new Map(), byName: new Map() });
  const [ins, setIns] = useState({ ready: true, byPerson: new Map() });
  const [letter, setLetter] = useState(null);
  const [openKey, setOpenKey] = useState(null);
  const [toast, setToast] = useState('');
  const toastTimer = useRef(null);

  const flash = useCallback(text => {
    clearTimeout(toastTimer.current);
    setToast(text);
    toastTimer.current = setTimeout(() => setToast(''), 2600);
  }, []);

  const loadIns = useCallback(() => fetchCheckins(night).then(setIns), [night]);
  const loadAll = useCallback(async () => {
    const [dinners, pre] = await Promise.all([fetchDinners().catch(() => []), fetchPrepaid().catch(() => null)]);
    const d = dinners[0] || null;
    setDinner(d);
    setPeople(reservations(d));
    if (pre) setPrepaid(pre);
    await loadIns();
  }, [loadIns]);

  useEffect(() => {
    loadAll();
    const a = setInterval(loadIns, REFRESH_INS);
    const b = setInterval(loadAll, REFRESH_ALL);
    const back = () => { if (document.visibilityState === 'visible') loadAll(); };
    document.addEventListener('visibilitychange', back);
    return () => { clearInterval(a); clearInterval(b); document.removeEventListener('visibilitychange', back); clearTimeout(toastTimer.current); };
  }, [loadAll, loadIns]);

  /* Last names by first letter; the letter shown stays put as the list refreshes. */
  const byLetter = useMemo(() => {
    const m = new Map();
    for (const p of people) { if (!m.has(p.letter)) m.set(p.letter, []); m.get(p.letter).push(p); }
    for (const list of m.values()) list.sort((a, b) => a.last.localeCompare(b.last) || a.name.localeCompare(b.name));
    return m;
  }, [people]);
  const letters = useMemo(() => [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ', ...(byLetter.has('#') ? ['#'] : [])], [byLetter]);
  useEffect(() => {
    if (letter && byLetter.has(letter)) return;
    setLetter(letters.find(L => byLetter.has(L)) || null);
  }, [byLetter, letters, letter]);

  const list = (letter && byLetter.get(letter)) || [];
  const here = list.filter(p => ins.byPerson.has(p.key)).length;
  let served = 0, total = 0;
  for (const p of people) total += p.plates || 1;
  for (const r of ins.byPerson.values()) served += r.plates || 0;

  const open = openKey ? people.find(p => p.key === openKey) : null;
  const weekday = new Date().toLocaleDateString('en-US', { weekday: 'long' });

  async function tap(p) {
    const row = ins.byPerson.get(p.key);
    if (!row) return setOpenKey(p.key);
    /* Already through the line: undoing it takes a yes, since money is on it. */
    const back = row.prepaid_used > 0 ? ` ${money(row.prepaid_used)} goes back on their prepaid money.` : '';
    if (!(await confirmDialog({
      title: `Undo ${p.name}’s check-in?`,
      message: `They paid ${paidLine(row)}. That comes off tonight’s list.${back}`,
      confirmLabel: 'Undo check-in',
    }))) return;
    const { error } = await undoCheckIn(row.id);
    if (error) return flash(error.message);
    adjustPrepaid(row.member_id, Number(row.prepaid_used || 0));
    setIns(s => { const m = new Map(s.byPerson); m.delete(p.key); return { ...s, byPerson: m }; });
    flash(`${p.name} is no longer checked in`);
  }

  /* Money paid ahead changes as it is spent; the next full refresh confirms it. */
  function adjustPrepaid(memberId, delta) {
    if (!memberId || !delta) return;
    setPrepaid(pre => {
      const swap = map => new Map([...map].map(([k, m]) => [k, m && m.id === memberId ? { ...m, dinner_prepaid: Number(m.dinner_prepaid) + delta } : m]));
      return { ...pre, byPhone: swap(pre.byPhone), byName: swap(pre.byName) };
    });
  }

  function done(row, p) {
    setIns(s => { const m = new Map(s.byPerson); m.set(p.key, row); return { ...s, byPerson: m }; });
    adjustPrepaid(row.member_id, -Number(row.prepaid_used || 0));
    setOpenKey(null);
    flash(`${p.name} is checked in`);
  }

  return (
    <div className="ci-page">
      <header className="ci-head">
        <div className="ci-head-l">
          <span className="ci-pill">Dinner check-in</span>
          <h1 className="ci-title">{weekday} <em>supper</em></h1>
        </div>
        <div className="ci-head-r">
          <span className="ci-count"><b>{served}</b> of {total} plates here</span>
          <button type="button" className="ci-exit" onClick={() => navigate('/')} aria-label="Leave check-in"><Icon d={P.close} size={18} /></button>
        </div>
      </header>

      {!ins.ready && (
        <p className="ci-banner">Check-in isn’t set up yet. An admin needs to run supabase/dinner-checkin.sql.</p>
      )}

      {dinner === undefined ? (
        <div className="ci-empty" aria-busy="true"><span className="ci-spin" />Getting tonight’s list…</div>
      ) : !dinner ? (
        <div className="ci-empty">
          <h2>No dinner text <em>yet</em></h2>
          <p>Once the dinner text goes out from Texting, everyone who answers shows here.</p>
        </div>
      ) : (<>
        <nav className={`ci-letters${letters.length > 26 ? ' wide' : ''}`} aria-label="First letter of their last name">
          {letters.map(L => (
            <button key={L} type="button" className={`ci-letter${L === letter ? ' on' : ''}`} disabled={!byLetter.has(L)}
              aria-pressed={L === letter} aria-label={byLetter.has(L) ? `Last names starting with ${L}` : `No last names start with ${L}`}
              onClick={() => setLetter(L)}>{L}</button>
          ))}
        </nav>

        <div className="ci-listhead">
          <span className="ci-listletter">{letter || ''}</span>
          <span>{list.length} {list.length === 1 ? 'person' : 'people'}{here ? ` · ${here} here` : ''}</span>
        </div>
        <div className="ci-people" key={letter}>
          {list.map((p, i) => {
            const row = ins.byPerson.get(p.key);
            const m = memberFor(prepaid, p);
            const bal = Number(m?.dinner_prepaid || 0);
            return (
              <button key={p.key} type="button" className={`ci-person${row ? ' done' : ''}`} style={{ '--d': `${Math.min(i, 12) * 30}ms` }}
                onClick={() => tap(p)} aria-label={row ? `${p.name}, checked in. Tap to undo.` : `${p.name}, ${p.plates ?? 'unknown'} ${platesWord(p.plates || 0)}`}>
                <span className="ci-ring">{row && <Icon d={P.check} size={22} />}</span>
                <span className="ci-person-text">
                  <span className="ci-person-name">{p.first && <span>{p.first} </span>}<b>{p.last || p.name}</b></span>
                  <span className={`ci-person-sub${row ? ' here' : bal > 0 ? ' prepaid' : ''}`}>
                    {row ? `Here · ${paidLine(row)}` : bal > 0 ? `Prepaid ${money(bal)}` : p.plates == null ? 'Didn’t say how many' : `${p.plates} ${platesWord(p.plates)} reserved${p.toGo ? ', to go' : ''}`}
                  </span>
                </span>
                <span className="ci-person-plates">{row ? row.plates : p.plates ?? '?'}</span>
              </button>
            );
          })}
        </div>
      </>)}

      {open && (
        <CheckInCard key={open.key} person={open} member={memberFor(prepaid, open)} dinner={dinner} night={night}
          onClose={() => setOpenKey(null)} onDone={row => done(row, open)}
          onAlready={() => { setOpenKey(null); loadIns(); flash(`${open.name} was already checked in`); }} />
      )}

      {toast && (
        <div className="ci-toast" role="status"><Icon d={P.check} size={20} />{toast}</div>
      )}
    </div>
  );
}

/* ── Their card ── */

function CheckInCard({ person, member, dinner, night, onClose, onDone, onAlready }) {
  const reserved = person.plates ?? 1;
  const [plates, setPlates] = useState(reserved);
  const [go, setGo] = useState(person.toGo ? reserved : 0);
  const [split, setSplit] = useState(null);         // null: open only when some go home
  const [amount, setAmount] = useState(null);       // 5 | 10 | 15 | 20 | 'other'
  const [other, setOther] = useState('');
  const [method, setMethod] = useState(null);
  const [payments, setPayments] = useState([]);     // taken already, when they pay more than one way
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const esc = e => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);

  const balance = Number(member?.dinner_prepaid || 0);
  const used = payments.filter(p => p.method === 'prepaid').reduce((n, p) => n + p.amount, 0);
  const prepaidLeft = Math.max(0, balance - used);
  const value = amount === 'other' ? Math.max(0, parseFloat(String(other).replace(/[^0-9.]/g, '')) || 0) : amount || 0;
  const current = amount !== null && method && (amount !== 'other' || String(other).trim() !== '') ? { amount: value, method } : null;
  const all = current ? [...payments, current] : payments;
  const fromPrepaid = all.filter(p => p.method === 'prepaid').reduce((n, p) => n + p.amount, 0);
  const due = Math.max(0, fromPrepaid - balance);
  const ways = [...(prepaidLeft > 0 ? ['prepaid'] : []), 'cash', 'card', 'check'];
  const ready = !!current || (payments.length > 0 && amount === null);
  const splitOpen = split ?? go > 0;
  const eat = plates - go;

  function pick(a) {
    setError('');
    if (amount === a) { setAmount(null); setMethod(null); return; }
    setAmount(a);
    /* Someone with money paid ahead pays from it unless told otherwise. */
    setMethod(prepaidLeft > 0 ? 'prepaid' : null);
  }
  function addAnother() {
    if (!current) return;
    setPayments(ps => [...ps, current]);
    setAmount(null); setOther(''); setMethod(null);
  }
  function fewer() { setPlates(n => Math.max(1, n - 1)); setGo(g => Math.min(g, plates - 1)); }
  function more() { setPlates(n => Math.min(MAX_PLATES, n + 1)); }

  async function submit() {
    if (!ready || busy) return;
    setBusy(true); setError('');
    const { data, error: err } = await checkIn({ night, dinner, person, plates, toGo: go, payments: all, member });
    setBusy(false);
    if (err?.already) return onAlready();
    if (err) return setError(err.message || 'That didn’t go through. Try again.');
    onDone(data);
  }

  const boxHeight = a => BOX_TOP + (a === 'other' ? OTHER_H + GAP : 0) + ways.length * METHOD_H + (ways.length - 1) * GAP + 10;

  return (
    <div className="ci-overlay" onClick={onClose}>
      <div className="ci-card" role="dialog" aria-label={`Check in ${person.name}`} onClick={e => e.stopPropagation()}>
        <div className="ci-card-head">
          <h2>{person.first && <>{person.first} </>}<em>{person.last || person.name}</em></h2>
          {balance > 0 && (
            <div className="ci-prepaid" aria-label="Prepaid money">
              <span><b>{money(balance)}</b> prepaid</span>
              {fromPrepaid > 0 && <span className="ci-prepaid-left">{due > 0 ? `${money(due)} more due` : `${money(balance - fromPrepaid)} left after`}</span>}
            </div>
          )}
          <button type="button" className="ci-x" onClick={onClose} aria-label="Close"><Icon d={P.close} size={18} /></button>
        </div>

        {/* Plates tonight, big: as they texted, unless changed at the table */}
        <div className="ci-plates">
          <div className="ci-plates-row">
            <button type="button" className="ci-big-step" onClick={fewer} disabled={plates <= 1} aria-label="One fewer plate">−</button>
            <span className="ci-big-num" aria-live="polite">{plates}</span>
            <button type="button" className="ci-big-step" onClick={more} aria-label="One more plate">+</button>
          </div>
          <div className="ci-plates-sub">
            <span className="ci-plates-word">{platesWord(plates)}</span>
            {(person.plates == null || plates !== person.plates) && (
              <span className="ci-texted">{person.plates == null ? 'Didn’t say how many' : `Texted for ${person.plates}`}</span>
            )}
            <button type="button" className={`ci-split${splitOpen ? ' on' : ''}`} aria-expanded={splitOpen}
              onClick={() => { if (splitOpen) setGo(0); setSplit(!splitOpen); }}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 8h15M15 4l4 4-4 4M20 16H5M9 12l-4 4 4 4" /></svg>
              Split
            </button>
          </div>
          {splitOpen && (
            <div className="ci-togo" role="group" aria-label="Plates to go">
              <span className="ci-togo-label">To go</span>
              <button type="button" className="ci-step" onClick={() => setGo(g => Math.max(0, g - 1))} disabled={go === 0} aria-label="One fewer to go">−</button>
              <span className="ci-togo-n">{go}</span>
              <button type="button" className="ci-step" onClick={() => setGo(g => Math.min(plates, g + 1))} disabled={go >= plates} aria-label="One more to go">+</button>
              <span className="ci-togo-eat">{eat} eating here</span>
            </div>
          )}
        </div>

        {/* What they paid: the chosen amount opens downward with how */}
        <div className="ci-pay">
          {payments.length > 0 && (
            <div className="ci-chips">
              {payments.map((p, i) => (
                <span key={i} className="ci-chip">
                  <b>{whole(p.amount)}</b>{METHODS[p.method]}
                  <button type="button" onClick={() => setPayments(ps => ps.filter((_, j) => j !== i))}
                    aria-label={`Remove the ${whole(p.amount)} ${METHODS[p.method].toLowerCase()} payment`}><Icon d={P.close} size={14} /></button>
                </span>
              ))}
            </div>
          )}
          <div className="ci-amounts" role="group" aria-label={payments.length ? 'Next payment' : 'Amount paid'}>
            {[...AMOUNTS, 'other'].map(a => {
              const on = amount === a;
              return (
                <div key={a} className={`ci-amount${on ? ' on' : ''}`} style={{ height: on ? boxHeight(a) : BOX_TOP }}>
                  <button type="button" className={`ci-amount-top${a === 'other' ? ' other' : ''}`} onClick={() => pick(a)} aria-pressed={on}>
                    {a === 'other' ? 'Other' : `$${a}`}
                  </button>
                  {on && (
                    <div className="ci-ways">
                      {a === 'other' && (
                        <label className="ci-other">
                          <span>$</span>
                          <input value={other} onChange={e => setOther(e.target.value)} inputMode="decimal" placeholder="0" aria-label="Other amount" autoFocus />
                        </label>
                      )}
                      {ways.map((w, i) => (
                        <button key={w} type="button" className={`ci-way${method === w ? ' on' : ''}`} style={{ animationDelay: `${60 + i * 40}ms` }}
                          onClick={() => setMethod(w)} aria-pressed={method === w}>{METHODS[w]}</button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {current && (
            <button type="button" className="ci-another" onClick={addAnother}><Icon d={P.plus} size={20} />Add another payment</button>
          )}
        </div>

        {error && <p className="ci-error" role="alert">{error}</p>}
        <button type="button" className="ci-go" onClick={submit} disabled={!ready || busy}>
          {busy ? 'Checking in…' : `Check in ${person.first || person.name}`}
        </button>
      </div>
    </div>
  );
}
