import { confirmDialog, alertDialog } from "../../lib/dialog";
import { useState, useEffect, useMemo, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import TopNav from '../../components/TopNav';
import { P, Icon } from '../../lib/icons';
import {
  fetchMembers, deleteMember, computeStats,
  CATEGORIES, PRIORITIES, CATEGORY_COLORS, lastContacted,
  upcomingCareEvents, relativeDayLabel, fetchCarePhotos, carePhotoFor,
} from '../../lib/care';
import { initials } from '../../lib/members';
import MemberForm from './MemberForm';
import MemberProfile from './MemberProfile';
import BulkAddModal from './BulkAddModal';
import { buildCareDoc } from './pdfExport';
import DocPreviewModal from '../../components/DocPreviewModal';
import { useIsMobile } from '../../lib/useIsMobile';
import CaresMobile from './CaresMobile';
import LogContactSheet from './LogContactSheet';
import CareUpdatesSheet from './CareUpdatesSheet';
import { useAuth } from '../../context/AuthContext';
import { canSendCareUpdates } from '../../lib/careUpdates';
import { canSeeCareTexts } from '../../lib/careTexts';
import './CaresPage.css';

/*
 * The Care List on a computer (user, 2026-10-20: "Build 4 with my
 * adjustments"): the same page as before — search, the filter tiles, the week
 * of appointments, the people — drawn like the Home page. The tiles keep a
 * colour each (bright blue, soft blue, navy); the one showing carries a tick
 * and a ring. The summary sentence and the separate Update tile are gone;
 * emailing everyone's latest sits beside Care texts.
 */
const FILTERS = {
  active:     { label: 'Currently Active', tone: 'blue' },
  attention:  { label: 'Needs Attention',  tone: 'soft' },
  notVisited: { label: 'Not Yet Visited',  tone: 'navy' },
};

export default function CaresPage() {
  const location = useLocation();
  const isMobile = useIsMobile();
  const deepLinked = useRef(false);
  const [members, setMembers]   = useState([]);
  const [loading, setLoading]   = useState(true);
  const [filter, setFilter]     = useState(null);
  const [search, setSearch]     = useState('');
  const [priorityF, setPriorityF] = useState('All');
  const [categoryF, setCategoryF] = useState('All');
  const [formOpen, setFormOpen]     = useState(false);
  const [editMember, setEditMember] = useState(null);
  const [profileMember, setProfileMember] = useState(null);
  const [profileLogging, setProfileLogging] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  /* Phone-only: logging a contact without opening the whole profile. */
  const [logFor, setLogFor] = useState(null);
  const [photos, setPhotos] = useState(null);   // name → photo_url from the directory
  const [preview, setPreview] = useState(null); // { html, filename, heading }
  /* The Update button: only for staff an admin has allowed to email care updates. */
  const { profile } = useAuth();
  const canUpdate = canSendCareUpdates(profile);
  /* How the texts to deacons and staff are written — Cares access. */
  const canTexts = canSeeCareTexts(profile);
  const navigate = useNavigate();
  const [updatesOpen, setUpdatesOpen] = useState(false);

  const [holdProgress, setHoldProgress] = useState(0);
  const holdTimer = useRef(null);
  const holdRAF   = useRef(null);

  async function load() {
    setLoading(true);
    setMembers(await fetchMembers());
    setLoading(false);
  }
  useEffect(() => { load(); }, []);
  // Directory photos are independent of the care list — load once.
  useEffect(() => { fetchCarePhotos().then(setPhotos); }, []);

  // Deep link from global search → open the exact member's profile
  useEffect(() => {
    if (deepLinked.current) return;
    if (location.state?.add) {
      openAdd();
      deepLinked.current = true;
      return;
    }
    if (!members.length) return;
    const id = location.state?.openMember;
    if (id) {
      const m = members.find(x => x.id === id);
      if (m) { setProfileMember(m); setFilter('active'); setSearch(m.full_name); }
      deepLinked.current = true;
    }
  }, [members, location.state]);

  const stats = useMemo(() => computeStats(members), [members]);

  // The watcher: surgeries and appointments found in notes + surgery dates.
  const events = useMemo(() => upcomingCareEvents(members, new Date(), { pastDays: 60, aheadDays: 120 }), [members]);

  const filtered = useMemo(() => {
    let list = members;
    if (filter === 'active')     list = list.filter(m => m.status === 'Active');
    if (filter === 'attention')  list = list.filter(m => m.priority === 'High' && m.category !== 'Recovering');
    if (filter === 'notVisited') list = list.filter(m => !(m.contact_logs?.length));
    if (priorityF !== 'All') list = list.filter(m => m.priority === priorityF);
    if (categoryF !== 'All') list = list.filter(m => m.category === categoryF);
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter(m =>
        [m.full_name, m.phone, m.email, m.assigned_name, m.care_notes, m.family_member]
          .filter(Boolean).some(v => v.toLowerCase().includes(q)));
    }
    /*
     * Alphabetical by name.
     *
     * The list arrives ordered by priority then recency, which is right for a
     * digest and wrong for a roster: to check whether someone is on the list you
     * need to know where to look, and "somewhere among twenty-seven, ordered by
     * how urgent we think they are" is not a place.
     *
     * Base sensitivity so PANSY LOUDERMILK files under P beside Patty King
     * rather than clumping with the other shouted names — the list is typed by
     * different people and the casing is not consistent.
     */
    return [...list].sort((a, b) => String(a.full_name || '')
      .localeCompare(String(b.full_name || ''), undefined, { sensitivity: 'base' }));
  }, [members, filter, priorityF, categoryF, search]);

  function toggleFilter(key) {
    setFilter(f => (f === key ? null : key));
    setPriorityF('All'); setCategoryF('All'); setSearch('');
  }
  /* Additions are picked up by the next digest (8:00 AM, 1:00 PM, 5:00 PM)
     rather than texting staff the moment anyone touches a record. */
  function onCareSaved() {
    setFormOpen(false);
    load();
  }

  function openAdd()   { setEditMember(null); setFormOpen(true); }
  function openEdit(m) { setEditMember(m); setFormOpen(true); setProfileMember(null); }
  function openProfile(m, logging = false) { setProfileMember(m); setProfileLogging(logging); }

  async function handleDelete(m) {
    /* contact_logs cascades on delete, so this takes the whole care history
       with it — say so plainly rather than a generic "cannot be undone". */
    const logs = m.contact_logs?.length || 0;
    const ok = await confirmDialog({
      title: `Delete ${m.full_name}?`,
      message: logs
        ? `This also erases ${logs} contact log${logs === 1 ? '' : 's'} — their entire care history. This cannot be undone.`
        : 'This removes them from the care list. This cannot be undone.',
      danger: true,
      confirmLabel: 'Delete',
    });
    if (!ok) return;
    /* The delete used to be fire-and-forget: if RLS refused it, the list just
       reloaded with the member still there and no explanation. */
    const { error } = await deleteMember(m.id);
    if (error) {
      await alertDialog({ title: 'Could not delete', message: error.message });
      return;
    }
    setProfileMember(null);
    load();
  }

  /* hold-to-voice */
  function startHold() {
    const start = Date.now();
    holdRAF.current = requestAnimationFrame(function tick() {
      const p = Math.min((Date.now() - start) / 1000, 1);
      setHoldProgress(p);
      if (p < 1) holdRAF.current = requestAnimationFrame(tick);
    });
    holdTimer.current = setTimeout(() => { endHold(); startVoiceSearch(); }, 1000);
  }
  function endHold() {
    clearTimeout(holdTimer.current);
    cancelAnimationFrame(holdRAF.current);
    setHoldProgress(0);
  }
  function handleAddClick() { if (holdProgress === 0) openAdd(); }

  function startVoiceSearch() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { openAdd(); return; }
    const rec = new SR();
    rec.lang = 'en-US';
    rec.onresult = e => { setSearch(e.results[0][0].transcript); setFilter('active'); };
    rec.start();
  }

  /* Both layouts open the same forms, profile card and print preview. */
  const modals = (
    <>
    {formOpen && (
      <MemberForm member={editMember} onClose={() => setFormOpen(false)} onSaved={onCareSaved} />
    )}
    {profileMember && (
      <MemberProfile member={profileMember} startLogging={profileLogging}
        onClose={() => { setProfileMember(null); setProfileLogging(false); }}
        onEdit={openEdit} onDelete={handleDelete} onChanged={load} />
    )}
    {bulkOpen && (
      <BulkAddModal onClose={() => setBulkOpen(false)} onSaved={() => { setBulkOpen(false); load(); }} />
    )}
    {preview && (
      <DocPreviewModal
        html={preview.html}
        filename={preview.filename}
        landscape={preview.landscape}
        title={`${preview.heading} — ${filtered.length} ${filtered.length === 1 ? 'person' : 'people'}`}
        onClose={() => setPreview(null)}
      />
    )}
    {updatesOpen && canUpdate && (
      <CareUpdatesSheet members={members} onClose={() => setUpdatesOpen(false)} />
    )}
    </>
  );

  if (isMobile) {
    return (
      <>
        <CaresMobile
          members={members}
          loading={loading}
          onAdd={openAdd}
          onUpdates={canUpdate ? () => setUpdatesOpen(true) : null}
          onLogContact={setLogFor}
        />
        {logFor && (
          <LogContactSheet
            member={logFor}
            onClose={() => setLogFor(null)}
            onSaved={() => { setLogFor(null); load(); }}
          />
        )}
        {modals}
      </>
    );
  }

  return (
    <div className="cp-wrap">
      <TopNav />

      <main className="cp-scroll">
        <div className="cp-container">
          {/* ── Title, and finding someone ── */}
          <header className="cp-hero">
            <div className="cp-hero-l">
              <span className="cp-pill">Pastoral Care</span>
              <h1 className="cp-title">Care <em>List</em></h1>
            </div>

            <div className="cp-find">
              <div className="cp-search">
                <Icon d={P.search} size={18} className="cp-search-icon" />
                <input
                  placeholder="Search by name, phone, or staff"
                  aria-label="Search the Care List"
                  value={search}
                  onChange={e => { setSearch(e.target.value); if (!filter) setFilter('active'); }}
                />
                <button type="button" className="cp-mic" onClick={startVoiceSearch} aria-label="Search by voice">
                  <Icon d={P.mic} size={18} />
                </button>
              </div>
              <div className="cp-find-row">
                <div className="cp-select">
                  <select value={priorityF} aria-label="Priority"
                    onChange={e => { setPriorityF(e.target.value); if (!filter) setFilter('active'); }}>
                    <option value="All">All priorities</option>
                    {PRIORITIES.map(p => <option key={p} value={p}>{p} priority</option>)}
                  </select>
                </div>
                {canTexts && (
                  <button type="button" className="cp-chip" onClick={() => navigate('/cares/texts')}>Care texts</button>
                )}
                {canUpdate && (
                  <button type="button" className="cp-chip" onClick={() => setUpdatesOpen(true)}>Email updates</button>
                )}
              </div>
            </div>
          </header>

          {/* ── Add, and the three filters ── */}
          <div className="cp-filters">
            <button
              type="button"
              className={`qb qb-add${holdProgress > 0 ? ' holding' : ''}`}
              onPointerDown={startHold} onPointerUp={endHold} onPointerLeave={endHold}
              onClick={handleAddClick}
            >
              <span className="qb-hold-fill" style={{ height: `${holdProgress * 100}%` }} />
              <span className="qb-label">Add matter</span>
              <span className="qb-add-foot">
                <span className="qb-plus" aria-hidden="true">{holdProgress > 0.45 ? <Icon d={P.mic} size={64} /> : '+'}</span>
                <span className="qb-hint">{holdProgress > 0 ? 'Keep holding' : 'Hold to speak'}</span>
              </span>
            </button>
            <QB k="active"     value={stats.active}         filter={filter} toggle={toggleFilter} />
            <QB k="attention"  value={stats.needsAttention} filter={filter} toggle={toggleFilter} />
            <QB k="notVisited" value={stats.notVisited}     filter={filter} toggle={toggleFilter} />
          </div>

          {/* ── Schedule: one calendar week (notes watcher) ── */}
          {events.length > 0 && <CareWeekStrip events={events} onOpen={openProfile} />}

          {/* ── Results ── */}
          {filter ? (
            <section className="cp-results">
              <div className="cp-results-head">
                <h2 className="cp-results-title">{FILTERS[filter].label}<span className="cp-count">{filtered.length}</span></h2>
                <div className="cp-results-tools">
                  {/* The page search sits far above this list; once you have
                      scrolled to the names it is off screen, so the same filter is
                      offered here. Bound to the same state, so the two can never
                      disagree about what is being shown. */}
                  <div className="cp-results-find">
                    <Icon d={P.search} size={16} className="cp-results-find-icon" />
                    <input
                      type="search"
                      value={search}
                      onChange={e => setSearch(e.target.value)}
                      placeholder="Search a name, phone, or note"
                      aria-label={`Search ${FILTERS[filter].label}`}
                    />
                    {search && (
                      <button type="button" className="cp-results-find-clear" onClick={() => setSearch('')} aria-label="Clear search">
                        <Icon d={P.close} size={14} />
                      </button>
                    )}
                  </div>
                  <div className="cp-select sm">
                    <select value={categoryF} aria-label="Category" onChange={e => setCategoryF(e.target.value)}>
                      <option value="All">All categories</option>
                      {CATEGORIES.map(c => <option key={c}>{c}</option>)}
                    </select>
                  </div>
                  <button type="button" className="cp-chip sm" onClick={() => setPreview(buildCareDoc(filtered))}>Export PDF</button>
                  <button type="button" className="cp-chip sm ghost" onClick={() => setFilter(null)}>Hide</button>
                </div>
              </div>

              {loading ? (
                <div className="cp-state">Loading…</div>
              ) : filtered.length === 0 ? (
                <div className="cp-state">No members match this filter.</div>
              ) : (
                /* Keyed by the filter, so picking another tile deals the cards in again. */
                <div className="cp-cards" key={filter}>
                  {filtered.map((m, i) => (
                    <MemberCard key={m.id} member={m} photos={photos} delay={Math.min(i, 12) * 45}
                      onOpen={() => openProfile(m)}
                      onEdit={() => openEdit(m)}
                      onUpdate={() => openProfile(m, true)}
                      onDelete={() => handleDelete(m)}
                    />
                  ))}
                </div>
              )}
            </section>
          ) : (
            <div className="cp-empty">
              <p className="cp-empty-title">Pick a tile to see who’s in care</p>
              <p className="cp-empty-sub">Or start typing a name above.</p>
            </div>
          )}
        </div>
      </main>

      {modals}
    </div>
  );
}

