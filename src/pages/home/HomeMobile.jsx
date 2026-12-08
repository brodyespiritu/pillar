import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { P, Icon } from '../../lib/icons';
import { useGlobalSearch } from '../../lib/globalSearch';
import { parseISO, fmtTime } from '../../lib/calendar';
import { useCountUp } from '../../lib/useCountUp';
import { upcomingBirthdays, namesLine } from '../../lib/birthdays';
import { tapSelect } from '../../lib/haptics';
import MemberRequests from './MemberRequests';
import InfoUpdates from './InfoUpdates';
import PrayerRequests from './PrayerRequests';
// TESTING — delete this line and the <AppReports /> below when the app's test kit goes
import AppReports from './AppReports';
import './HomeMobile.css';

/*
 * Home on a phone, in the new look (user, 2026-10-21: "Start redoing the
 * pillar app for phones. Let's start by redoing the homepage to match our new
 * design system").
 *
 * The computer's Home, made for one hand: the date and the greeting — "Here's
 * the week ahead" with its last word in italic — and search, on a navy band
 * that runs up under the status bar (the phone app draws the clock in white,
 * so the top of the screen stays dark). Then the same tiles, with the same
 * fills: the Care List in white, the Guest List in navy, Birthdays in soft
 * blue, their counts running up as the Care List's do. Then the next seven
 * days. Your initials open your profile.
 *
 * Sized for a congregation that skews older: 17px text, rows of 72px, nothing
 * smaller than a 48px tap target.
 */

