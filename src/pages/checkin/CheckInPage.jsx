import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { P, Icon } from '../../lib/icons';
import { confirmDialog } from '../../lib/dialog';
import { useCountUp } from '../../lib/useCountUp';
import {
  fetchDinners, reservations, fetchPrepaid, memberFor, fetchCheckins, checkIn, undoCheckIn,
  walkIns, walkInKey, splitName, last10, tonight, paidLine, money, whole, cents, platesWord, METHODS, AMOUNTS,
  dueFor, dinnerDay, toGoLine,
} from '../../lib/dinnerCheckin';
import './CheckIn.css';

/*
 * Dinner check-in, on the church iPad (user, 2026-10-22: "Now build it for
 * ipad. Like an internal or web based thing. Just this system though").
 *
 * The page alone — no menu around it — as drawn on the Dinner Check-in canvas:
 * tap the first letter of their last name, tap them, and their card comes up
 * with the plates they texted for as one large number (− and + beside it, and
 * To Go for plates to go), what they paid — $5, $10, $15, $20 or Other, the
 * chosen box opening downward with Prepaid, Cash, Card or Check, and more than
 * one payment if they pay two ways — and Check in. Money paid ahead shows at
 * the top right of the card and comes off as they pay with it.
 *
 * Plates to go have their own screen for the kitchen's iPad (KitchenPage),
 * opened from the "to go" pill at the top.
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
  const shown = useRef(null);                           // the dinner the list was made from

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
    const res = await fetchDinners({ keep: true }).catch(() => ({ dinners: [], error: true }));
    if (!res.error) {
      const d = res.dinners[0] || null;
      /* The same dinner as last time, nothing about it changed: the list stays as it is. */
      if (loaded.current && d === shown.current) return loadIns();
      loaded.current = true;
      shown.current = d;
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
  let served = 0, total = 0, toGo = 0;
  for (const p of reserved) total += p.plates || 1;
  for (const r of ins.byPerson.values()) {
    served += r.plates || 0;
    toGo += r.to_go || 0;
    if (!reserved.some(p => p.key === r.person_key)) total += r.plates || 0;   // a walk-in's plates count too
  }

  const open = card?.key ? people.find(p => p.key === card.key) : null;
  const day = dinnerDay(dinner);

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
          <h1 className="ci-title">{day} <em>Dinner</em></h1>
        </div>
        <div className="ci-head-r">
          {dinner && (
            <button type="button" className="ci-walkin" onClick={() => setCard({ walkIn: true })}>
              <Icon d={P.plus} size={20} />Walk-in
            </button>
          )}
          {/* The kitchen's screen: open it on the kitchen's iPad and leave it there. */}
          <button type="button" className="ci-walkin ci-kitchen" onClick={() => navigate('/checkin/kitchen')}
            aria-label={`${toGo} ${platesWord(toGo)} to go. Open the kitchen’s to-go screen.`}>
            <b key={toGo}>{toGo}</b> to go<Icon d={P.chevR} size={20} />
          </button>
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
                    {row ? `${p.walkIn ? 'Walk-in' : 'Here'} · ${paidLine(row)}` : bal > 0 ? `${money(bal)} on account` : p.plates == null ? 'Didn’t say how many' : `${p.plates} ${platesWord(p.plates)} reserved${toGoLine(p)}`}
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
 * The card, made for anyone to work (user, 2026-10-22: "It has to be SO
 * simple that an 80 year old can do it"), everything down the middle: who it
 * is; how many plates, large; what is due, one large number; three large ways
 * to pay, and Use Prepay in green with what they have when they have some;
 * then To Go, a pill that turns into − 1 + (under the plates it read as the
 * number's label), and No charge the same, either side of Check in. Nothing
 * small, nothing hidden.
 *
 * Paying (user, 2026-10-22: "Simplify the cash, card, and check feature. Make
 * the 'Due: $20' adaptive to the users action … the due amount should turn a
 * orangeish color to signal an amount is still due … replace that with the
 * payment methods that have been hit"): each way to pay holds one amount. Tap
 * Cash and it pulls out at the bottom, like liquid, into a drawer of amounts
 * (user, 2026-10-22: "Almost like the option pulls out at the bottom to
 * reveal. Liquid like"); tap $10 and it is taken — Due counts down to
 * what is left, orange while something is, green once nothing is. Card works
 * the same — tap Card, then the amount (user, 2026-10-22: "Change it where the
 * user has to hit 'Card' then a dollar amount instead of automatically
 * deducting"). Paying more than is due puts the rest on their account as credit,
 * or — the × on the credit — gives it back to them as change.
 * Paying two ways is tapping two of them, and each one paid shows by Due with
 * an × to take it off.
 *
 * $5 a plate, $20 at most a family (dueFor; the database works it out the same).
 */
const LEAVE_MS = 200;
const HOLDS = ['cash', 'card', 'check'];   // ways to pay that take an amount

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
  /* As many to go as they asked for — "6 dine-in, 1 to-go" opens on 1, not 7 — or all of them when
     they asked without a number. */
  const reservedGo = !walkIn && person.askedToGo ? Math.min(person.toGo ?? reserved, reserved) : 0;
  const [go, setGo] = useState(reservedGo);
  const [toGoOpen, setToGoOpen] = useState(!walkIn && !!person.askedToGo);
  const goAsReserved = toGoOpen && reservedGo > 0 && go === reservedGo;   // still what they reserved
  /* No charge (user, 2026-10-29: "The button acts just like to-go but is for, 'No charge' plates.
     It counts the number of plates they are not charged for. If clicked, it does not go to to-go
     screen. Its just for accounting purposes"): plates given free, kept on the check-in and taken
     off what is due. Nothing of it reaches the kitchen. */
  const [free, setFree] = useState(0);
  const [freeOpen, setFreeOpen] = useState(false);
  const [amounts, setAmounts] = useState({ cash: null, card: null, check: null });   // what each way took
  const [usePrepaid, setUsePrepaid] = useState(false);
  const [changeFor, setChangeFor] = useState(null);   // the amount over that goes back as change, not credit
  const [open, setOpen] = useState(null);           // the way to pay whose amounts are showing
  const [from, setFrom] = useState('cash');          // the way the drawer last came out of, to close back into
  const [typing, setTyping] = useState({});         // an Other amount being typed, by way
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
  const hereMatches = showMatches ? hereNow.filter(r => !r.member_id && (r.name || '').toLowerCase().includes(q)).slice(0, 3) : [];   // Directory people show below, greyed
  const matching = listMatches.length + dirMatches.length + hereMatches.length > 0;

  /* The money: the plates charged for, less any given free. Prepaid covers whatever the other ways
     leave, as far as it goes. */
  const due = dueFor(plates - free);
  const balance = payer ? balanceOf(payer) : 0;
  const handPaid = cents(HOLDS.reduce((n, m) => n + (amounts[m] || 0), 0));
  const prepaidAmt = usePrepaid ? cents(Math.min(balance, Math.max(0, due - handPaid))) : 0;
  const paid = cents(handPaid + prepaidAmt);
  const left = cents(Math.max(0, due - paid));
  const over = cents(Math.max(0, paid - due));
  /* Paying over puts the rest on their account as credit — unless the × on
     the credit gives it back as change instead (user, 2026-10-22: "Just in
     case the person wants change back instead of crediting their account").
     That holds for this much over; paying differently, or a plate more or
     fewer, asks again. */
  const change = changeFor === over ? over : 0;
  const extra = cents(over - change);                     // goes on their account as credit
  const noAccount = extra > 0 && !payer;
  /* Change comes out of the cash first, then a check, then a card: what is
     recorded is what the church keeps; by Due, what they handed over. */
  const kept = {};
  let back = change;
  for (const m of ['cash', 'check', 'card']) {
    const off = Math.min(amounts[m] || 0, back);
    kept[m] = cents((amounts[m] || 0) - off);
    back = cents(back - off);
  }
  const fromPrepaid = prepaidAmt > 0 ? [{ method: 'prepaid', amount: prepaidAmt }] : [];
  const handed = [...HOLDS.filter(m => amounts[m] > 0).map(m => ({ method: m, amount: amounts[m] })), ...fromPrepaid];
  const payments = [...HOLDS.filter(m => kept[m] > 0).map(m => ({ method: m, amount: kept[m] })), ...fromPrepaid];
  const tone = paid === 0 ? '' : left > 0 ? 'owed' : 'covered';
  const shownLeft = useCountUp(left, 500);
  /* Something paid — or nothing due, every plate given free. */
  const ready = (payments.length > 0 || due === 0) && !noAccount && (!walkIn || typed.length > 0);

  function setAmount(m, a) { setAmounts(x => ({ ...x, [m]: a })); setChangeFor(null); setError(''); }
  function tapWay(m) {
    setError('');
    if (m === 'prepaid') { setUsePrepaid(u => !u); setChangeFor(null); setOpen(null); return; }
    if (open === m) { setOpen(null); return; }
    setFrom(m);
    /* From closed, the shape first moves under this way, unseen, and pulls
       out a frame later — so it doesn't slide over from the last one. */
    if (!open && from !== m) requestAnimationFrame(() => requestAnimationFrame(() => setOpen(m)));
    else setOpen(m);
  }
  function tapAmount(a) {
    const m = open;
    if (!m) return;
    if (a === 'other') { setTyping(t => ({ ...t, [m]: amounts[m] && !AMOUNTS.includes(amounts[m]) ? String(amounts[m]) : '' })); setAmount(m, null); return; }
    setTyping(t => ({ ...t, [m]: undefined }));
    setAmount(m, a);
    setOpen(null);                                      // taken: the amounts tuck away
  }
  /* The × on a payment by Due takes just that one off. */
  function takeOff(m) {
    setError('');
    if (m === 'prepaid') { setUsePrepaid(false); return; }
    setTyping(t => ({ ...t, [m]: undefined }));
    setAmount(m, null);
  }
  function typeOther(v) {
    setTyping(t => ({ ...t, [open]: v }));
    const n = cents(Math.max(0, parseFloat(String(v).replace(/[^0-9.]/g, '')) || 0));
    setAmount(open, n > 0 ? n : null);
  }
  function startOver() {
    setAmounts({ cash: null, card: null, check: null }); setUsePrepaid(false); setChangeFor(null); setOpen(null); setTyping({}); setError('');
  }
  function fewer() { setPlates(n => Math.max(1, n - 1)); setGo(g => Math.min(g, plates - 1)); setFree(f => Math.min(f, plates - 1)); }
  function more() { setPlates(n => Math.min(MAX_PLATES, n + 1)); }
  function toggleToGo() { if (toGoOpen) setGo(0); else if (go === 0) setGo(1); setToGoOpen(!toGoOpen); }
  function lessToGo() { if (go <= 1) { setGo(0); setToGoOpen(false); } else setGo(go - 1); }   // none to go closes it
  function toggleFree() { if (freeOpen) setFree(0); else if (free === 0) setFree(1); setFreeOpen(!freeOpen); }
  function lessFree() { if (free <= 1) { setFree(0); setFreeOpen(false); } else setFree(free - 1); }   // none free closes it
  function choose(m) {
    /* Their household's reservation is on tonight's list under their number:
       when it's theirs (their name, or nobody else shares the number), open it. */
    const k = last10(m.phone);
    const theirs = k.length === 10 && onList.find(p => last10(p.key) === k && (p.name.toLowerCase() === (m.name || '').toLowerCase() || sharers(k) <= 1));
    if (theirs) return onOpenReserved(theirs.key);
    setPicked(m); setName(m.name || '');
    startOver();
  }

  async function submit() {
    if (!ready || busy) return;
    setBusy(true); setError('');
    onWriting();
    const { data, error: err } = await checkIn({ night: tonight(), dinner, person: who, plates, toGo: go, payments, member: payer, noCharge: free });
    setBusy(false);
    if (err?.already) return leave(() => onAlready(who.name));
    if (err?.short) { onShort(); return setError(`${err.message}. Pay the rest another way.`); }
    if (err) return setError(err.message || 'That didn’t go through. Try again.');
    leave(() => onDone(data, who));
  }

  const isOther = m => typing[m] !== undefined || (amounts[m] != null && !AMOUNTS.includes(amounts[m]));

  return (
    <div className={`ci-overlay${leaving ? ' leaving' : ''}`} onClick={close}>
      <div className="ci-card" role="dialog" aria-label={walkIn ? 'Add a walk-in' : `Check in ${person.name}`} onClick={e => e.stopPropagation()}>

        {/* Who */}
        <div className="ci-card-head ci-in" style={{ '--n': 0 }}>
          {walkIn
            ? <h2>Add a <em>walk-in</em></h2>
            : <h2>{person.first && <>{person.first} </>}<em>{person.last || person.name}</em></h2>}
          <button type="button" className="ci-x" onClick={close} aria-label="Close"><Icon d={P.close} size={20} /></button>
        </div>

        {walkIn && (
          <div className="ci-name ci-in" style={{ '--n': 1 }}>
            <input value={name} onChange={e => { setName(e.target.value); if (picked && e.target.value !== picked.name) { setPicked(null); startOver(); } }}
              placeholder="First and last name" aria-label="Their name" autoFocus autoComplete="off" autoCapitalize="words" />
            <Expand open={matching}>
              <div className="ci-matches" role="listbox" aria-label="Matching names">
                {hereMatches.map(r => (
                  <button key={r.id} type="button" className="ci-match" disabled>
                    <span>{r.name}</span><em>Already here tonight</em>
                  </button>
                ))}
                {listMatches.map(p => (
                  <button key={p.key} type="button" className="ci-match" onClick={() => onOpenReserved(p.key)}>
                    <span>{p.name}</span><em>On tonight’s list · {p.plates ?? '?'} {platesWord(p.plates || 0)}</em>
                  </button>
                ))}
                {dirMatches.map(m => (
                  <button key={m.id} type="button" className="ci-match" onClick={() => choose(m)} disabled={isHere(m)}>
                    <span>{m.name}</span>
                    <em>{isHere(m) ? 'Already here tonight' : balanceOf(m) > 0 ? `${money(balanceOf(m))} prepaid` : 'In the Directory'}</em>
                  </button>
                ))}
              </div>
            </Expand>
          </div>
        )}

        {/* How many plates */}
        <div className="ci-plates ci-in" style={{ '--n': walkIn ? 2 : 1 }}>
          <div className="ci-plates-row">
            <button type="button" className="ci-big-step" onClick={fewer} disabled={plates <= 1} aria-label="One fewer plate">−</button>
            <div className="ci-count-box" aria-live="polite">
              <span className={`ci-big-num${rolled ? ` roll-${rolled}` : ''}`} key={plates}>{plates}</span>
              <span className="ci-unit">{platesWord(plates)}</span>
            </div>
            <button type="button" className="ci-big-step" onClick={more} aria-label="One more plate">+</button>
          </div>
          {!walkIn && (person.plates == null || plates !== person.plates) && (
            <span className="ci-texted">{person.plates == null ? 'Didn’t say how many' : `Texted for ${person.plates}`}</span>
          )}
          {/* What they texted, when it asked for any to go or couldn't be read for certain. */}
          {!walkIn && (person.askedToGo || person.sure === false) && person.said?.length > 0 && (
            <q className="ci-said">{person.said.slice(-2).join(' · ')}</q>
          )}
        </div>

        {/* What is due — it counts down as they pay — and what they've paid */}
        <div className="ci-pay ci-in" style={{ '--n': walkIn ? 3 : 2 }}>
          <div className="ci-due-row">
            <div className={`ci-due ${tone}`}>
              <span className="ci-due-label">Due</span>
              <b aria-live="polite">{whole(shownLeft)}</b>
            </div>
            <div className="ci-paid">
              {handed.map(p => (
                <span key={p.method} className="ci-paid-item">
                  {METHODS[p.method]} <b>{whole(p.amount)}</b>
                  <button type="button" className="ci-paid-x" onClick={() => takeOff(p.method)} aria-label={`Take off ${METHODS[p.method]} ${whole(p.amount)}`}>
                    <Icon d={P.close} size={16} />
                  </button>
                </span>
              ))}
              {extra > 0 && (
                <span className={`ci-paid-item ${noAccount ? 'warn' : 'credit'}`}>
                  {noAccount ? `No account for ${whole(extra)} extra` : `+${whole(extra)} credit`}
                  <button type="button" className="ci-paid-x" onClick={() => setChangeFor(over)} aria-label={`Give the ${whole(extra)} back as change instead`}>
                    <Icon d={P.close} size={16} />
                  </button>
                </span>
              )}
              {change > 0 && <span className="ci-paid-item change">Give <b>{whole(change)}</b> back</span>}
            </div>
          </div>

          {/* The ways to pay. The one tapped pulls out at the bottom into a
              drawer of amounts, as one liquid shape: two blobs — the way, and
              the drawer — drawn behind the buttons and melted together by the
              goo filter below, so they neck and run into each other as they
              move. */}
          <div className={`ci-ways-wrap${open ? ' pulled' : ''}`} style={{ '--cols': balance > 0 ? 4 : 3, '--k': HOLDS.indexOf(from) }}>
            <div className="ci-goo" aria-hidden><i className="ci-goo-tab" /><i className="ci-goo-drawer" /></div>
            <div className="ci-ways" role="group" aria-label="How they pay">
              {HOLDS.map(m => (
                <button key={m} type="button" className={`ci-way${open === m ? ' open' : ''}${amounts[m] > 0 ? ' has' : ''}`}
                  onClick={() => tapWay(m)} aria-expanded={open === m}>
                  {METHODS[m]}
                </button>
              ))}
              {balance > 0 && (
                <button type="button" className={`ci-way prepay${usePrepaid ? ' on' : ''}`} onClick={() => tapWay('prepaid')} aria-pressed={usePrepaid}>
                  <span>Use Prepay</span>
                  <small>{usePrepaid ? `${money(cents(balance - prepaidAmt))} left after` : `${money(balance)} prepaid`}</small>
                </button>
              )}
            </div>
            <Expand open={!!open} className="ci-drawer">
              <div className="ci-amts" role="group" aria-label={`${METHODS[from]} amount`}>
                {AMOUNTS.map((a, i) => (
                  <button key={a} type="button" style={{ '--i': i }} onClick={() => tapAmount(a)} tabIndex={open ? undefined : -1}
                    className={`ci-amt${open && amounts[open] === a && !isOther(open) ? ' on' : ''}`}>
                    ${a}
                  </button>
                ))}
                {open && isOther(open) ? (
                  <label className="ci-amt on typed" style={{ '--i': AMOUNTS.length }}>
                    <span>$</span>
                    <input value={typing[open] ?? String(amounts[open] ?? '')} onChange={e => typeOther(e.target.value)} inputMode="decimal" placeholder="0" aria-label="Other amount" autoFocus />
                  </label>
                ) : (
                  <button type="button" className="ci-amt other" style={{ '--i': AMOUNTS.length }} onClick={() => tapAmount('other')} tabIndex={open ? undefined : -1}>
                    Other
                  </button>
                )}
              </div>
            </Expand>
          </div>
          <svg className="ci-goo-defs" width="0" height="0" aria-hidden focusable="false">
            <filter id="ci-goo" x="-10%" y="-50%" width="120%" height="250%" colorInterpolationFilters="sRGB">
              <feGaussianBlur in="SourceGraphic" stdDeviation="7" />
              <feColorMatrix values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 24 -10" />
            </filter>
          </svg>
        </div>

        <Expand open={!!error}><p className="ci-error" role="alert">{error}</p></Expand>
        <div className="ci-foot ci-in" style={{ '--n': walkIn ? 4 : 3 }}>
          {/* To Go: a pill that, tapped, turns into how many to go with − and +. Green with a tick
              while it holds what they reserved: nothing more to do with it (user, 2026-10-28:
              "signify that to go has already been entered and that they dont need to do anything
              else with to-go"). */}
          <div className={`ci-togo${toGoOpen ? ' on' : ''}${goAsReserved ? ' reserved' : ''}`}>
            <button type="button" className="ci-togo-btn" onClick={toggleToGo} aria-hidden={toGoOpen || undefined} tabIndex={toGoOpen ? -1 : undefined}>To Go</button>
            <div className="ci-togo-step" role="group" aria-label="Plates to go" aria-hidden={!toGoOpen || undefined}>
              <button type="button" className="ci-step" onClick={lessToGo} tabIndex={toGoOpen ? undefined : -1} aria-label="One fewer to go">−</button>
              <span className="ci-togo-n"><b key={go}>{go}</b><small>{goAsReserved && <Icon d={P.check} size={14} />}to go</small></span>
              <button type="button" className="ci-step" onClick={() => setGo(g => Math.min(plates, g + 1))} disabled={go >= plates}
                tabIndex={toGoOpen ? undefined : -1} aria-label="One more to go">+</button>
            </div>
          </div>
          <button type="button" className="ci-go" onClick={submit} disabled={!ready || busy}>
            {busy ? 'Checking in…' : walkIn ? (typed ? `Check in ${firstName}` : 'Check in') : `Check in ${person.first || person.name}`}
          </button>
          {/* No charge: the same pill on the other side, for plates given free. */}
          <div className={`ci-togo ci-free${freeOpen ? ' on' : ''}`}>
            <button type="button" className="ci-togo-btn" onClick={toggleFree} aria-hidden={freeOpen || undefined} tabIndex={freeOpen ? -1 : undefined}>No charge</button>
            <div className="ci-togo-step" role="group" aria-label="Plates given free" aria-hidden={!freeOpen || undefined}>
              <button type="button" className="ci-step" onClick={lessFree} tabIndex={freeOpen ? undefined : -1} aria-label="One fewer given free">−</button>
              <span className="ci-togo-n"><b key={free}>{free}</b><small>no charge</small></span>
              <button type="button" className="ci-step" onClick={() => setFree(f => Math.min(plates, f + 1))} disabled={free >= plates}
                tabIndex={freeOpen ? undefined : -1} aria-label="One more given free">+</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