/* One calendar week of appointments & surgeries. Sunday-start, arrows page by
   week, today in bright blue. */
function CareWeekStrip({ events, onOpen }) {
  const [offset, setOffset] = useState(0);
  const today = new Date();
  const day0 = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const weekStart = new Date(day0.getTime() - day0.getDay() * 864e5 + offset * 7 * 864e5);
  const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const todayIso = iso(day0);

  const byDate = useMemo(() => {
    const m = new Map();
    for (const ev of events) {
      if (!m.has(ev.date)) m.set(ev.date, []);
      m.get(ev.date).push(ev);
    }
    return m;
  }, [events]);

  const days = Array.from({ length: 7 }, (_, i) => new Date(weekStart.getTime() + i * 864e5));
  const fmt = d => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const range = `${fmt(days[0])} – ${fmt(days[6])}`;

  return (
    <section className="cwk" aria-label="Appointments and surgeries">
      <div className="cwk-inner">
        <div className="cwk-head">
          <span className="cwk-title-wrap">
            <span className="cwk-title">Appointments &amp; Surgeries</span>
            <span className="cwk-range">{range}</span>
            {offset !== 0 && <button type="button" className="cwk-today" onClick={() => setOffset(0)}>Back to today</button>}
          </span>
          <span className="cwk-nav">
            <button type="button" onClick={() => setOffset(o => o - 1)} aria-label="Previous week"><Icon d={P.chevL} size={18} /></button>
            <button type="button" onClick={() => setOffset(o => o + 1)} aria-label="Next week"><Icon d={P.chevR} size={18} /></button>
          </span>
        </div>
        {days.map(d => {
          const key = iso(d);
          const list = byDate.get(key) || [];
          const shown = list.slice(0, 2);
          const isToday = key === todayIso;
          return (
            <div key={key} className={`cwk-day${isToday ? ' today' : ''}`}>
              <span className="cwk-dow">{isToday ? 'Today' : d.toLocaleDateString('en-US', { weekday: 'short' })}</span>
              <span className="cwk-num">{d.getDate()}</span>
              {shown.map((ev, i) => (
                <button key={i} type="button"
                  className={`cwk-chip ${ev.kind === 'Surgery' ? 'surg' : 'appt'}`}
                  title={ev.snippet}
                  onClick={() => onOpen(ev.member)}>
                  {ev.time && <span className="cwk-chip-time">{ev.time.label}</span>}
                  <span className="cwk-chip-name">{ev.member.full_name}</span>
                </button>
              ))}
              {list.length > 2 && <span className="cwk-more">+{list.length - 2}</span>}
            </div>
          );
        })}
      </div>
    </section>
  );
}

