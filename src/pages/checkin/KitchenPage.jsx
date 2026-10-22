import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { P, Icon } from '../../lib/icons';
import { fetchCheckins, watchCheckins, markToGoDone, tonight } from '../../lib/dinnerCheckin';
import './CheckIn.css';

/*
 * The kitchen's iPad (user, 2026-10-22: "a pill that shows number of to go
 * plates. When clicked, it goes to an empty screen and immediately and
 * automatically updates when someone presses to go plate so that the kitchen
 * can see it. We will have two ipads. One for checking in people and the
 * other in the kitchen looking at to go orders").
 *
 * Opened from the "to go" pill on check-in: everyone checked in tonight with
 * plates to go, newest first, how many plates large. One arrives the moment
 * the line's iPad checks them in (Realtime, through supabase/dinner-realtime.sql),
 * lit green for a few seconds; a read every few seconds backs that up, and an
 * undone check-in drops off. It counts as part of check-in, so the kitchen's
 * iPad isn't asked for the PIN or reloaded by a new version mid-dinner
 * (App.jsx, AuthContext, autoUpdate), and the screen is kept awake.
 *
 * Double-tapping an order marks it ready (user, 2026-10-22: "add a double tap
 * to complete a to go plate on to go page"): it moves to the end, faded, with
 * a tick, and is kept on the check-in (supabase/dinner-togo-done.sql) so a
 * reload or another screen shows it too. Double-tapping it again brings it back.
 */
const REFRESH = 4000;
const FRESH_MS = 6000;
const DOUBLE_TAP_MS = 400;

const timeOf = iso => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

/* Still to make first, newest at the top; then the ready ones, last made first. */
function inOrder(list) {
  const open = list.filter(o => !o.to_go_done_at).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  const ready = list.filter(o => o.to_go_done_at).sort((a, b) => String(b.to_go_done_at).localeCompare(String(a.to_go_done_at)));
  return [...open, ...ready];
}

