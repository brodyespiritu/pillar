import { useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import './FloatingList.css';

/*
 * A list that floats under its field, over everything (user, 2026-10-21:
 * "make sure nothing gets cut off but dropdowns go over everything").
 *
 * Inside a form sheet a list that sat in the sheet either clipped at the
 * sheet's edge or pushed the question out of view while the sheet scrolled. So
 * this one is portalled to <body> and fixed to the field's place on screen: it
 * follows the field as anything scrolls, opens upward when there is more room
 * above, and is never cut off by the sheet.
 *
 * Pressing on the list never takes focus from the field, so the field's own
 * blur-to-close keeps working and a pick lands before it closes.
 */
export default function FloatingList({ anchor, open, children, className = '', maxHeight = 300, minWidth = 0, ...rest }) {
  const [pos, setPos] = useState(null);

  useLayoutEffect(() => {
    if (!open) { setPos(null); return undefined; }
    const place = () => {
      const el = anchor?.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const vh = window.innerHeight, vw = window.innerWidth;
      const below = vh - r.bottom - 16, above = r.top - 16;
      const up = below < 200 && above > below;
      const width = Math.max(r.width, minWidth);
      setPos({
        left: Math.max(12, Math.min(r.left, vw - width - 12)),
        width,
        top: up ? undefined : r.bottom + 6,
        bottom: up ? vh - r.top + 6 : undefined,
        maxHeight: Math.max(140, Math.min(maxHeight, (up ? above : below) - 6)),
        up,
      });
    };
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [open, anchor, maxHeight, minWidth]);

  if (!open || !pos) return null;
  const { up, ...box } = pos;
  return createPortal(
    <div
      {...rest}
      className={`float-list${up ? ' up' : ''} ${className}`}
      style={{ ...box, ...(rest.style || {}) }}
      onMouseDown={e => { e.preventDefault(); rest.onMouseDown?.(e); }}
    >
      {children}
    </div>,
    document.body,
  );
}
