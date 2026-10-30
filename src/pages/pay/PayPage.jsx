import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { P, Icon } from '../../lib/icons';
import { haptic, tapSelect, tapConfirm, tapSaved, tapFailed } from '../../lib/haptics';
import { PURPOSES, charge, connected, pressKey, centsOf, shownAmount, dollars } from '../../lib/payments';
import './PayPage.css';

/*
 * Payments (user, 2026-10-29: "create a separate page for payment processing.
 * Almost like a cash app interface users can tap to pay from iphone app"):
 * the amount, large, typed on a big keypad; what it is for, and who, if it
 * helps; then Charge. What comes back fills the screen — paid, didn't go
 * through, or, until Stripe is connected (lib/payments), not charged.
 *
 * A screen of its own, like check-in: no menu, the whole phone for the keypad.
 * On a computer the number keys, the point, Backspace and Enter work too.
 */
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'back'];

export default function PayPage() {
  const navigate = useNavigate();
  const [entry, setEntry] = useState('');
  const [purpose, setPurpose] = useState(PURPOSES[0].key);
  const [name, setName] = useState('');
  const [pressed, setPressed] = useState(null);       // the key lit by the keyboard
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);         // { status, cents, purpose, name, message }
  const nameRef = useRef(null);
  const cents = centsOf(entry);
  const live = connected();

  const press = useCallback(key => {
    haptic('light');
    setEntry(e => pressKey(e, key));
  }, []);

  async function go() {
    if (busy || cents <= 0) return;
    tapConfirm();
    setBusy(true);
    const res = await charge({ cents, purpose, name: name.trim() }).catch(err => ({ status: 'failed', message: err?.message }));
    setBusy(false);
    if (res.status === 'canceled') return;
    if (res.status === 'paid') tapSaved(); else tapFailed();
    setResult({ ...res, cents, purpose, name: name.trim() });
  }

  function again({ keep = false } = {}) {
    setResult(null);
    if (!keep) { setEntry(''); setName(''); }
  }

  /* The keyboard, while the name isn't being typed and nothing fills the screen. */
  useEffect(() => {
    const onKey = e => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (result) {
        if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); again({ keep: result.status !== 'paid' }); }
        return;
      }
      if (document.activeElement === nameRef.current) {
        if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); nameRef.current.blur(); }
        return;
      }
      const key = /^\d$/.test(e.key) ? e.key : e.key === '.' ? '.' : e.key === 'Backspace' ? 'back' : null;
      if (key) {
        e.preventDefault();
        press(key);
        setPressed(key);
        setTimeout(() => setPressed(p => (p === key ? null : p)), 120);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        go();
      } else if (e.key === 'Escape') {
        navigate(-1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const label = PURPOSES.find(p => p.key === purpose)?.label || '';
  const shown = shownAmount(entry);
  /* The figure shrinks as it grows, so "$10,000.00" still fits a phone. */
  const size = shown.length <= 4 ? 'xl' : shown.length <= 6 ? 'lg' : shown.length <= 8 ? 'md' : 'sm';

  return (
    <div className="py-page">
      <header className="py-head">
        <span className={`py-status${live ? ' on' : ''}`}><i aria-hidden />{live ? 'Stripe' : 'Stripe not connected'}</span>
        <button type="button" className="py-exit" onClick={() => navigate(-1)} aria-label="Close payments">
          <Icon d={P.close} size={20} />
        </button>
      </header>

      <main className="py-main">
        <div className="py-amount-wrap">
          <output className={`py-amount ${size}${cents ? '' : ' zero'}`} aria-live="polite" aria-label={`Amount ${dollars(cents)}`}>
            <span key={shown}>{shown}</span>
          </output>
          <div className="py-for" role="radiogroup" aria-label="What it is for">
            {PURPOSES.map(p => (
              <button key={p.key} type="button" role="radio" aria-checked={purpose === p.key}
                className={`py-chip${purpose === p.key ? ' on' : ''}`}
                onClick={() => { tapSelect(); setPurpose(p.key); }}>
                {p.label}
              </button>
            ))}
          </div>
          <input ref={nameRef} className="py-name" value={name} onChange={e => setName(e.target.value)} maxLength={80}
            placeholder="Name" aria-label="Who is paying" autoComplete="off" enterKeyHint="done" />
        </div>

        <div className="py-keys">
          {KEYS.map(k => (
            <button key={k} type="button" className={`py-key${pressed === k ? ' down' : ''}`} onClick={() => press(k)}
              aria-label={k === 'back' ? 'Delete' : k === '.' ? 'Point' : k}>
              {k === 'back' ? <Icon d={P.backspace} size={28} /> : k}
            </button>
          ))}
        </div>

        <button type="button" className="py-charge" onClick={go} disabled={!cents || busy}>
          {busy ? 'Charging…' : cents ? `Charge ${dollars(cents)}` : 'Charge'}
        </button>
      </main>

      {result && (
        <div className={`py-result ${result.status}`} role="status">
          <div className="py-result-body">
            <span className="py-result-mark">
              <Icon d={result.status === 'paid' ? P.check : result.status === 'failed' ? P.close : P.contactless} size={44} />
            </span>
            {result.status === 'paid' && <>
              <h2><b>{dollars(result.cents)}</b> <em>paid</em></h2>
              <p>{[label, result.name].filter(Boolean).join(' · ')}</p>
            </>}
            {result.status === 'failed' && <>
              <h2>Didn’t go <em>through</em></h2>
              <p>{result.message || 'The payment was declined.'} Nothing was charged.</p>
            </>}
            {result.status === 'unavailable' && <>
              <h2>Not <em>charged</em></h2>
              <p>{dollars(result.cents)} · {label}{result.name ? ` · ${result.name}` : ''}. Stripe isn’t connected yet.</p>
            </>}
          </div>
          <button type="button" className="py-charge" onClick={() => again({ keep: result.status !== 'paid' })} autoFocus>
            {result.status === 'paid' ? 'New charge' : result.status === 'failed' ? 'Try again' : 'Back'}
          </button>
        </div>
      )}
    </div>
  );
}
