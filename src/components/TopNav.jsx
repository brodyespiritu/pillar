import { alertDialog } from "../lib/dialog";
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
  '/members': 'Directory', '/cares/texts': 'Care Texts',
};

const NAV_MENUS = {
  'My Church': {
    left: {
      heading: 'Ministry',
      items: [
        { icon: P.heart,  name: 'Care List',  sub: 'Track pastoral care & visits', to: '/cares', actions: ['Add Care Visit', 'Update Member', 'Edit Member', 'View All'] },
        { icon: P.users,  name: 'Guest List', sub: 'Manage visitors and guests', to: '/guests', actions: ['Add Guest', 'Send Welcome Email', 'Export List', 'View All'] },
        { icon: P.person, name: 'Directory',  sub: 'Members and prospects', to: '/members', actions: ['Add Member', 'Edit Member', 'View All'] },
        { icon: P.shield, name: 'Admin',      sub: 'Dashboard & controls', to: '/admin', actions: ['View Dashboard', 'App Settings', 'Audit Log', 'View All'] },
      ],
    },
    mid: {
      heading: 'Reporting',
      items: [
        { icon: P.grid, name: 'Reports', sub: 'Custom queries & lists', to: '/reports' },
      ],
    },
    right: { heading: 'Quick Actions', items: [
      { icon: P.form, name: 'Forms' }, { icon: P.folder, name: 'File Sharing' }, { icon: P.doc, name: 'Docs' },
    ] },
  },
  'Communications': {
    left: { heading: 'Messaging', items: [
      { icon: P.mail,     name: 'Email',        sub: 'Gmail / Yahoo inbox', to: '/email', actions: ['Compose Email', 'View Inbox', 'Connect Account', 'View All'] },
      { icon: P.chat,     name: 'SMS',          sub: 'Text the congregation', to: '/sms', actions: ['New Broadcast', 'Manage Contacts', 'Manage Groups', 'View All'] },
      { icon: P.form,     name: 'RSVP',         sub: 'Sign-up forms on bethesda.rsvp', to: '/rsvps', actions: ['Create form', 'View responses', 'View All'] },
      { icon: P.announce, name: 'Playbooks / Arcs', sub: 'Promotion arcs for events & ministries', to: '/playbooks', actions: ['New event arc', 'New ministry arc', 'View All'] },
      { icon: P.radio,    name: 'Director Hub', sub: 'Communications hub',     actions: ['Open Hub', 'Team Broadcast', 'Meeting Notes', 'View All'] },
    ] },
    right: { heading: 'Quick Actions', items: [{ icon: P.grid, name: 'Catalog' }, { icon: P.doc, name: 'Pillar' }] },
  },
  'Events': {
    left: { heading: 'Scheduling', items: [
      { icon: P.calendar, name: 'Calendar',     sub: 'Church schedule & events', to: '/calendar', actions: ['New Event', 'View This Week', 'Manage Recurring', 'View All'] },
      { icon: P.planner,  name: 'Services',     sub: 'Plan your Sunday service order', to: '/services', actions: ['Create flow', 'Edit flow', 'Send flow'] },
      { icon: P.form,     name: 'Registration', sub: 'Event sign-ups and forms', actions: ['New Form', 'View Submissions', 'Export Data', 'View All'] },
    ] },
    right: { heading: 'Quick Actions', items: [{ icon: P.users, name: 'Attendees' }, { icon: P.grid, name: 'Reports' }] },
  },
  'Content': {
    left: { heading: 'Media', items: [
      { icon: P.book,   name: 'Sermon Pro',   sub: 'Build and publish sermons', actions: ['New Sermon', 'Upload Video', 'Manage Series', 'View All'] },
      { icon: P.folder, name: 'File Sharing', sub: 'Staff files and resources', actions: ['Upload File', 'Create Folder', 'Share Link', 'View All'] },
      { icon: P.doc,    name: 'Docs',         sub: 'Document editor',           actions: ['New Document', 'Recent Files', 'Shared With Me', 'View All'] },
    ] },
    right: { heading: 'Quick Actions', items: [{ icon: P.grid, name: 'Catalog' }, { icon: P.form, name: 'Forms' }] },
  },
  'App': {
    left: { heading: 'Bethesda Mobile App', items: [
      { icon: P.home,     name: 'Home',          sub: 'The cards under the four boxes', to: '/app/home' },
      { icon: P.announce, name: 'Bulletin',      sub: 'Announcements',                  to: '/app/bulletin' },
      { icon: P.users,    name: 'Groups',        sub: 'Groups, ministries and cards',   to: '/app/groups' },
      { icon: P.play,     name: 'Watch',         sub: 'Sermons, videos, resources',     to: '/app/watch' },
      { icon: P.radio,    name: 'Live',          sub: 'Go live, cards and chat',        to: '/app/live' },
      { icon: P.chat,     name: 'Notifications', sub: 'A message to every phone',       to: '/app/notifications' },
      { icon: P.settings, name: 'Settings',      sub: 'Connection and website',         to: '/app/settings' },
    ] },
    right: { heading: 'Quick Actions', items: [{ icon: P.radio, name: 'Go Live' }, { icon: P.chat, name: 'Send Notification' }] },
  },
  'Website': {
    left: { heading: 'Bethesda Website', items: [
      { icon: P.grid,     name: 'Home',       sub: 'Hero, welcome, ministries, photos', to: '/website' },
      { icon: P.doc,      name: 'About',      sub: 'Story, beliefs and history' },
      { icon: P.users,    name: 'New Here',   sub: 'What to expect on a first visit' },
      { icon: P.users,    name: 'Our Team',   sub: 'Pastor and staff directory' },
      { icon: P.announce, name: 'Give',       sub: 'Ways to give' },
      { icon: P.folder,   name: 'Child Care', sub: 'Preschool pages' },
    ] },
    right: { heading: 'Quick Actions', items: [{ icon: P.link, name: 'View Site' }, { icon: P.calendar, name: 'Calendar' }] },
  },
};