export default function KitchenPage() {
  const navigate = useNavigate();
  const [night, setNight] = useState(tonight);
  const [orders, setOrders] = useState(null);           // null: the first read is on its way
  const [failed, setFailed] = useState(false);
  const [problem, setProblem] = useState('');           // a ready mark that didn't save
  const [fresh, setFresh] = useState(() => new Set());   // just arrived: lit for a few seconds
  const seen = useRef(null);                            // the ones already showing; null before the first read
  const busy = useRef(false);
  const again = useRef(false);
  const writes = useRef(0);                             // bumped as each ready mark saves
  const marking = useRef(0);                            // ready marks still saving
  const lastTap = useRef({ id: null, at: 0 });
  const timers = useRef([]);

  /* One read at a time; a change that lands mid-read reads once more after.
     A read that ends while a ready mark is saving, or began before one
     saved, is dropped — the mark reads again once it has saved. */
  const load = useCallback(async () => {
    if (busy.current) { again.current = true; return; }
    busy.current = true;
    const n = tonight();
    const w = writes.current;
    const r = await fetchCheckins(n).catch(error => ({ error }));
    busy.current = false;
    const dropped = marking.current > 0 || w !== writes.current;
    if (dropped) {
      again.current = again.current || marking.current === 0;   // saved since: read once more now
    } else if (!r.error) {
      const list = inOrder([...r.byPerson.values()].filter(o => Number(o.to_go) > 0));
      const added = seen.current ? list.filter(o => !seen.current.has(o.id)).map(o => o.id) : [];
      if (added.length) {
        setFresh(f => new Set([...f, ...added]));
        timers.current.push(setTimeout(() => setFresh(f => { const s = new Set(f); added.forEach(id => s.delete(id)); return s; }), FRESH_MS));
      }
      seen.current = new Set(list.map(o => o.id));
      setOrders(list); setNight(n); setFailed(false);
    } else if (!seen.current) {
      setFailed(true);
    }
    if (again.current) { again.current = false; load(); }
  }, []);

  useEffect(() => {
    load();
    const stop = watchCheckins(load);
    const every = setInterval(load, REFRESH);
    const back = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', back);
    const pending = timers.current;
    return () => { stop(); clearInterval(every); document.removeEventListener('visibilitychange', back); pending.forEach(clearTimeout); };
  }, [load]);

  /* A screen to glance at: kept from sleeping where the iPad allows it. */
  useEffect(() => {
    let held = null, gone = false;
    const hold = async () => {
      if (document.visibilityState !== 'visible' || !navigator.wakeLock) return;
      try { held = await navigator.wakeLock.request('screen'); if (gone) held.release(); } catch { /* not offered: the iPad's Auto-Lock decides */ }
    };
    hold();
    document.addEventListener('visibilitychange', hold);
    return () => { gone = true; document.removeEventListener('visibilitychange', hold); held?.release?.(); };
  }, []);

  /* Two taps on the same order, close together: ready, or back to make. It
     shows at once; if it doesn't save, it goes back and says so. */
  async function tap(o) {
    const now = Date.now();
    const twice = lastTap.current.id === o.id && now - lastTap.current.at < DOUBLE_TAP_MS;
    lastTap.current = twice ? { id: null, at: 0 } : { id: o.id, at: now };
    if (!twice) return;
    const done = !o.to_go_done_at;
    const mark = at => setOrders(list => inOrder((list || []).map(x => (x.id === o.id ? { ...x, to_go_done_at: at } : x))));
    setProblem('');
    marking.current += 1;
    mark(done ? new Date().toISOString() : null);
    const { error } = await markToGoDone(o.id, done).catch(e => ({ error: e }));
    marking.current -= 1;
    writes.current += 1;
    if (error) {
      mark(o.to_go_done_at || null);
      setProblem(error.message || 'That didn’t save. Double-tap it again.');
    }
    load();
  }

  const list = orders || [];
  const plates = list.reduce((n, o) => n + (o.to_go_done_at ? 0 : Number(o.to_go || 0)), 0);
  const ready = list.filter(o => o.to_go_done_at).length;
  const weekday = new Date(`${night}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long' });

  return (
    <div className="ci-page">
      <header className="ci-head">
        <div className="ci-head-l">
          <span className="ci-pill kt-live"><i aria-hidden />Kitchen · updates on its own</span>
          <h1 className="ci-title">{weekday} <em>to go</em></h1>
        </div>
        <div className="ci-head-r">
          {ready > 0 && <span className="kt-ready-count"><Icon d={P.check} size={18} /><b>{ready}</b> ready</span>}
          <span className="ci-count"><b key={plates}>{plates}</b> {plates === 1 ? 'plate' : 'plates'} to go</span>
          <button type="button" className="ci-exit" onClick={() => navigate('/checkin')} aria-label="Back to check-in"><Icon d={P.close} size={18} /></button>
        </div>
      </header>

      {problem && <p className="ci-banner" role="alert">{problem}</p>}

      {orders === null && !failed ? (
        <div className="ci-empty" aria-busy="true"><span className="ci-spin" />Getting tonight’s to-go plates…</div>
      ) : orders === null ? (
        <div className="ci-empty">
          <h2>Couldn’t get the <em>orders</em></h2>
          <p>Check the iPad’s Wi-Fi. This keeps trying on its own.</p>
        </div>
      ) : orders.length === 0 ? (
        <div className="ci-empty">
          <h2>No to-go plates <em>yet</em></h2>
          <p>They show here the moment someone is checked in with plates to go.</p>
        </div>
      ) : (<>
        <p className="kt-hint">Double-tap a plate when it’s ready. Double-tap again to bring it back.</p>
        <div className="kt-orders" aria-live="polite">
          {orders.map((o, i) => (
            <button key={o.id} type="button" onClick={() => tap(o)} style={{ '--d': `${Math.min(i, 12) * 30}ms` }}
              className={`kt-order${fresh.has(o.id) ? ' fresh' : ''}${o.to_go_done_at ? ' done' : ''}`}
              aria-pressed={!!o.to_go_done_at}
              aria-label={`${o.name || 'Walk-in'}, ${o.to_go} to go${o.to_go_done_at ? ', ready' : ''}. Double-tap to ${o.to_go_done_at ? 'bring it back' : 'mark it ready'}.`}>
              <span className="kt-top">
                <span className="kt-n">{o.to_go}<small>to go</small></span>
                {o.to_go_done_at && <span className="kt-tick"><Icon d={P.check} size={18} />Ready</span>}
              </span>
              <span className="kt-who">
                <b>{o.name || 'Walk-in'}</b>
                <span>
                  {o.to_go_done_at ? `Ready ${timeOf(o.to_go_done_at)}` : timeOf(o.created_at)}
                  {!o.to_go_done_at && o.plates > o.to_go ? ` · ${o.plates - o.to_go} eating in` : ''}
                </span>
              </span>
            </button>
          ))}
        </div>
      </>)}
    </div>
  );
}
