import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { P, Icon } from '../../lib/icons';
import { confirmDialog } from '../../lib/dialog';
import {
  fetchDinners, reservations, fetchPrepaid, memberFor, fetchCheckins, checkIn, undoCheckIn,
  walkIns, walkInKey, splitName, last10, tonight, paidLine, money, whole, cents, platesWord, METHODS, AMOUNTS,
  dueFor, PLATE_PRICE, FAMILY_MAX,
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
 * Walk-ins (user, 2026-10-22: "add walk-ins to the check-in") get the same
 * card from Walk-in, with their name typed in: someone already on tonight's
 * list opens their own card instead, and someone in the Directory brings their
 * prepaid money. Once checked in they are on the list under their letter.
 *
 * Who is coming is the latest dinner text's answers, read as the printed
 * sheets read them. Tonight's check-ins are kept per person, so a second iPad
 * in the line sees them within seconds. A refresh that fails keeps what is on
 * the screen; one that began before a check-in or undo is dropped.
 */

const MAX_PLATES = 30;
const REFRESH_INS = 15000;       // tonight's check-ins, from other iPads
const REFRESH_ALL = 60000;       // reservations still coming in, and prepaid money
const EMPTY_PREPAID = { ready: false, byId: new Map(), byPhone: new Map(), byName: new Map(), list: [] };

export default function CheckInPage() {
  const navigate = useNavigate();
  const [night, setNight] = useState(tonight);
  const [dinner, setDinner] = useState(undefined);      // undefined: loading; null: none sent
  const [failed, setFailed] = useState(false);          // the first load could not be read
  const [reserved, setReserved] = useState([]);
  const [prepaid, setPrepaid] = useState(EMPTY_PREPAID);
  const [ins, setIns] = useState({ ready: true, byPerson: new Map() });
  const [letter, setLetter] = useState(null);
  const [card, setCard] = useState(null);               // { key } for someone on the list, or { walkIn: true }
  const [toast, setToast] = useState('');
  const toastTimer = useRef(null);
  const writes = useRef(0);                             // bumped by every check-in and undo
  const polling = useRef(false);
  const loaded = useRef(false);                         // the list has been read at least once

  const flash = useCallback(text => {
    clearTimeout(toastTimer.current);
    setToast(text);
    toastTimer.current = setTimeout(() => setToast(''), 2600);
  }, []);

  /* Tonight's check-ins, for the date it is when the read starts. Kept
     through a failed read; dropped if a check-in or undo happened, or
     midnight passed, while it was on its way. */
  const loadIns = useCallback(async () => {
    if (polling.current) return;
    polling.current = true;
    const n = tonight();
    const w = writes.current;
    const r = await fetchCheckins(n).catch(e => ({ ready: true, byPerson: new Map(), error: e }));
    polling.current = false;
    if (w !== writes.current || n !== tonight()) return;
    setIns(s => (r.error && r.ready ? s : r));
  }, []);

  /* Money on accounts: its own quick read, so a busy line doesn't keep it from landing. */
  const loadPrepaid = useCallback(async () => {
    const w = writes.current;
    const pre = await fetchPrepaid().catch(() => null);
    if (pre?.ready && !pre.partial && w === writes.current) setPrepaid(pre);
  }, []);

  const loadAll = useCallback(async () => {
    loadPrepaid();
    const res = await fetchDinners().catch(() => ({ dinners: [], error: true }));
    if (!res.error) {
      const d = res.dinners[0] || null;
      loaded.current = true;
      setDinner(d);
      setReserved(reservations(d));
      setFailed(false);
    } else if (!loaded.current) {
      setFailed(true);
    }
    await loadIns();
  }, [loadIns, loadPrepaid]);

  /* A new night (the iPad left on past midnight) starts with nobody checked
     in; anything still on its way from before is dropped. */
  useEffect(() => { writes.current += 1; setIns(s => ({ ...s, byPerson: new Map() })); }, [night]);

  useEffect(() => {
    loadAll();
    const a = setInterval(() => { setNight(tonight()); loadIns(); }, REFRESH_INS);
    const c = setInterval(loadPrepaid, REFRESH_INS * 2);
    const b = setInterval(loadAll, REFRESH_ALL);
    const back = () => { if (document.visibilityState === 'visible') { setNight(tonight()); loadAll(); } };
    document.addEventListener('visibilitychange', back);
    return () => { clearInterval(a); clearInterval(b); clearInterval(c); document.removeEventListener('visibilitychange', back); };
  }, [loadAll, loadIns, loadPrepaid]);
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  /* Everyone on the list: who answered the text, and tonight's walk-ins. */
  const people = useMemo(() => [...reserved, ...walkIns(ins.byPerson, reserved)], [reserved, ins.byPerson]);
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
  for (const p of reserved) total += p.plates || 1;
  for (const r of ins.byPerson.values()) {
    served += r.plates || 0;
    if (!reserved.some(p => p.key === r.person_key)) total += r.plates || 0;   // a walk-in's plates count too
  }

  const open = card?.key ? people.find(p => p.key === card.key) : null;
  const weekday = new Date(`${night}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long' });

  async function tap(p) {
    const row = ins.byPerson.get(p.key);
    if (!row) return setCard({ key: p.key });
    /* Already through the line: undoing it takes a yes, since money is on it. */
    const back = [
      row.prepaid_used > 0 && row.member_id ? `${money(row.prepaid_used)} goes back on their account.` : '',
      row.credit > 0 && row.member_id ? `The ${money(row.credit)} credit comes off it.` : '',
    ].filter(Boolean).map(t => ` ${t}`).join('');
    if (!(await confirmDialog({
      title: `Undo ${p.name}’s check-in?`,
      message: `They paid ${paidLine(row)}. That comes off tonight’s list.${back}`,
      confirmLabel: 'Undo check-in',
    }))) return;
    writes.current += 1;
    const { error } = await undoCheckIn(row.id);
    writes.current += 1;
    if (error) return flash(error.message);
    if (row.member_id) adjustPrepaid(row.member_id, Number(row.prepaid_used || 0) - Number(row.credit || 0));
    setIns(s => { const m = new Map(s.byPerson); m.delete(p.key); return { ...s, byPerson: m }; });
    flash(`${p.name} is no longer checked in`);
  }

  /* Money paid ahead changes as it is spent; the next full refresh confirms it. */
  function adjustPrepaid(memberId, delta) {
    if (!memberId || !delta) return;
    setPrepaid(pre => {
      const m = pre.byId.get(memberId);
      if (!m) return pre;
      const byId = new Map(pre.byId);
      byId.set(memberId, { ...m, dinner_prepaid: cents(Number(m.dinner_prepaid || 0) + delta) });
      return { ...pre, byId };
    });
  }

  function done(row, p) {
    writes.current += 1;
    setIns(s => { const m = new Map(s.byPerson); m.set(row.person_key, row); return { ...s, byPerson: m }; });
    adjustPrepaid(row.member_id, Number(row.credit || 0) - Number(row.prepaid_used || 0));
    if (p.walkIn) setLetter(splitName(row.name).letter);   // show them where they now are on the list
    setCard(null);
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
          {dinner && (
            <button type="button" className="ci-walkin" onClick={() => setCard({ walkIn: true })}>
              <Icon d={P.plus} size={20} />Walk-in
            </button>
          )}
          <span className="ci-count"><b key={served}>{served}</b> of {total} plates here</span>
          <button type="button" className="ci-exit" onClick={() => navigate('/')} aria-label="Leave check-in"><Icon d={P.close} size={18} /></button>
        </div>
      </header>

      {!ins.ready && (
        <p className="ci-banner">Check-in isn’t set up yet. An admin needs to run supabase/dinner-checkin.sql.</p>
      )}

      {dinner === undefined && !failed ? (
        <div className="ci-empty" aria-busy="true"><span className="ci-spin" />Getting tonight’s list…</div>
      ) : dinner === undefined ? (
        <div className="ci-empty">
          <h2>Couldn’t get the <em>list</em></h2>
          <p>Check the iPad’s Wi-Fi, then try again.</p>
          <button type="button" className="ci-retry" onClick={() => { setFailed(false); loadAll(); }}>Try again</button>
        </div>
      ) : !dinner ? (
        <div className="ci-empty">
          <h2>No dinner text <em>yet</em></h2>
          <p>Once the dinner text goes out from Texting, everyone who answers shows here.</p>
        </div>
      ) : (<>
        <nav className={`ci-letters${letters.length > 26 ? ' wide' : ''}`} aria-label="First letter of their last name">
          {letters.map((L, i) => (
            <button key={L} type="button" className={`ci-letter${L === letter ? ' on' : ''}`} disabled={!byLetter.has(L)} style={{ '--i': i }}
              aria-pressed={L === letter} aria-label={byLetter.has(L) ? `Last names starting with ${L}` : `No last names start with ${L}`}
              onClick={() => setLetter(L)}>{L}</button>
          ))}
        </nav>

        <div className="ci-listhead">
          <span className="ci-listletter" key={letter}>{letter || ''}</span>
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
                    {row ? `${p.walkIn ? 'Walk-in' : 'Here'} · ${paidLine(row)}` : bal > 0 ? `${money(bal)} on account` : p.plates == null ? 'Didn’t say how many' : `${p.plates} ${platesWord(p.plates)} reserved${p.toGo ? ', to go' : ''}`}
                  </span>
                </span>
                <span className="ci-person-plates">{row ? row.plates : p.plates ?? '?'}</span>
              </button>
            );
          })}
        </div>
      </>)}

      {(open || card?.walkIn) && (
        <CheckInCard key={open ? open.key : 'walk-in'} person={open} walkIn={!!card?.walkIn}
          member={open ? memberFor(prepaid, open) : null} prepaid={prepaid} dinner={dinner}
          onList={people.filter(p => !ins.byPerson.has(p.key) && !p.walkIn)}
          hereNow={[...ins.byPerson.values()]}
          onOpenReserved={key => setCard({ key })}
          onClose={() => setCard(null)} onDone={(row, p) => done(row, p)}
          onShort={() => loadAll()}
          onWriting={() => { writes.current += 1; }}
          onAlready={name => { setCard(null); loadIns(); flash(`${name} was already checked in`); }} />
      )}

      {toast && (
        <div className="ci-toast" role="status"><Icon d={P.check} size={20} />{toast}</div>
      )}
    </div>
  );
}

/* ── Their card: someone on the list, or a walk-in ── */

/*
 * How they pay (user, 2026-10-22: "each plate is $5 but a max of $20 per
 * family … 'Cash', 'Card', and 'Check'. If user pays $20 but don't have
 * enough plates to reach the $20, then its a credit towards their account").
 * Cash, Card and Check each open the amounts; Card starts on what is due
 * ("When user hits card option, money options should appear as well in case
 * they want to credit their account"). Prepaid, for someone with money on
 * their account, pays what is due from it. The card speaks only when there is
 * something to know — credit, money still due, or no account for credit — not
 * to say a payment is fine ("Dont say paid in full").
 *
 * Simpler, and moving as one piece (user, 2026-10-22: "Change the layout of
 * the card to make it more simple … Make the animations smoother and make
 * sure every element animates"): the number of plates with "plates" as its
 * label beneath it, the amount due, the ways to pay, and Check in. The card
 * and its parts ease in and out; the number rolls as it changes; the amounts,
 * the to-go row and the notes open and close in height rather than appearing.
 */
const OPENS = { cash: true, card: true, check: true };   // these show the amounts; prepaid works its own out
const LEAVE_MS = 200;

/* A part that opens and closes in height, smoothly, and stays in the page while closed. */
function Expand({ open, className = '', children }) {
  return (
    <div className={`ci-expand${open ? ' open' : ''}${className ? ` ${className}` : ''}`} aria-hidden={!open}>
      <div className="ci-expand-inner">{children}</div>
    </div>
  );
}

function CheckInCard({ person, walkIn, member, prepaid, onList, hereNow = [], dinner, onOpenReserved, onClose, onDone, onShort, onAlready, onWriting }) {
  const [name, setName] = useState('');
  const [picked, setPicked] = useState(null);       // a walk-in found in the Directory
  const [ownKey] = useState(walkInKey);
  const reserved = walkIn ? 1 : person.plates ?? 1;
  const [plates, setPlates] = useState(reserved);
  const [go, setGo] = useState(!walkIn && person.toGo ? reserved : 0);
  const [split, setSplit] = useState(null);         // null: open only when some go home
  const [method, setMethod] = useState(null);       // 'cash' | 'card' | 'check' | 'prepaid'
  const [amount, setAmount] = useState(null);       // 5 | 10 | 15 | 20 | 'other'
  const [other, setOther] = useState('');
  const [payments, setPayments] = useState([]);     // taken already, when they pay more than one way
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [leaving, setLeaving] = useState(false);
  const lastPlates = useRef(plates);
  const rolled = plates > lastPlates.current ? 'up' : plates < lastPlates.current ? 'down' : '';
  useEffect(() => { lastPlates.current = plates; }, [plates]);

  /* Out the way it came in, then gone. */
  const leave = after => { if (leaving) return; setLeaving(true); setTimeout(after, LEAVE_MS); };
  const close = () => leave(onClose);

  useEffect(() => {
    const esc = e => { if (e.key === 'Escape') close(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  });   // eslint-disable-line react-hooks/exhaustive-deps

  /* Who this card checks in. A walk-in from the Directory is keyed by their
     record — the same on every iPad, so two can't check them in twice — not
     by their phone, which a household may share with tonight's reservation.
     Anyone typed in gets a key of their own. */
  const typed = name.trim();
  const who = walkIn
    ? { key: picked ? `member:${picked.id}` : ownKey, name: typed, plates: null, toGo: false, walkIn: true, ...splitName(typed) }
    : person;
  const payer = walkIn ? picked : member;
  const firstName = who.first || who.last || who.name || 'them';

  /* Typing a walk-in's name: anyone already on tonight's list first, then the Directory. */
  const q = typed.toLowerCase();
  const showMatches = walkIn && q.length >= 2 && !(picked && picked.name === name);
  const listMatches = showMatches ? onList.filter(p => p.name.toLowerCase().includes(q)).slice(0, 3) : [];
  const dirMatches = showMatches && prepaid.ready
    ? prepaid.list.filter(m => (m.name || '').toLowerCase().includes(q) && !listMatches.some(p => p.name.toLowerCase() === (m.name || '').toLowerCase())
        && !hereNow.some(r => (r.name || '').toLowerCase() === (m.name || '').toLowerCase() && !r.member_id)).slice(0, 4)
    : [];
  const balanceOf = m => Number(prepaid.byId.get(m.id)?.dinner_prepaid ?? m.dinner_prepaid ?? 0);
  const sharers = k => (prepaid.byPhone.get(k) || []).length;
  const isHere = m => {
    const k = last10(m.phone);
    return hereNow.some(r => r.member_id === m.id || (!r.member_id && k.length === 10 && r.person_key === k && sharers(k) <= 1));
  };
  /* Typed names of people already through the line tonight. */
  const hereMatches = showMatches ? hereNow.filter(r => !r.member_id && (r.name || '').toLowerCase().includes(q)).slice(0, 3) : [];   // Directory people show below, greyed
  const matching = listMatches.length + dirMatches.length + hereMatches.length > 0;

  /* What is due, and what is left of it after the payments already taken. */
  const due = dueFor(plates);
  const takenSoFar = cents(payments.reduce((n, p) => n + p.amount, 0));
  const remaining = cents(Math.max(0, due - takenSoFar));
  const balance = payer ? balanceOf(payer) : 0;
  const prepaidUsed = cents(payments.filter(p => p.method === 'prepaid').reduce((n, p) => n + p.amount, 0));
  const prepaidLeft = cents(Math.max(0, balance - prepaidUsed));
  const fromPrepaidNow = cents(Math.min(remaining, prepaidLeft));
  const typedAmount = amount === 'other' ? cents(Math.max(0, parseFloat(String(other).replace(/[^0-9.]/g, '')) || 0)) : amount || 0;

  /* The payment being picked: an amount for cash, card or check; prepaid at
     once, for what is left due. */
  const current = method === 'prepaid' ? (fromPrepaidNow > 0 ? { method, amount: fromPrepaidNow } : null)
    : method && amount !== null && (amount !== 'other' || String(other).trim() !== '') ? { method, amount: typedAmount }
    : null;
  const all = current ? [...payments, current] : payments;
  const paid = cents(all.reduce((n, p) => n + p.amount, 0));
  const extra = cents(Math.max(0, paid - due));           // goes on their account as credit
  const still = cents(Math.max(0, due - paid));           // left unpaid
  const fromPrepaid = cents(all.filter(p => p.method === 'prepaid').reduce((n, p) => n + p.amount, 0));
  const noAccount = extra > 0 && !payer;
  const halfPicked = !!method && !current;
  /* Ready with a payment in hand (or payments taken and nothing half picked),
     credit only for someone with an account to hold it, and — a walk-in — a name. */
  const ready = (!!current || (payments.length > 0 && !method)) && !halfPicked && !noAccount && (!walkIn || typed.length > 0);
  const ways = ['cash', 'card', 'check', ...(prepaidLeft > 0 ? ['prepaid'] : [])];
  const splitOpen = split ?? go > 0;
  const eat = plates - go;
  const after = cents(balance - fromPrepaid + extra);

  /* Card starts on what is due — the amounts stay open in case they pay more. */
  function startAt(owed) {
    if (owed <= 0) { setAmount(null); setOther(''); return; }
    if (AMOUNTS.includes(owed)) { setAmount(owed); setOther(''); } else { setAmount('other'); setOther(String(owed)); }
  }
  function pickMethod(m) {
    setError('');
    if (method === m) { setMethod(null); setAmount(null); setOther(''); return; }
    setMethod(m);
    if (m === 'card') startAt(remaining); else { setAmount(null); setOther(''); }
  }
  function pickAmount(a) {
    setError('');
    setAmount(cur => (cur === a ? null : a));
    if (a !== 'other') setOther('');
  }
  function addAnother() {
    if (!current) return;
    setPayments(ps => [...ps, current]);
    setMethod(null); setAmount(null); setOther('');
  }
  function fewer() { setPlates(n => Math.max(1, n - 1)); setGo(g => Math.min(g, plates - 1)); }
  function more() { setPlates(n => Math.min(MAX_PLATES, n + 1)); }
  function choose(m) {
    /* Their household's reservation is on tonight's list under their number:
       when it's theirs (their name, or nobody else shares the number), open it. */
    const k = last10(m.phone);
    const theirs = k.length === 10 && onList.find(p => last10(p.key) === k && (p.name.toLowerCase() === (m.name || '').toLowerCase() || sharers(k) <= 1));
    if (theirs) return onOpenReserved(theirs.key);
    setPicked(m); setName(m.name || '');
    setMethod(null); setAmount(null); setPayments([]); setError('');
  }

  async function submit() {
    if (!ready || busy) return;
    setBusy(true); setError('');
    onWriting();
    const { data, error: err } = await checkIn({ night: tonight(), dinner, person: who, plates, toGo: go, payments: all, member: payer });
    setBusy(false);
    if (err?.already) return leave(() => onAlready(who.name));
    if (err?.short) { onShort(); return setError(`${err.message}. Pay the rest another way.`); }
    if (err) return setError(err.message || 'That didn’t go through. Try again.');
    leave(() => onDone(data, who));
  }

  /* What the card has to say, if anything. */
  const note = noAccount
    ? { tone: 'amber', text: `${walkIn && !picked ? 'They aren’t picked from the Directory' : `${who.name} isn’t in the Directory`}, so there’s no account for the extra ${money(extra)}. Pick ${whole(remaining)}${walkIn && !picked ? ', or find them in the Directory above' : ''}.` }
    : extra > 0 ? { tone: 'green', text: `${money(extra)} goes on ${firstName}’s account as credit.` }
    : current && still > 0 ? { tone: 'amber', text: `${money(still)} still due.` }
    : null;
  const lastNote = useRef(note);
  if (note) lastNote.current = note;      // keeps its words while it closes
  const shownNote = note || lastNote.current;

  return (
    <div className={`ci-overlay${leaving ? ' leaving' : ''}`} onClick={close}>
      <div className="ci-card" role="dialog" aria-label={walkIn ? 'Add a walk-in' : `Check in ${person.name}`} onClick={e => e.stopPropagation()}>
        <div className="ci-card-head ci-in" style={{ '--n': 0 }}>
          {walkIn
            ? <h2>Add a <em>walk-in</em></h2>
            : <h2>{person.first && <>{person.first} </>}<em>{person.last || person.name}</em></h2>}
          {balance > 0 && (
            <span className="ci-acct" aria-label="Money on their account">
              <b>{money(balance)}</b>
              <span className={`ci-acct-after${after !== balance ? ' on' : ''}`}>→ {money(after)}</span>
              <small>on account</small>
            </span>
          )}
          <button type="button" className="ci-x" onClick={close} aria-label="Close"><Icon d={P.close} size={18} /></button>
        </div>

        {walkIn && (
          <div className="ci-name ci-in" style={{ '--n': 1 }}>
            <input value={name} onChange={e => { setName(e.target.value); if (picked && e.target.value !== picked.name) { setPicked(null); setMethod(null); setAmount(null); setPayments([]); } }}
              placeholder="First and last name" aria-label="Their name" autoFocus autoComplete="off" autoCapitalize="words" />
            <Expand open={matching}>
              <div className="ci-matches" role="listbox" aria-label="Matching names">
                {hereMatches.map(r => (
                  <button key={r.id} type="button" className="ci-match" disabled>
                    <span>{r.name}</span>
                    <em>Already here tonight</em>
                  </button>
                ))}
                {listMatches.map(p => (
                  <button key={p.key} type="button" className="ci-match" onClick={() => onOpenReserved(p.key)}>
                    <span>{p.name}</span>
                    <em>On tonight’s list · {p.plates ?? '?'} {platesWord(p.plates || 0)}</em>
                  </button>
                ))}
                {dirMatches.map(m => (
                  <button key={m.id} type="button" className="ci-match" onClick={() => choose(m)} disabled={isHere(m)}>
                    <span>{m.name}</span>
                    <em>{isHere(m) ? 'Already here tonight' : balanceOf(m) > 0 ? `${money(balanceOf(m))} on account` : 'In the Directory'}</em>
                  </button>
                ))}
              </div>
            </Expand>
          </div>
        )}

        {/* The plates: the number large, "plates" beneath it as its label */}
        <div className="ci-plates ci-in" style={{ '--n': walkIn ? 2 : 1 }}>
          <div className="ci-plates-row">
            <button type="button" className="ci-big-step" onClick={fewer} disabled={plates <= 1} aria-label="One fewer plate">−</button>
            <div className="ci-count-box" aria-live="polite">
              <span className={`ci-big-num${rolled ? ` roll-${rolled}` : ''}`} key={plates}>{plates}</span>
              <span className="ci-unit">{platesWord(plates)}</span>
            </div>
            <button type="button" className="ci-big-step" onClick={more} aria-label="One more plate">+</button>
          </div>
          <div className="ci-plates-meta">
            {!walkIn && (person.plates == null || plates !== person.plates) && (
              <span className="ci-texted">{person.plates == null ? 'Didn’t say how many' : `Texted for ${person.plates}`}</span>
            )}
            <button type="button" className={`ci-split${splitOpen ? ' on' : ''}`} aria-expanded={splitOpen}
              onClick={() => { if (splitOpen) setGo(0); setSplit(!splitOpen); }}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 8h15M15 4l4 4-4 4M20 16H5M9 12l-4 4 4 4" /></svg>
              Split
            </button>
          </div>
          <Expand open={splitOpen}>
            <div className="ci-togo" role="group" aria-label="Plates to go">
              <span className="ci-togo-label">To go</span>
              <button type="button" className="ci-step" onClick={() => setGo(g => Math.max(0, g - 1))} disabled={go === 0} aria-label="One fewer to go">−</button>
              <span className="ci-togo-n" key={go}>{go}</span>
              <button type="button" className="ci-step" onClick={() => setGo(g => Math.min(plates, g + 1))} disabled={go >= plates} aria-label="One more to go">+</button>
              <span className="ci-togo-eat">{eat} eating here</span>
            </div>
          </Expand>
        </div>

        {/* What is due, and how they pay it */}
        <div className="ci-pay ci-in" style={{ '--n': walkIn ? 3 : 2 }}>
          <div className="ci-due">
            <span className="ci-due-label">{payments.length ? 'Left to pay' : 'Due'}</span>
            <b key={payments.length ? remaining : due}>{whole(payments.length ? remaining : due)}</b>
            {plates * PLATE_PRICE > FAMILY_MAX && <span className="ci-due-how">{whole(FAMILY_MAX)} most for a family</span>}
          </div>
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
          <div className={`ci-methods n${ways.length}`} role="group" aria-label={payments.length ? 'Next payment' : 'How they pay'}>
            {ways.map(m => (
              <button key={m} type="button" className={`ci-method${method === m ? ' on' : ''}`}
                onClick={() => pickMethod(m)} aria-pressed={method === m} disabled={m === 'prepaid' && remaining <= 0 && method !== m}>
                {METHODS[m]}
              </button>
            ))}
          </div>
          <Expand open={!!OPENS[method]}>
            <div className="ci-tray" role="group" aria-label="Amount">
              {AMOUNTS.map(a => (
                <button key={a} type="button" className={`ci-tray-amt${amount === a ? ' on' : ''}`} onClick={() => pickAmount(a)} aria-pressed={amount === a}>
                  ${a}
                </button>
              ))}
              <div className={`ci-tray-other${amount === 'other' ? ' on' : ''}`}>
                {amount === 'other' ? (
                  <label>
                    <span>$</span>
                    <input value={other} onChange={e => setOther(e.target.value)} inputMode="decimal" placeholder="0" aria-label="Other amount" autoFocus={method !== 'card'} />
                  </label>
                ) : (
                  <button type="button" onClick={() => pickAmount('other')}>Other</button>
                )}
              </div>
            </div>
          </Expand>
          <Expand open={method === 'prepaid'}>
            <p className="ci-from-acct">{whole(fromPrepaidNow)} comes off the {money(prepaidLeft)} on {firstName}’s account.</p>
          </Expand>
          <Expand open={!!note}>
            <div className={`ci-status ${shownNote?.tone || ''}`}>
              <span>{shownNote?.text}</span>
              {note && note.tone === 'amber' && !noAccount && current && (
                <button type="button" className="ci-another" onClick={addAnother}>Pay the rest another way</button>
              )}
            </div>
          </Expand>
        </div>

        <Expand open={!!error}><p className="ci-error" role="alert">{error}</p></Expand>
        <div className="ci-foot ci-in" style={{ '--n': walkIn ? 4 : 3 }}>
          <button type="button" className="ci-go" onClick={submit} disabled={!ready || busy}>
            {busy ? 'Checking in…' : walkIn ? (typed ? `Check in ${firstName}` : 'Check in') : `Check in ${person.first || person.name}`}
          </button>
        </div>
      </div>
    </div>
  );
}