/*
 * The menu: the Pillar mark on the left and one Menu button on the right.
 * The button opens a navy panel in the top-right corner over a blurred page —
 * search at its head, the sections in large type (each opening to its pages),
 * and the signed-in person at its foot.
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

const pagesOf = label => [...NAV_MENUS[label].left.items, ...(NAV_MENUS[label].mid?.items || [])];
const isAt = (path, to) => !!to && (path === to || (to !== '/' && path.startsWith(`${to}/`)));

export default function TopNav() {
  const { profile, signOut } = useAuth();
  const { openSettings } = useSettings();
  const isAdmin = normalizeRole(profile?.role) === 'Admin';
  const navigate = useNavigate();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [group, setGroup] = useState(null);
  const [query, setQuery] = useState('');
  const search = useGlobalSearch(query);
  const menuBtn = useRef(null);
  const closeBtn = useRef(null);
  const timer = useRef(null);
  useFrameGrowsOnScroll();

  const groups = ['My Church', 'Communications', 'Events', 'Content', ...(isAdmin ? ['App', 'Website'] : [])];
  const groupHere = label => pagesOf(label).some(i => isAt(location.pathname, i.to));

  const initials = profile?.name
    ? profile.name.split(' ').map(w => w[0]).slice(0, 2).join('').toUpperCase()
    : '?';

  function openPanel() {
    clearTimeout(timer.current);
    setClosing(false);
    setGroup(groups.find(groupHere) || null);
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
    if (!item.to) { closePanel(() => alertDialog(`${item.name} — coming soon.`)); return; }
    setOpen(false);
    navigate(item.to, item.state ? { state: item.state } : undefined);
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
              <nav className="tn-plinks" aria-label="Pillar">
                <button type="button" className={`tn-big${location.pathname === '/' ? ' on' : ''}`} style={{ '--i': n++ }}
                  aria-current={location.pathname === '/' ? 'page' : undefined} onClick={() => go({ name: 'Home', to: '/' })}>
                  Home
                </button>

                {groups.map(label => (
                  <div key={label} className="tn-group">
                    <button type="button" className={`tn-big${groupHere(label) ? ' on' : ''}`} style={{ '--i': n++ }}
                      aria-expanded={group === label} onClick={() => setGroup(g => (g === label ? null : label))}>
                      {label}
                    </button>
                    <div className={`tn-sub${group === label ? ' open' : ''}`}>
                      <div className="tn-sub-in">
                        {pagesOf(label).map(item => {
                          const here = isAt(location.pathname, item.to);
                          return (
                            <button key={item.name} type="button" tabIndex={group === label ? 0 : -1}
                              className={`tn-sub-item${here ? ' on' : ''}`} aria-current={here ? 'page' : undefined}
                              onClick={() => go(item)}>
                              {item.name}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                ))}

                <button type="button" className="tn-big" style={{ '--i': n++ }}
                  onClick={() => closePanel(() => openSettings('general'))}>
                  Settings
                </button>
              </nav>
            )}

            <div className="tn-pcard">
              <span className="tn-pcard-ava" aria-hidden="true">{initials}</span>
              <span className="tn-pcard-id">
                <span className="tn-pcard-name">{profile?.name || 'Signed in'}</span>
                {profile?.email && <span className="tn-pcard-email">{profile.email}</span>}
              </span>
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
