import { useState, useRef } from 'react';
import { P, Icon } from '../lib/icons';
import { useIsMobile } from '../lib/useIsMobile';
import FloatingList from './FloatingList';

/*
 * Pillar's own date picker, for every form sheet (user, 2026-10-21: "make sure
 * we use our calendar design") — never the browser's popup, which looks
 * different in every browser and nothing like the rest of Pillar.
 *
 * A field that reads "Wed, Oct 21, 2026"; pressed, it opens a month of round
 * days with Today and Clear. On a computer the month floats over everything
 * under the field; on a phone it opens in the sheet itself.
 *
 *   value / onChange   an ISO date, "" for none
 *   openOn             the month to show when there is no value yet
 *   min                days before it are shown but can't be picked
 *   float              always float the month, even on a phone — for a field with no room
 *                      under it, like the clock's pill beside Send on the prayer list
 */
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const monthOf = v => {
  const m = String(v || '').match(/^(\d{4})-(\d{2})/);
  return m ? new Date(+m[1], +m[2] - 1, 1) : null;
};
const pretty = v => {
  const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  return new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString('en-US',
    { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
};

export default function DateField({ label, value, onChange, placeholder = 'Pick a date…', openOn = '', min = '', required = false, float = false }) {
  const [open, setOpen] = useState(false);
  const trigRef = useRef(null);
  const isMobile = useIsMobile();
  const floating = float || !isMobile;
  const [view, setView] = useState(() => {
    const now = new Date();
    return monthOf(value) || monthOf(openOn) || new Date(now.getFullYear(), now.getMonth(), 1);
  });

  function toggle() {
    /* Opening goes to the chosen day's month, or the one it should start from. */
    if (!open) { const m = monthOf(value) || monthOf(openOn); if (m) setView(m); }
    setOpen(o => !o);
  }
  const pick = v => { onChange(v); setOpen(false); };

  const today = iso(new Date());
  const first = new Date(view.getFullYear(), view.getMonth(), 1);
  const daysInMonth = new Date(view.getFullYear(), view.getMonth() + 1, 0).getDate();
  const cells = [...Array(first.getDay()).fill(null), ...Array.from({ length: daysInMonth }, (_, i) => i + 1)];
  const shift = n => setView(v => new Date(v.getFullYear(), v.getMonth() + n, 1));

  const month = (
    <>
      <div className="cdp-head">
        <button type="button" className="cdp-nav" onClick={() => shift(-1)} aria-label="Previous month"><Icon d={P.chevL} size={18} /></button>
        <span className="cdp-month">{view.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}</span>
        <button type="button" className="cdp-nav" onClick={() => shift(1)} aria-label="Next month"><Icon d={P.chevR} size={18} /></button>
      </div>
      <div className="cdp-grid cdp-dow">
        {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, i) => <span key={i}>{d}</span>)}
      </div>
      <div className="cdp-grid">
        {cells.map((d, i) => {
          if (!d) return <span key={`b${i}`} />;
          const dv = iso(new Date(view.getFullYear(), view.getMonth(), d));
          return (
            <button type="button" key={dv} disabled={!!min && dv < min}
              className={`cdp-day ${dv === value ? 'sel' : ''} ${dv === today ? 'today' : ''}`}
              onClick={() => pick(dv)}>
              {d}
            </button>
          );
        })}
      </div>
      <div className="cdp-foot">
        <button type="button" className="cdp-link" disabled={!!min && today < min}
          onClick={() => { pick(today); setView(new Date(new Date().getFullYear(), new Date().getMonth(), 1)); }}>Today</button>
        {value && !required && <button type="button" className="cdp-link danger" onClick={() => pick('')}>Clear</button>}
      </div>
    </>
  );

  return (
    <div className="field-group">
      {label && <span>{label}</span>}
      <button type="button" ref={trigRef} className={`cdp-trigger ${open ? 'open' : ''}`} onClick={toggle}
        aria-expanded={open} aria-label={label ? `${label}: ${value ? pretty(value) : 'none'}` : undefined}
        onBlur={() => { if (floating) setTimeout(() => setOpen(false), 120); }}>
        <Icon d={P.calendar} size={16} />
        <span className={value ? '' : 'cdp-placeholder'}>{value ? pretty(value) : placeholder}</span>
        <Icon d={P.chevron} size={16} className="cdp-caret" />
      </button>
      {open && (floating
        ? <FloatingList anchor={trigRef} open className="cdp-panel" maxHeight={440} minWidth={344}>{month}</FloatingList>
        : <div className="cdp-panel">{month}</div>)}
    </div>
  );
}
