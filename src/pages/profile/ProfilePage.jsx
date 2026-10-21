import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import TopNav from '../../components/TopNav';
import { P, Icon } from '../../lib/icons';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { useSettings } from '../../context/SettingsContext';
import { useIsMobile } from '../../lib/useIsMobile';
import { useCountUp } from '../../lib/useCountUp';
import { confirmDialog, alertDialog } from '../../lib/dialog';
import { flashSaved } from '../../lib/flash';
import { ptoDays, normalizeRole, isMaintenance } from '../../lib/admin';
import { iso, addDays, startOfWeek } from '../../lib/calendar';
import { fetchEntries, minutesOf } from '../../lib/timecards';
import { fetchMyTimeOff, cancelTimeOff, offDates, fmtDays, daysWord } from '../../lib/staffOff';
import RequestTimeOff from './RequestTimeOff';
import './Profile.css';

/*
 * Your profile (user, 2026-10-21: "Create a profile page for the Pillar user
 * (staff). It should show how much time they have, requesting time off, etc").
 *
 * The person signed in: their PTO as the Care List's big-number tiles — days
 * left, days used, days waiting on approval, and for someone on the timecard
 * their hours this week — then their time off, with Request time off, and
 * their account. A request goes to Admin → Time Off to be approved; until it
 * is, it can be taken back here.
 */
const initialsOf = n => String(n || '').trim().split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase() || '?';
/* What a request takes: what it recorded, else its dates; an entry that was not taken from PTO, nothing. */
const takes = r => (r.pto_days === null || r.pto_days === undefined ? ptoDays(r) : Number(r.pto_days));
const STATUS = { Pending: 'Waiting', Approved: 'Approved', Denied: 'Denied' };