const initialsOf = name => (name || '')
  .split(' ').filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || 'P';
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export default function HomeMobile({ greeting, firstName, profile, today, care, guests, directory, events }) {
  const navigate = useNavigate();
  const [q, setQ] = useState('');

  const search = useGlobalSearch(q);
  const hits = search ? [...search.current, ...search.across] : [];
  const goSearch = item => { setQ(''); navigate(item.to, item.state ? { state: item.state } : undefined); };
  const onSubmit = e => { e.preventDefault(); if (hits.length) goSearch(hits[0]); };
  const go = (to, state) => { tapSelect(); navigate(to, state ? { state } : undefined); };

  /* The next seven days, soonest first. */
  const upcoming = useMemo(() => {
    const day0 = new Date(); day0.setHours(0, 0, 0, 0);
    const end = new Date(day0); end.setDate(end.getDate() + 7);
    return (events || [])
      .filter(e => { const d = parseISO(e.start_date); return d >= day0 && d < end; })
      .sort((a, b) => String(a.start_date).localeCompare(String(b.start_date))
        || String(a.start_time || '').localeCompare(String(b.start_time || '')))
      .slice(0, 5);
  }, [events]);

  return (
    <div className="hm-wrap">
      <main className="hm-scroll">

        {/* ── The greeting, on navy up under the status bar ── */}
        <header className="hm-hero">
          <div className="hm-hero-row">
            <span className="hm-date">{today}</span>
            <button type="button" className="hm-avatar" onClick={() => go('/profile')} aria-label="Your profile">
              {initialsOf(profile?.name)}
            </button>
          </div>

          <h1 className="hm-title">{greeting}, {firstName}.<br />Here’s the <em>week</em> ahead.</h1>

          <form className="hm-search" role="search" onSubmit={onSubmit}>
            <Icon d={P.search} size={20} className="hm-search-lens" />
            <input
              value={q}
              onChange={e => setQ(e.target.value)}
              onKeyDown={e => e.key === 'Escape' && setQ('')}
              placeholder="Search Pillar"
              autoComplete="off"
              aria-label="Search Pillar"
            />
            {q && (
              <button type="button" className="hm-search-x" onClick={() => setQ('')} aria-label="Clear search">
                <Icon d={P.close} size={16} />
              </button>
            )}
            <button type="submit" className="hm-search-go" aria-label="Search" disabled={!hits.length}>
              <Icon d={P.arrowRight} size={19} />
            </button>
          </form>

          {search && (<>
            <div className="hm-search-backdrop" onClick={() => setQ('')} />
            <div className="hm-search-menu">
              {search.loading && <p className="hm-search-empty">Searching…</p>}
              {hits.slice(0, 8).map((r, i) => (
                <button type="button" key={i} className="hm-search-item" onClick={() => goSearch(r)}>
                  <span className="hm-search-ic"><Icon d={r.icon} size={19} /></span>
                  <span className="hm-search-txt">
                    <span className="hm-search-name">{r.name}</span>
                    <span className="hm-search-sub">{r.sub}</span>
                  </span>
                </button>
              ))}
              {!search.loading && hits.length === 0 && (
                <p className="hm-search-empty">No results for “{q.trim()}”.</p>
              )}
            </div>
          </>)}
        </header>

        {/* What members asked for from their profile in the app, prayer requests
            sent from the app, and testers' reports — each only while one waits. */}
        <div className="hm-requests"><MemberRequests /></div>
        <div className="hm-requests"><InfoUpdates /></div>
        <div className="hm-requests"><PrayerRequests /></div>
        {/* TESTING — delete with AppReports.jsx/.css when the app's test kit goes */}
        <div className="hm-requests"><AppReports /></div>

        <div className="hm-body">
          {/* ── The tiles: what changes week to week ── */}
          <section className="hm-tiles" aria-label="This week at a glance">
            <CareTile care={care} onOpen={() => go('/cares')} />
            <GuestTile guests={guests} onOpen={() => go('/guests')} />
            <BirthdayTile people={directory} onOpen={m => go('/members', m ? { openMember: m.id } : null)} />
          </section>

          {/* ── The next seven days ── */}
          <section className="hm-week" aria-labelledby="hm-week-h">
            <div className="hm-week-head">
              <h2 id="hm-week-h" className="hm-h">Next seven <em>days</em></h2>
              <button type="button" className="hm-link" onClick={() => go('/calendar')}>
                Calendar<Icon d={P.arrowRight} size={15} />
              </button>
            </div>
            {upcoming.length ? (
              <div className="hm-events">
                {upcoming.map((ev, i) => {
                  const d = parseISO(ev.start_date);
                  return (
                    <button key={ev.id} type="button" className="hm-event" style={{ '--i': i }}
                      onClick={() => go('/calendar', { date: ev.start_date })}>
                      <span className="hm-event-date">
                        <span className="hm-event-wd">{d.toLocaleDateString('en-US', { weekday: 'short' })}</span>
                        <span className="hm-event-n">{d.getDate()}</span>
                      </span>
                      <span className="hm-event-txt">
                        <span className="hm-event-name">{ev.title}</span>
                        <span className="hm-event-sub">
                          {[ev.start_time ? fmtTime(ev.start_time) : 'All day', ev.location].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                      <Icon d={P.chevR} size={18} className="hm-event-go" />
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="hm-empty">Nothing on the calendar this week.</p>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}

/* How many are in care, and the two things most worth knowing about them. */
function CareTile({ care, onOpen }) {
  const shown = useCountUp(care?.active || 0);
  const lines = [
    care?.needsAttention && `${care.needsAttention} ${care.needsAttention === 1 ? 'needs' : 'need'} attention`,
    care?.hospitalized && `${care.hospitalized} in the hospital`,
    care?.notVisited && `${care.notVisited} not visited yet`,
    care?.surgeries && plural(care.surgeries, 'surgery', 'surgeries'),
    care?.prayer && plural(care.prayer, 'prayer request', 'prayer requests'),
  ].filter(Boolean).slice(0, 2);
  return (
    <button type="button" className="hm-tile hm-care" onClick={onOpen}>
      <span className="hm-tile-top"><span>Care List</span><Icon d={P.arrowRight} size={17} /></span>
      <span className="hm-care-body">
        <span className="hm-tile-stack">
          <span className="hm-num">{shown}</span>
          <span className="hm-tile-sub">in care</span>
        </span>
        <span className="hm-care-lines">
          {(lines.length ? lines : ['Everyone has been seen']).map((l, i) => (
            <span key={l} className="hm-care-line"><span className={`hm-care-dot${i === 0 && lines.length ? ' on' : ''}`} />{l}</span>
          ))}
        </span>
      </span>
    </button>
  );
}

/* Prospects still to follow up. */
function GuestTile({ guests, onOpen }) {
  const shown = useCountUp(guests?.prospects || 0);
  return (
    <button type="button" className="hm-tile hm-guests" onClick={onOpen}>
      <span className="hm-tile-top"><span>Guest List</span><Icon d={P.arrowRight} size={17} /></span>
      <span className="hm-tile-stack">
        <span className="hm-num">{shown}</span>
        <span className="hm-tile-sub">to follow up</span>
      </span>
    </button>
  );
}

/* The week's birthdays; with none this week, the next one coming. */
function BirthdayTile({ people, onOpen }) {
  const all = useMemo(() => upcomingBirthdays(people), [people]);
  const week = all.filter(x => x.days < 7);
  const todays = week.filter(x => x.days === 0);
  const next = all[0];
  const shown = useCountUp(week.length);
  return (
    <button type="button" className="hm-tile hm-bdays" onClick={() => onOpen(next?.m)}>
      <span className="hm-tile-top"><span>Birthdays</span><Icon d={P.arrowRight} size={17} /></span>
      <span className="hm-tile-stack">
        {week.length > 0 ? (<>
          <span className="hm-num">{shown}</span>
          <span className="hm-tile-sub">{todays.length ? `Today: ${namesLine(todays)}` : `This week: ${namesLine(week)}`}</span>
        </>) : next ? (<>
          <span className="hm-num hm-num-date">{next.next.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span>
          <span className="hm-tile-sub">Next: {next.m.name}</span>
        </>) : (<>
          <span className="hm-num">—</span>
          <span className="hm-tile-sub">None on file yet</span>
        </>)}
      </span>
    </button>
  );
}
