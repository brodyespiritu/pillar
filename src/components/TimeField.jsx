import { useState, useRef, useMemo, useEffect, useLayoutEffect } from 'react';
import { useIsMobile } from '../lib/useIsMobile';
import FloatingList from './FloatingList';

/*
 * A quick time field (user, 2026-10-21: "change the time design to match our
 * new design and something more efficient. So user can be really quick with it").
 *
 * Type the way people say it — "6p", "630", "6:30pm", "18:30" — and the list
 * under the field narrows to match as you go; Enter takes the top one, the
 * arrows move through them. Or just open it and pick: times every 15 minutes,
 * already scrolled to the one that matters. An end time lists only the times
 * after the start, each with how long that makes it ("7:00 PM · 1 hr").
 *
 * On a phone it is the phone's own time wheel, which is already quick there.
 * Values are "HH:MM" (24-hour); "" is no time.
 */
export const toMin = t => { if (!t) return null; const [h, m] = String(t).split(':').map(Number); return h * 60 + (m || 0); };
export const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const label12 = m => { const h = Math.floor(m / 60), mm = m % 60; return `${h % 12 || 12}:${String(mm).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const show = v => (v ? label12(toMin(v)) : '');
const norm = s => String(s || '').toLowerCase().replace(/[^0-9apm]/g, '');
const dur = n => (n < 60 ? `${n} min` : n % 60 === 0 ? `${n / 60} hr${n === 60 ? '' : 's'}` : `${(n / 60).toFixed(n % 30 === 0 ? 1 : 2).replace(/0$/, '')} hrs`);

/* "6p", "630", "6:30 pm", "1830" → minutes past midnight; null when it isn't a time. */
function parse(text) {
  const t = String(text || '').trim().toLowerCase().replace(/[\s.]/g, '');
  if (!t) return '';
  const m = t.match(/^(\d{1,2}):?(\d{2})?(a|am|p|pm)?$/);
  if (!m) return null;
  let h = +m[1];
  const min = m[2] ? +m[2] : 0;
  if (min > 59) return null;
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[3][0] === 'p' ? 12 : 0);
  } else if (h > 23) return null;
  else if (!/^0/.test(t) && h >= 1 && h <= 6) h += 12;   // a bare 1–6 is the afternoon or evening at church
  return h * 60 + min;
}

export default function TimeField({ label, value, onChange, after = '', placeholder = 'Add a time' }) {
  const isMobile = useIsMobile();
  const inputRef = useRef(null);
  const activeRef = useRef(null);
  const [text, setText] = useState(show(value));
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState(false);
  const [active, setActive] = useState(0);
  /* How the list follows the highlighted time when it next changes: opening
     centres it, the arrow keys and typing just keep it in view, and pointing
     doesn't move the list at all. Moving it under a pointer that's sitting
     still put a different time under the pointer, which moved it again, and
     the list ran away (user, 2026-10-26: "It scrolls WAY to fast with the
     cursor"). */
  const [follow, setFollow] = useState(null);         // { how: 'center' | 'nearest' }, new each time
  /* Where the pointer last was. The list scrolling under a pointer that's
     sitting still isn't the pointer pointing at anything, so only a real move
     takes the highlight from the arrow keys. */
  const pointer = useRef(null);

  useEffect(() => { if (!open) setText(show(value)); }, [value, open]);

  const base = toMin(after);
  const options = useMemo(() => {
    const list = [];
    for (let m = 0; m < 24 * 60; m += 15) {
      if (base != null && m <= base) continue;
      const short = m % 60 === 0 ? `${Math.floor(m / 60) % 12 || 12}${m < 720 ? 'am' : 'pm'}` : '';
      list.push({ m, v: hhmm(m), label: label12(m), sub: base != null ? dur(m - base) : '', keys: [norm(label12(m)), short].filter(Boolean) });
    }
    return list;
  }, [base]);

  /* While typing: the times that start the way the typing does, the likelier
     half of the day first (a bare 1–6 means PM, 7–11 means AM). */
  const q = norm(text);
  const shown = useMemo(() => {
    if (!typed || !q) return options;
    const hit = options.filter(o => o.keys.some(k => k.startsWith(q)));
    if (/[ap]/.test(q)) return hit;
    const lead = parseInt(q.slice(0, q.length >= 3 ? q.length - 2 : q.length), 10);
    const pmFirst = lead === 12 || (lead >= 1 && lead <= 6);
    return [...hit].sort((a, b) => ((a.m >= 720) === pmFirst ? 0 : 1) - ((b.m >= 720) === pmFirst ? 0 : 1) || a.m - b.m);
  }, [options, typed, q]);

  /* Opening without typing lands on the chosen time, else an hour after the
     start, else 9 AM. */
  useEffect(() => {
    if (!open || typed) return;
    const target = value ? toMin(value) : base != null ? base + 60 : 9 * 60;
    let i = options.findIndex(o => o.m >= target);
    if (i < 0) i = options.length - 1;
    setFollow({ how: 'center' });
    setActive(Math.max(0, i));
  }, [open, typed, value, base, options]);
  useEffect(() => { if (typed) { setFollow({ how: 'nearest' }); setActive(0); } }, [q, typed]);
  /* Scrolls the list itself, never the sheet or the page around it, as the
     highlight moves rather than a frame later. */
  useLayoutEffect(() => {
    if (!open || !follow) return undefined;
    const go = () => {
      const el = activeRef.current, list = el?.parentElement;
      if (!el || !list) return false;
      const top = el.offsetTop, bottom = top + el.offsetHeight;
      if (follow.how === 'center') list.scrollTop = top - (list.clientHeight - el.offsetHeight) / 2;
      else if (top < list.scrollTop) list.scrollTop = top - 6;
      else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight + 6;
      return true;
    };
    if (go()) return undefined;
    const id = requestAnimationFrame(go);        // the list itself isn't up yet
    return () => cancelAnimationFrame(id);
  }, [open, follow]);

  function choose(o) {
    onChange(o.v);
    setText(o.label);
    setTyped(false);
    setOpen(false);
  }
  function commit() {
    const m = parse(text);
    if (m === '') onChange('');
    else if (m != null && (base == null || m > base)) onChange(hhmm(m));
    else setText(show(value));
    setTyped(false);
    setOpen(false);
  }
  function onKeyDown(e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); setFollow({ how: 'nearest' }); setOpen(true); setActive(i => Math.min(i + 1, shown.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setFollow({ how: 'nearest' }); setActive(i => Math.max(i - 1, 0)); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (open && typed && shown[active] && parse(text) == null) choose(shown[active]);
      else if (open && !typed && shown[active]) choose(shown[active]);
      else commit();
    } else if (e.key === 'Escape' && open) { e.stopPropagation(); setText(show(value)); setTyped(false); setOpen(false); }
    else if (e.key === 'Tab') commit();
  }

  if (isMobile) {
    return (
      <label className="field-group">
        {label && <span>{label}</span>}
        <input type="time" value={value || ''} onChange={e => onChange(e.target.value)} />
      </label>
    );
  }

  return (
    <label className="field-group">
      {label && <span>{label}</span>}
      <input
        ref={inputRef}
        className="tf-input"
        value={text}
        placeholder={placeholder}
        autoComplete="off"
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        onFocus={e => { setOpen(true); setTyped(false); e.target.select(); }}
        onClick={() => setOpen(true)}
        onChange={e => { setText(e.target.value); setTyped(true); setOpen(true); }}
        onBlur={commit}
        onKeyDown={onKeyDown}
      />
      {open && (
        <FloatingList anchor={inputRef} open className="tf-list" role="listbox" maxHeight={280} minWidth={156}>
          {shown.length === 0 && <p className="tf-none">Not a time — try “6:30 pm”.</p>}
          {shown.map((o, i) => (
            <button type="button" key={o.v} role="option" aria-selected={o.v === value}
              ref={i === active ? activeRef : null}
              className={`tf-opt${i === active ? ' on' : ''}${o.v === value ? ' sel' : ''}`}
              onMouseMove={e => {
                const was = pointer.current;
                if (was && was.x === e.clientX && was.y === e.clientY) return;
                pointer.current = { x: e.clientX, y: e.clientY };
                if (i !== active) setActive(i);
              }}
              onClick={() => choose(o)}>
              <span>{o.label}</span>
              {o.sub && <em>{o.sub}</em>}
            </button>
          ))}
        </FloatingList>
      )}
    </label>
  );
}