export default function ProfilePage() {
  const { user, profile, signOut } = useAuth();
  const { openSettings } = useSettings();
  const isMobile = useIsMobile();
  const navigate = useNavigate();
  const [me, setMe] = useState(profile || null);
  const [offs, setOffs] = useState({ rows: [], missing: false, loaded: false });
  const [weekMinutes, setWeekMinutes] = useState(null);
  const [asking, setAsking] = useState(false);
  const [showAll, setShowAll] = useState(false);

  const load = useCallback(async () => {
    if (!user?.id) return;
    /* Fresh from the database: PTO moves when Admin approves something. */
    const { data } = await supabase.from('staff').select('*').eq('id', user.id).single();
    const person = data || profile;
    setMe(person);
    const mine = await fetchMyTimeOff(person);
    setOffs({ ...mine, loaded: true });
    if (person?.part_time) {
      const from = startOfWeek(new Date());
      const { rows } = await fetchEntries(from, addDays(from, 7));
      setWeekMinutes(rows.filter(e => e.staff_id === user.id).reduce((n, e) => n + minutesOf(e), 0));
    } else setWeekMinutes(null);
  }, [user?.id, profile]);
  useEffect(() => { load(); }, [load]);

  const total = Number(me?.pto_total ?? 15);
  const used = Number(me?.pto_used ?? 0);
  const left = total - used;
  const today = iso(new Date());

  /* Waiting first, soonest first; then what is coming up; then the rest, latest first. */
  const { waiting, coming, past } = useMemo(() => {
    const rows = offs.rows;
    const bySoonest = (a, b) => String(a.start_date).localeCompare(String(b.start_date));
    return {
      waiting: rows.filter(r => r.status === 'Pending').sort(bySoonest),
      coming: rows.filter(r => r.status === 'Approved' && (r.end_date || r.start_date) >= today).sort(bySoonest),
      past: rows.filter(r => r.status === 'Denied' || (r.status === 'Approved' && (r.end_date || r.start_date) < today)),
    };
  }, [offs.rows, today]);
  const waitingDays = waiting.reduce((n, r) => n + takes(r), 0);
  const shownPast = showAll ? past : past.slice(0, 4);

  async function cancel(r) {
    if (!(await confirmDialog({ message: `Take back your request for ${offDates(r)}?`, confirmLabel: 'Take it back', danger: true }))) return;
    const { error } = await cancelTimeOff(r.id);
    if (error) return alertDialog(`Couldn't take it back: ${error.message}`);
    flashSaved('Request taken back');
    load();
  }

  const name = me?.name || profile?.name || '';
  const words = name.trim().split(/\s+/);
  const lastWord = words.length > 1 ? words.pop() : '';
  const role = [me?.title, me?.department].filter(Boolean).join(' · ') || normalizeRole(me?.role);

  const row = r => (
    <li key={r.id} className="pf-off">
      <span className={`pf-status ${String(r.status).toLowerCase()}`}>{STATUS[r.status] || r.status}</span>
      <span className="pf-off-text">
        <span className="pf-off-dates">{offDates(r)}</span>
        <span className="pf-off-sub">
          {[takes(r) ? daysWord(takes(r)) : 'Not from PTO', r.reason, r.status === 'Denied' && r.deny_reason].filter(Boolean).join(' · ')}
        </span>
      </span>
      {r.status === 'Pending' && (
        <button type="button" className="pf-off-cancel" onClick={() => cancel(r)}>Take back</button>
      )}
    </li>
  );

  return (
    <div className="pf-wrap">
      <TopNav />
      <main className="pf-scroll">
        <div className="pf-container">
          <header className="pf-hero">
            <span className="pf-ava" aria-hidden="true">
              {me?.avatar_url ? <img src={me.avatar_url} alt="" /> : initialsOf(name)}
            </span>
            <div className="pf-hero-text">
              <span className="pf-pill">Your profile</span>
              <h1 className="pf-title">{words.join(' ')}{lastWord && <> <em>{lastWord}</em></>}</h1>
              {role && <p className="pf-role">{role}</p>}
            </div>
          </header>

          <section className="pf-tiles" aria-label="Your time">
            <Tile tone="navy" label="PTO days left" value={left} sub={`of ${fmtDays(total)} this year`} />
            <Tile tone="soft" label="Days used" value={used} sub={used ? 'Approved time off' : 'None yet this year'} />
            <Tile tone="pale" label="Waiting" value={waitingDays}
              sub={waiting.length ? `${waiting.length} ${waiting.length === 1 ? 'request' : 'requests'} to approve` : 'Nothing waiting'} />
            {weekMinutes !== null && (
              <Tile tone="blue" label="Hours this week" value={Math.round(weekMinutes / 15) / 4} sub="On the timecard" />
            )}
          </section>

          <section className="pf-card" aria-labelledby="pf-off-h">
            <div className="pf-card-head">
              <h2 id="pf-off-h">Time <em>off</em></h2>
              <button type="button" className="pf-ask" onClick={() => setAsking(true)} disabled={offs.missing}>
                <Icon d={P.plus} size={16} />Request time off
              </button>
            </div>
            {!offs.loaded ? (
              <p className="pf-empty">Loading…</p>
            ) : offs.missing ? (
              <p className="pf-empty">Time off needs supabase/admin-schema.sql run first.</p>
            ) : !waiting.length && !coming.length && !past.length ? (
              <p className="pf-empty">No time off yet.</p>
            ) : (<>
              {(waiting.length > 0 || coming.length > 0) && <ul className="pf-offs">{[...waiting, ...coming].map(row)}</ul>}
              {past.length > 0 && (<>
                <p className="pf-sub-h">Earlier</p>
                <ul className="pf-offs">{shownPast.map(row)}</ul>
                {past.length > shownPast.length && (
                  <button type="button" className="pf-more" onClick={() => setShowAll(true)}>Show all {past.length}</button>
                )}
              </>)}
            </>)}
          </section>

          <section className="pf-card" aria-labelledby="pf-acct-h">
            <div className="pf-card-head">
              <h2 id="pf-acct-h">Your <em>account</em></h2>
            </div>
            <dl className="pf-facts">
              {me?.email && (<div><dt>Email</dt><dd>{me.email}</dd></div>)}
              {me?.phone && (<div><dt>Phone</dt><dd>{me.phone}</dd></div>)}
              <div><dt>Role</dt><dd>{normalizeRole(me?.role)}</dd></div>
            </dl>
            <div className="pf-actions">
              {/* The timeclock, for whoever clocks in — and for an admin, to try it. */}
              {(me?.part_time || isMaintenance(me) || normalizeRole(me?.role) === 'Admin') && (
                <button type="button" className="pf-btn" onClick={() => navigate('/timeclock')}>
                  <Icon d={P.clock} size={16} />Timeclock
                </button>
              )}
              {!isMobile && (
                <button type="button" className="pf-btn" onClick={() => openSettings('security')}>
                  <Icon d={P.lock} size={16} />Change PIN
                </button>
              )}
              <button type="button" className="pf-btn ghost" onClick={() => signOut()}>Sign out</button>
            </div>
          </section>
        </div>
      </main>

      {asking && me && (
        <RequestTimeOff me={me} left={left} total={total} waiting={waitingDays}
          onClose={() => setAsking(false)}
          onSent={() => { setAsking(false); flashSaved('Request sent'); load(); }} />
      )}
    </div>
  );
}

/* One of the big-number tiles, counting up as the Care List's do. */
function Tile({ tone, label, value, sub }) {
  const shown = useCountUp(value);
  return (
    <div className={`pf-tile ${tone}`}>
      <span className="pf-tile-label">{label}</span>
      <span className="pf-tile-foot">
        <span className="pf-tile-value">{fmtDays(shown)}</span>
        <span className="pf-tile-sub">{sub}</span>
      </span>
    </div>
  );
}
