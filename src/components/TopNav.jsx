import { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useSettings } from '../context/SettingsContext';
import { P, Icon } from '../lib/icons';
import { normalizeRole } from '../lib/admin';
import { useGlobalSearch } from '../lib/globalSearch';
import './TopNav.css';

const PAGE_LABELS = {
  '/': 'Home', '/cares': 'Care List', '/guests': 'Guest List',
  '/calendar': 'Calendar', '/email': 'Email', '/admin': 'Admin', '/rsvps': 'RSVP',
  '/members': 'Directory', '/financials': 'Financials', '/pay': 'Payments', '/cares/texts': 'Care Texts', '/profile': 'Your profile',
  '/groups': 'Groups',
};

/*
 * What the menu offers (user, 2026-10-20: "most-used first"). The pages opened
 * most, in large type; everything else beneath as small pills, still one
 * click away. Pages that only ever said "coming soon" (Director Hub,
 * Registration, Sermon Pro, File Sharing, Docs) are left out.
 *
 * `match` is the path a page owns when it is wider than `to`: the App's pages
 * all live under /app. `admin` pages are only offered to admins, as the routes
 * themselves are.
 */
const MOST_USED = [
  { name: 'Home',       to: '/' },
  { name: 'Care List',  to: '/cares' },
  { name: 'Guest List', to: '/guests' },
  { name: 'Calendar',   to: '/calendar' },
  { name: 'Texting',    to: '/sms' },
  /* Groups in Email's place (user, 2026-10-26: "Instead of email in the big section on the menu,
     replace it with Groups"); Email is the first of everything else. */
  { name: 'Groups',     to: '/groups' },
];

const EVERYTHING_ELSE = [
  { name: 'Email',      to: '/email' },
  { name: 'Directory',  to: '/members' },
  { name: 'Services',   to: '/services' },
  { name: 'RSVP forms', to: '/rsvps' },
  { name: 'Playbooks',  to: '/playbooks' },
  { name: 'Reports',    to: '/reports' },
  { name: 'Timecard',   to: '/timecard' },
  /* Dinner check-in, whose "to go" pill opens the kitchen's screen (user,
     2026-10-22: "when user clicks kitchen, make sure it goes to the dinner
     check in page first"). */
  { name: 'Kitchen',    to: '/checkin' },
  { name: 'Admin',      to: '/admin' },
  { name: 'Financials', to: '/financials', admin: true },
  { name: 'Payments',   to: '/pay', admin: true },
  { name: 'App',        to: '/app/home', match: '/app', admin: true },
  { name: 'Website',    to: '/website', admin: true },
];

/*
 * The menu: the Pillar mark on the left and one Menu button on the right.
 * The button opens a navy panel in the top-right corner over a blurred page —
 * search at its head, the most-used pages in large type with everything else
 * as pills beneath them, and the signed-in person at its foot.
 *
 * The scrim keeps the .tn-backdrop class: the App pages' keyboard shortcuts
 * read it as "a menu is up" (layout.jsx's MODAL_UP) and stand down.
 */
const CLOSE_MS = 220;
const reducedMotion = () => typeof window !== 'undefined'
  && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/*
 * On a computer the page sits in a rounded card (global.css, "The frame").
 * Scrolling the page down grows the card to the whole window; back at the top
 * it settles into its frame again.
 *
 * Pages scroll inside their own panes, not the window, so this listens for a
 * scroll anywhere in the card. Only a pane at least half the window tall, with
 * more to scroll than the frame gives back, counts: a dropdown list doesn't,
 * and a page that barely overflows would otherwise flicker as the frame came
 * and went. The menu is on every framed page, so a new page starts framed.
 */
function useFrameGrowsOnScroll() {
  useEffect(() => {
    const root = document.getElementById('root');
    if (!root) return undefined;
    const onScroll = e => {
      const t = e.target;
      if (!t || t.nodeType !== 1 || !root.contains(t)) return;   // an element in the card, not the document
      if (t.clientHeight < window.innerHeight * 0.5) return;
      const full = root.classList.contains('frame-full');
      /* Room is only asked for on the way out: growing the card makes the
         pane taller, and a page left with too little to scroll must still
         settle back into its frame at the top. */
      if (!full && t.scrollTop > 24 && t.scrollHeight - t.clientHeight >= 160) root.classList.add('frame-full');
      else if (full && t.scrollTop < 8) root.classList.remove('frame-full');
    };
    document.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('scroll', onScroll, true);
      root.classList.remove('frame-full');
    };
  }, []);
}

/* Is this page the one open? Its own path, or one beneath it (Care Texts is the Care List's). */
const isAt = (path, item) => {
  const to = item.match || item.to;
  return !!to && (path === to || (to !== '/' && path.startsWith(`${to}/`)));
};