/* A count that runs up to its new value (user, 2026-10-20: "make sure care list
   page is animated too"), or simply changes for anyone who has reduced motion set. */
function useCountUp(value, ms = 800) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const start = from.current, end = value;
    if (start === end) return undefined;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { from.current = end; setShown(end); return undefined; }
    const t0 = performance.now();
    let raf;
    const tick = now => {
      const p = Math.min((now - t0) / ms, 1);
      setShown(Math.round(start + (end - start) * (1 - (1 - p) ** 3)));
      if (p < 1) raf = requestAnimationFrame(tick); else from.current = end;
    };
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); from.current = end; setShown(end); };
  }, [value, ms]);
  return shown;
}

/* A filter tile: its own colour always; the one showing has a tick and a ring. */
function QB({ k, value, filter, toggle }) {
  const f = FILTERS[k];
  const on = filter === k;
  const shown = useCountUp(value);
  return (
    <button type="button" className={`qb qb-${f.tone}${on ? ' on' : ''}`} aria-pressed={on} onClick={() => toggle(k)}>
      <span className="qb-label">{f.label}{on && <Icon d={P.check} size={18} />}</span>
      <span className="qb-value">{shown}</span>
    </button>
  );
}

/* ── Profile photo, matched from the church directory ── */
export function CareAvatar({ name, photos, size = 26 }) {
  const src = carePhotoFor(photos, name);
  return (
    <span className="care-av" style={{ '--s': `${size}px` }} title={name}>
      {src ? <img src={src} alt="" /> : <span>{initials(name)}</span>}
    </span>
  );
}

