import { useEffect, useRef, useState } from 'react';

/* A count that runs up to its new value (user, 2026-10-20: "make sure care list
   page is animated too"), or simply changes for anyone who has reduced motion set.
   The Care List's and the Guest List's big-number tiles, and the PTO days left
   in Staff off (2026-10-21: "make sure it matches the cares number animation").

   Whole numbers on the way, so the figure never flickers through fractions —
   15, 12, 9, 7, 6 rather than 14.75, 14.5, 14.25 — and the last frame lands on
   the value exactly, a half day included. A change part way through carries on
   from whatever is showing instead of jumping. */
export function useCountUp(value, ms = 800) {
  const [shown, setShown] = useState(value);
  const onScreen = useRef(value);
  useEffect(() => {
    const start = onScreen.current, end = value;
    if (start === end) return undefined;
    const show = v => { onScreen.current = v; setShown(v); };
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { show(end); return undefined; }
    const t0 = performance.now();
    let raf;
    const tick = now => {
      const p = Math.min((now - t0) / ms, 1);
      show(p < 1 ? Math.round(start + (end - start) * (1 - (1 - p) ** 3)) : end);
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, ms]);
  return shown;
}