export default function TopNav() {
  const { profile, signOut } = useAuth();
  const { openSettings } = useSettings();
  const isAdmin = normalizeRole(profile?.role) === 'Admin';
  const navigate = useNavigate();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [query, setQuery] = useState('');
  const search = useGlobalSearch(query);
  const menuBtn = useRef(null);
  const closeBtn = useRef(null);
  const timer = useRef(null);
  useFrameGrowsOnScroll();

  const rest = EVERYTHING_ELSE.filter(i => !i.admin || isAdmin);
  const here = item => isAt(location.pathname, item);

  const initials = profile?.name
    ? profile.name.split(' ').map(w => w[0]).slice(0, 2).join('').toUpperCase()
    : '?';

  function openPanel() {
    clearTimeout(timer.current);
    setClosing(false);
    setOpen(true);
  }

  function closePanel(after) {
    clearTimeout(timer.current);
    setClosing(true);
    timer.current = setTimeout(() => {
      setOpen(false); setClosing(false); setQuery('');
      if (after) after(); else menuBtn.current?.focus();
    }, reducedMotion() ? 0 : CLOSE_MS);
  }

  useEffect(() => () => clearTimeout(timer.current), []);

  useEffect(() => {
    if (!open) return undefined;
    closeBtn.current?.focus();
    const onKey = e => { if (e.key === 'Escape' && !closing) { e.stopPropagation(); closePanel(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, closing]);   // eslint-disable-line react-hooks/exhaustive-deps

  /* A page opens at once — the new page brings its own menu, closed. */
  function go(item) {
    setOpen(false);
    navigate(item.to);
  }

  const results = search ? [
    ...search.current.map(r => ({ ...r, where: `In ${PAGE_LABELS[location.pathname] || 'this page'}` })),
    ...search.across.map(r => ({ ...r, where: 'Across Pillar' })),
  ] : [];

  let n = 0;   // stagger order for the big links

  return (
    <>
      <header className="tn-bar">
        <button type="button" className="tn-logo" onClick={() => navigate('/')} aria-label="Pillar home">
          <svg className="tn-logo-bars" viewBox="0 0 62 48" width="31" height="24" aria-hidden="true">
            <rect x="8"  y="5" width="15" height="38" rx="7.5" transform="rotate(18 15.5 24)" fill="currentColor" />
            <rect x="29" y="5" width="15" height="38" rx="7.5" transform="rotate(18 36.5 24)" fill="currentColor" />
          </svg>
          <span className="tn-logo-word">pillar</span>
        </button>

        <button ref={menuBtn} type="button" className="tn-menu-btn" aria-haspopup="dialog" aria-expanded={open}
          onClick={openPanel}>
          Menu
        </button>
      </header>

      {open && createPortal(
        <>
          <div className={`tn-backdrop tn-scrim${closing ? ' out' : ''}`} onClick={() => closePanel()} />
          <div className={`tn-panel${closing ? ' out' : ''}`} role="dialog" aria-modal="true" aria-label="Menu">
            <div className="tn-panel-head">
              <label className="tn-psearch">
                <Icon d={P.search} size={17} />
                <input placeholder="Search Pillar" aria-label="Search Pillar" value={query} autoComplete="off"
                  onChange={e => setQuery(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Escape' && query) { e.stopPropagation(); e.nativeEvent.stopImmediatePropagation(); setQuery(''); } }} />
              </label>
              <button ref={closeBtn} type="button" className="tn-close" aria-label="Close menu" onClick={() => closePanel()}>
                <Icon d={P.close} size={20} />
              </button>
            </div>

            {query.trim() ? (
              <div className="tn-presults">
                {search?.loading && <p className="tn-pempty">Searching…</p>}
                {results.map((r, i) => (
                  <button key={i} type="button" className="tn-presult" onClick={() => { setOpen(false); setQuery(''); navigate(r.to, r.state ? { state: r.state } : undefined); }}>
                    <span className="tn-presult-ic"><Icon d={r.icon} size={18} /></span>
                    <span className="tn-presult-txt">
                      <span className="tn-presult-name">{r.name}</span>
                      <span className="tn-presult-sub">{r.sub} · {r.where}</span>
                    </span>
                  </button>
                ))}
                {search && !search.loading && results.length === 0 && (
                  <p className="tn-pempty">No results for “{query.trim()}”.</p>
                )}
              </div>
            ) : (
              <nav className="tn-pnav" aria-label="Pillar">
                <div className="tn-plinks">
                  {MOST_USED.map(item => (
                    <button key={item.name} type="button" className={`tn-big${here(item) ? ' on' : ''}`} style={{ '--i': n++ }}
                      aria-current={here(item) ? 'page' : undefined} onClick={() => go(item)}>
                      {item.name}
                    </button>
                  ))}
                </div>

                <div className="tn-more" style={{ '--i': n++ }}>
                  <p className="tn-more-h">Everything else</p>
                  <div className="tn-more-list">
                    {rest.map(item => (
                      <button key={item.name} type="button" className={`tn-pill${here(item) ? ' on' : ''}`}
                        aria-current={here(item) ? 'page' : undefined} onClick={() => go(item)}>
                        {item.name}
                      </button>
                    ))}
                    <button type="button" className="tn-pill" onClick={() => closePanel(() => openSettings('general'))}>
                      Settings
                    </button>
                  </div>
                </div>
              </nav>
            )}

            <div className="tn-pcard">
              {/* Who is signed in opens their profile — their PTO and time off. */}
              <button type="button" className="tn-pcard-me" onClick={() => closePanel(() => navigate('/profile'))}
                aria-current={location.pathname === '/profile' ? 'page' : undefined}>
                <span className="tn-pcard-ava" aria-hidden="true">{initials}</span>
                <span className="tn-pcard-id">
                  <span className="tn-pcard-name">{profile?.name || 'Signed in'}</span>
                  <span className="tn-pcard-email">{profile?.email || 'Your profile'}</span>
                </span>
                <Icon d={P.chevR} size={18} className="tn-pcard-go" />
              </button>
              <button type="button" className="tn-pcard-out" onClick={() => closePanel(() => signOut())}>
                <Icon d={P.lock} size={15} />Sign out
              </button>
            </div>
          </div>
        </>,
        document.body,
      )}
    </>
  );
}