/* "Oct 15", or "Oct 15, 2025" from another year. */
function shortDate(d) {
  const x = new Date(d);
  const opts = { month: 'short', day: 'numeric' };
  if (x.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
  return x.toLocaleDateString('en-US', opts);
}

/* ── Member card: the name large, then category and last contact as pills.
   Edit / Update / Delete come up beside the arrow on hover. ── */
function MemberCard({ member, photos, delay = 0, onOpen, onEdit, onUpdate, onDelete }) {
  const lc = lastContacted(member);
  return (
    <article className="mc" onClick={onOpen} style={{ '--cc': CATEGORY_COLORS[member.category] || '#6B7280', '--d': `${delay}ms` }}>
      <div className="mc-top">
        <div className="mc-who">
          <h3 className="mc-name">{member.full_name}</h3>
          {member.family_member && <p className="mc-family">{member.family_member}</p>}
        </div>
        <CareAvatar name={member.full_name} photos={photos} size={44} />
      </div>

      <div className="mc-pills">
        <span className="mc-cat">{member.category}</span>
        <span className={`mc-last${lc ? '' : ' none'}`}>{lc ? `Last contact ${shortDate(lc)}` : 'Not yet visited'}</span>
      </div>

      <div className="mc-foot" onClick={e => e.stopPropagation()}>
        <div className="mc-hover">
          <button type="button" className="mc-hbtn" onClick={onEdit}>Edit</button>
          <button type="button" className="mc-hbtn primary" onClick={onUpdate}>Update</button>
          <button type="button" className="mc-hbtn danger" onClick={onDelete}
            title={`Delete ${member.full_name}`} aria-label={`Delete ${member.full_name}`}>
            <Icon d={P.trash} size={15} />
          </button>
        </div>
        <button type="button" className="mc-view" onClick={onOpen} aria-label={`View ${member.full_name}`}>
          <Icon d={P.arrowRight} size={18} />
        </button>
      </div>
    </article>
  );
}

export function PriorityBadge({ p }) {
  return <span className={`pb pb-${p?.toLowerCase()}`}>{p}</span>;
}
