// Keep long-lived clients on the latest build.
//
// Pillar's desktop apps are thin Tauri shells that load the live site remotely,
// so a webview can hold a cached index.html and keep running an old JS bundle
// (that's how someone ends up missing newer sections like "App"). This polls the
// deployed index.html; when its hashed entry bundle changes — i.e. a new deploy —
// it reloads once so the fresh build takes over. No-ops during local dev, where
// the entry isn't a hashed /assets/index-*.js file.

const ENTRY_RE = /\/assets\/index-[^"']+\.js/;
const TRIED = 'pillar.updateReload';   // the build this tab last reloaded for
let running = null;   // the bundle we booted with

/*
 * Dinner check-in, and the kitchen's to-go screen, stay open all evening on the church iPads, so
 * they take a new build too (user, 2026-10-28: "System is still reflecting old results") — but
 * only between people: never with someone's card or a question open, nor mid-typing. A reload
 * asks for the PIN; one made here while check-in was open comes back open, once, within a
 * minute (AuthContext, through resumeCheckin). A locked check-in stays locked.
 */
const CHECKIN = /^\/checkin(\/kitchen)?\/?$/i;
const RESUME = 'pillar.checkinResume';
const RESUME_MS = 60_000;
let isUnlocked = () => false;
export function watchUnlocked(fn) { isUnlocked = fn; }

const busyAtCheckin = () => !!document.querySelector('.ci-overlay, .dlg-overlay')
  || !!document.activeElement?.matches?.('input, textarea, select');

/* True, once, when this page is the check-in this tab just reloaded for a new build. */
export function resumeCheckin() {
  let saved = null;
  try { saved = JSON.parse(sessionStorage.getItem(RESUME) || 'null'); sessionStorage.removeItem(RESUME); } catch { /* private mode */ }
  return !!saved && CHECKIN.test(window.location.pathname) && saved.path === window.location.pathname
    && Date.now() - Number(saved.at) < RESUME_MS;
}

function entryFrom(html) {
  const m = html.match(ENTRY_RE);
  return m ? m[0] : null;
}

async function check() {
  if (!running) return;                 // dev, or we couldn't detect our own bundle
  const atCheckin = CHECKIN.test(window.location.pathname);
  if (atCheckin && busyAtCheckin()) return;
  try {
    const res = await fetch('/index.html?ts=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) return;
    const latest = entryFrom(await res.text());
    if (!latest || latest === running) return;
    /* Once per new build. If this tab already reloaded for it and still came back on the old one
       (a cache in between), wait for the next check or deploy instead of reloading again and
       again — a reload loop looks like a blank white screen. */
    let tried = '';
    try { tried = sessionStorage.getItem(TRIED) || ''; } catch { /* private mode */ }
    if (tried === latest) return;
    try { sessionStorage.setItem(TRIED, latest); } catch { /* private mode */ }
    if (atCheckin && busyAtCheckin()) return;   // someone came up while it was asking
    if (atCheckin && isUnlocked()) {
      try { sessionStorage.setItem(RESUME, JSON.stringify({ at: Date.now(), path: window.location.pathname })); } catch { /* private mode */ }
    }
    window.location.reload();
  } catch { /* offline or blocked — try again next tick */ }
}

export function startAutoUpdate() {
  // What bundle is this page actually running?
  const src = [...document.querySelectorAll('script[src]')]
    .map(s => s.getAttribute('src') || '')
    .find(s => ENTRY_RE.test(s));
  running = src || null;
  if (!running) return;                 // local dev — nothing to poll

  check();
  setInterval(check, 5 * 60 * 1000);    // every 5 min
  window.addEventListener('focus', check);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
}
