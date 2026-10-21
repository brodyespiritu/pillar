import { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import TopNav from '../../components/TopNav';
import { P, Icon } from '../../lib/icons';
import { fetchMembers, computeStats } from '../../lib/care';
import { fetchGuests, computeGuestStats } from '../../lib/guests';
import { fetchChurchMembers, isInactive } from '../../lib/members';
import {
  fetchEvents, eventCoversDay, monthGrid, startOfMonth, addMonths, monthLabel, iso, parseISO, fmtTime, upcomingEvents,
} from '../../lib/calendar';
import { fetchThreads } from '../../lib/conversations';
import { fetchLibrary, fetchContacts } from '../../lib/broadcast';
import { buildHistory } from '../../lib/smsHistory';
import { useGlobalSearch } from '../../lib/globalSearch';
import { useIsMobile } from '../../lib/useIsMobile';
import HomeMobile from './HomeMobile';
// TESTING — delete this line and AppReports.jsx/.css when the app's test kit goes
import AppReports from './AppReports';
import MemberRequests from './MemberRequests';
import PrayerRequests from './PrayerRequests';
import './HomePage.css';

/*
 * Home on a computer: the greeting and search, then the week at a glance — the
 * month on the left, and beside it a bento of the four things that change week
 * to week: the last text and its answers, care, guests, and Sunday.
 *
 * The chips above don't hide anything; they fade every tile but the kind asked
 * for, so the layout never jumps and the rest is still a click away.
 */
const FOCUS = [
  { key: 'all',    label: 'All' },
  { key: 'care',   label: 'Care' },
  { key: 'guests', label: 'Guests' },
  { key: 'events', label: 'Events' },
  { key: 'texts',  label: 'Texts' },
];

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/* "today", "yesterday", a weekday within the week, else the date. */
function sentWhen(at) {
  if (!at) return '';
  const d = new Date(at);
  const days = Math.round((new Date(iso(new Date())) - new Date(iso(d))) / 864e5);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return d.toLocaleDateString('en-US', { weekday: 'long' });
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export default function HomePage() {
  const { profile } = useAuth();
  const navigate = useNavigate();
  const isMobile = useIsMobile();

  const [members, setMembers] = useState([]);
  const [guests, setGuests]   = useState([]);
  const [events, setEvents]   = useState([]);
  const [memberCount, setMemberCount] = useState(0);
  const [directory, setDirectory] = useState([]);        // for the week's birthdays
  const [texts, setTexts] = useState(null);              // null while loading
  const [focus, setFocus] = useState('all');
  const [q, setQ] = useState('');

  useEffect(() => {
    (async () => {
      const [m, g, e] = await Promise.all([fetchMembers(), fetchGuests(), fetchEvents('church')]);
      setMembers(m); setGuests(g); setEvents(e);
      try {
        const cm = await fetchChurchMembers();
        if (!cm.missing) { setMemberCount(cm.rows.length); setDirectory(cm.rows); }
      } catch { /* ignore */ }
    })();
  }, []);

  /* The texts are only shown on a computer, and they are the heaviest read
     here (every message), so the phone never asks for them. */
  useEffect(() => {
    if (isMobile) return;
    (async () => {
      try {
        const [th, lib, con] = await Promise.all([fetchThreads(), fetchLibrary(), fetchContacts()]);
        setTexts(buildHistory(th.rows, lib.rows, con.rows));
      } catch { setTexts([]); }
    })();
  }, [isMobile]);

  const care   = useMemo(() => computeStats(members), [members]);
  const gstats = useMemo(() => computeGuestStats(guests), [guests]);

  const now = new Date();
  const hour = now.getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const firstName = profile?.name?.split(' ')[0] ?? 'there';
  const today = now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

  // Same global search as the top-nav bar: pages + live members/guests/events/staff.
  const search = useGlobalSearch(q);
  const hits = search ? [...search.current, ...search.across] : [];

  const goSearch = item => {
    setQ('');
    navigate(item.to, item.state ? { state: item.state } : undefined);
  };

  const onSubmit = e => {
    e.preventDefault();
    if (hits.length) goSearch(hits[0]);
  };

  if (isMobile) {
    return (
      <>
        <HomeMobile
          greeting={greeting} firstName={firstName} profile={profile}
          care={care}
          memberCount={memberCount} events={events}
        />
      </>
    );
  }

  const dim = kind => (focus !== 'all' && focus !== kind ? ' dim' : '');

  return (
    <div className="hp2-wrap">
      <TopNav />
      <main className="hp2-scroll">
        <div className="hd-page">
          {/* TESTING — delete this line and AppReports.jsx/.css when the app's test kit goes */}
          <AppReports />

          <section className="hd-hero">
            <span className="hd-date">{today}</span>
            <h1 className="hd-title">
              {greeting}, {firstName}.<br />Here’s the <em>week</em> ahead.
            </h1>

            <div className="hd-search-wrap">
              <form className="hd-search" role="search" onSubmit={onSubmit}>
                <input
                  value={q}
                  onChange={e => setQ(e.target.value)}
                  onKeyDown={e => e.key === 'Escape' && setQ('')}
                  placeholder="Search Pillar"
                  aria-label="Search Pillar"
                  autoComplete="off"
                />
                {q && <button type="button" className="hd-search-x" onClick={() => setQ('')} aria-label="Clear"><Icon d={P.close} size={15} /></button>}
                <button type="submit" className="hd-search-go" aria-label="Search"><Icon d={P.arrowRight} size={18} /></button>

                {search && (
                  <>
                    <div className="hd-search-backdrop" onClick={() => setQ('')} />
                    <div className="hd-search-menu">
                      {search.loading && <p className="hd-search-empty">Searching…</p>}
                      {hits.map((r, i) => (
                        <button type="button" key={i} className="hd-search-item" onClick={() => goSearch(r)}>
                          <span className="hd-search-ic"><Icon d={r.icon} size={18} /></span>
                          <span className="hd-search-txt">
                            <span className="hd-search-name">{r.name}</span>
                            <span className="hd-search-sub">{r.sub}</span>
                          </span>
                        </button>
                      ))}
                      {!search.loading && hits.length === 0 && (
                        <p className="hd-search-empty">No results for “{q.trim()}”.</p>
                      )}
                    </div>
                  </>
                )}
              </form>
              <p className="hd-search-hint">People, guests, events and texts</p>
            </div>
          </section>

          <section className="hd-week" aria-label="This week">
            <div className="hd-chips" role="group" aria-label="Show">
              {FOCUS.map(f => (
                <button key={f.key} type="button" className={`hd-chip${focus === f.key ? ' on' : ''}`}
                  aria-pressed={focus === f.key} onClick={() => setFocus(f.key)}>
                  {f.label}
                </button>
              ))}
            </div>

            <div className="hd-row">
              <MonthCard events={events} className={dim('events')}
                onDay={d => navigate('/calendar', { state: { date: iso(d) } })} />

              <div className="hd-bento">
                <TextTile items={texts} className={dim('texts')} onOpen={() => navigate('/sms')} />
                <div className="hd-bento-col">
                  <CareTile care={care} className={dim('care')} onOpen={() => navigate('/cares')} />
                  <div className="hd-bento-pair">
                    <button type="button" className={`hd-tile hd-guests${dim('guests')}`} onClick={() => navigate('/guests')}>
                      <span className="hd-tile-label">Guest List</span>
                      <span className="hd-tile-stack">
                        <span className="hd-num">{gstats.prospects}</span>
                        <span className="hd-tile-sub">to follow up</span>
                      </span>
                    </button>
                    <BirthdayTile people={directory} className={dim('events')}
                      onOpen={m => navigate('/members', m ? { state: { openMember: m.id } } : undefined)} />
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* what members asked for from their profile in the app — only when something is waiting */}
          <MemberRequests />

          {/* prayer requests sent from the app (user, 2026-09-22) — the same, only while one waits */}
          <PrayerRequests />
        </div>
      </main>

    </div>
  );
}

/*
 * The month, with a dot under every day something is on and today ringed.
 * A day opens the calendar there; underneath, the next two things coming up.
 */
function MonthCard({ events, onDay, className = '' }) {
  const [month, setMonth] = useState(() => startOfMonth(new Date()));
  const todayISO = iso(new Date());

  /* Five rows when the month fits in five — a sixth of next month's days is noise. */
  const days = useMemo(() => {
    const g = monthGrid(month);
    while (g.length > 28 && g.slice(-7).every(d => d.getMonth() !== month.getMonth())) g.splice(-7);
    return g;
  }, [month]);

  const busy = useMemo(() => {
    const s = new Set();
    for (const d of days) if (events.some(e => eventCoversDay(e, d))) s.add(iso(d));
    return s;
  }, [days, events]);

  const next = useMemo(() => upcomingEvents(events, 2), [events]);
  const when = e => {
    const t = e.start_time ? fmtTime(e.start_time) : 'All day';
    return e.start_date <= todayISO ? t : `${parseISO(e.start_date).toLocaleDateString('en-US', { weekday: 'short' })} ${t}`;
  };

  return (
    <div className={`hd-tile hd-month${className}`}>
      <div className="hd-month-head">
        <h2 className="hd-month-title">{monthLabel(month)}</h2>
        <div className="hd-month-nav">
          <button type="button" aria-label="Previous month" onClick={() => setMonth(m => addMonths(m, -1))}><Icon d={P.chevL} size={14} /></button>
          <button type="button" aria-label="Next month" onClick={() => setMonth(m => addMonths(m, 1))}><Icon d={P.chevR} size={14} /></button>
        </div>
      </div>

      <div className="hd-month-grid">
        {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((w, i) => <span key={i} className="hd-month-wd" aria-hidden="true">{w}</span>)}
        {days.map(d => {
          const k = iso(d);
          const out = d.getMonth() !== month.getMonth();
          const isToday = k === todayISO;
          return (
            <button key={k} type="button" onClick={() => onDay(d)}
              className={`hd-day${out ? ' out' : ''}${isToday ? ' today' : ''}`}
              aria-current={isToday ? 'date' : undefined}
              aria-label={`${d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}${busy.has(k) ? ', something on' : ''}`}>
              <span className="hd-day-n">{d.getDate()}</span>
              <span className={`hd-day-dot${busy.has(k) && !isToday ? ' on' : ''}`} />
            </button>
          );
        })}
      </div>

      <ul className="hd-next" aria-label="Coming up">
        {next.length === 0 && <li className="hd-next-none">Nothing else on the calendar.</li>}
        {next.map(e => (
          <li key={e.id}><span className="hd-next-when">{when(e)}</span><span className="hd-next-what">{e.title}</span></li>
        ))}
      </ul>
    </div>
  );
}

/*
 * The most recent text sent from Texting, with the last two answers it drew
 * and — for a dinner invitation — the headcount, else how many replied.
 */
function TextTile({ items, onOpen, className = '' }) {
  const item = useMemo(() => {
    if (!items?.length) return null;
    const sent = items.filter(h => h.sentAt).sort((a, b) => b.sentAt.localeCompare(a.sentAt));
    return sent[0] || items[0];
  }, [items]);

  const big = item ? (item.showTally ? item.tally?.total || 0 : item.replies.length) : null;
  const caption = item ? (item.showTally ? 'coming to dinner' : big === 1 ? 'reply' : 'replies') : '';
  const latest = item ? item.replies.slice(0, 2) : [];

  return (
    <button type="button" className={`hd-tile hd-text${className}`} onClick={onOpen}>
      <span className="hd-tile-top"><span className="hd-tile-label">Last text</span><span className="hd-tile-open">Open<Icon d={P.arrowRight} size={14} /></span></span>
      {items === null ? (
        <span className="hd-text-empty">Loading…</span>
      ) : !item ? (
        <span className="hd-text-empty">Nothing sent yet. Texts you send appear here with their answers.</span>
      ) : (
        <>
          <span className="hd-bubbles">
            {latest.map(r => <span key={r.id} className="hd-bubble">{r.body}</span>)}
          </span>
          <span className="hd-tile-stack">
            <span className="hd-num hd-num-xl">{big}</span>
            <span className="hd-text-cap">{caption}</span>
            <span className="hd-tile-sub">
              {item.label}{item.sentAt ? ` · sent ${sentWhen(item.sentAt)}` : ''}{item.people ? ` to ${plural(item.people, 'person', 'people')}` : ''}
            </span>
          </span>
        </>
      )}
    </button>
  );
}

/* How many are in care, and the two things most worth knowing about them. */
function CareTile({ care, onOpen, className = '' }) {
  const lines = [
    care.needsAttention && `${care.needsAttention} ${care.needsAttention === 1 ? 'needs' : 'need'} attention`,
    care.hospitalized && `${care.hospitalized} in the hospital`,
    care.notVisited && `${care.notVisited} not visited yet`,
    care.surgeries && plural(care.surgeries, 'surgery', 'surgeries'),
    care.prayer && plural(care.prayer, 'prayer request', 'prayer requests'),
  ].filter(Boolean).slice(0, 2);

  return (
    <button type="button" className={`hd-tile hd-care${className}`} onClick={onOpen}>
      <span className="hd-tile-top"><span className="hd-tile-label">Care List</span><span className="hd-tile-open">Open<Icon d={P.arrowRight} size={14} /></span></span>
      <span className="hd-care-body">
        <span className="hd-care-count"><span className="hd-num">{care.active}</span><span className="hd-tile-sub">in care</span></span>
        <span className="hd-care-lines">
          {(lines.length ? lines : ['Everyone has been seen']).map((l, i) => (
            <span key={l} className="hd-care-line"><span className={`hd-care-dot${i === 0 && lines.length ? ' on' : ''}`} />{l}</span>
          ))}
        </span>
      </span>
    </button>
  );
}

/*
 * The week's birthdays (user, 2026-10-21, in place of the Sunday tile: "Change
 * this to something else"): how many in the directory have one in the next
 * seven days, and who; with none this week, the next one coming. Pressing it
 * opens whoever is next.
 */
function upcomingBirthdays(people, from = new Date()) {
  const day0 = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  const out = [];
  for (const m of people) {
    if (isInactive(m)) continue;
    const b = String(m.birthday || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!b) continue;
    let next = new Date(day0.getFullYear(), +b[2] - 1, +b[3]);
    if (next < day0) next = new Date(day0.getFullYear() + 1, +b[2] - 1, +b[3]);
    out.push({ m, next, days: Math.round((next - day0) / 864e5) });
  }
  return out.sort((a, b) => a.days - b.days || String(a.m.name).localeCompare(String(b.m.name)));
}
const firstOf = n => String(n || '').trim().split(/\s+/)[0];
const namesLine = list => {
  const names = list.map(x => firstOf(x.m.name));
  return names.length <= 2 ? names.join(' and ') : `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
};

function BirthdayTile({ people, onOpen, className = '' }) {
  const all = useMemo(() => upcomingBirthdays(people), [people]);
  const week = all.filter(x => x.days < 7);
  const today = week.filter(x => x.days === 0);
  const next = all[0];
  return (
    <button type="button" className={`hd-tile hd-bdays${className}`} onClick={() => onOpen(next?.m)}>
      <span className="hd-tile-top"><span className="hd-tile-label">Birthdays</span><span className="hd-tile-open">Open<Icon d={P.arrowRight} size={14} /></span></span>
      <span className="hd-tile-stack">
        {week.length > 0 ? (<>
          <span className="hd-num">{week.length}</span>
          <span className="hd-tile-sub">
            {today.length ? `Today: ${namesLine(today)}` : `This week: ${namesLine(week)}`}
          </span>
        </>) : next ? (<>
          <span className="hd-num hd-num-date">{next.next.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span>
          <span className="hd-tile-sub">Next: {next.m.name}</span>
        </>) : (<>
          <span className="hd-num">—</span>
          <span className="hd-tile-sub">No birthdays in the directory yet</span>
        </>)}
      </span>
    </button>
  );
}
