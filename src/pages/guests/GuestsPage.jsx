import { confirmDialog, alertDialog } from "../../lib/dialog";
import { useState, useEffect, useMemo, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import TopNav from '../../components/TopNav';
import RowMenu from '../../components/RowMenu';
import { flashSaved } from '../../lib/flash';
import { P, Icon } from '../../lib/icons';
import {
  fetchGuests, deleteGuests, saveGuest, computeGuestStats,
  isProspect, TYPE_COLORS, STATUS_COLORS, parseGuestName,
  guestWeekStart, guestWeekLabel, inGuestWeek, listGuestWeeks, msUntilNextReset,
  fetchGreeterComments,
} from '../../lib/guests';
import GuestTypePicker from './GuestTypePicker';
import GuestForm from './GuestForm';
import CommentModal from './CommentModal';
import NewConnectionModal from './NewConnectionModal';
import TextProspectsModal from './TextProspectsModal';
import ConversationsModal from './ConversationsModal';
import EmailTemplatePicker from './EmailTemplatePicker';
import TransferToDirectory from './TransferToDirectory';
import { buildGuestsDoc, buildProspectsDoc } from './guestPdf';
import { useCountUp } from '../../lib/useCountUp';
import { buildCareDoc } from '../care/pdfExport';
import { fetchMembers as fetchCareMembers } from '../../lib/care';
import DocPreviewModal from '../../components/DocPreviewModal';
import '../care/Modal.css';
import '../../styles/sheetForm.css';
import './Guests.css';

/*
 * The Guest List (user, 2026-10-21: "redesign our guest system to match our new
 * design"), drawn like the Care List: a large title with the search beside it,
 * then tall tiles with big counts. The tiles are the lists — Guests, Weekly
 * prospects, All prospects and the week's Recap — and the one showing carries
 * a tick and a ring. Its people follow in one white card.
 */
const LISTS = {
  guests:    { label: 'Guests',           tone: 'blue' },
  prospects: { label: 'Weekly prospects', tone: 'soft' },
  all:       { label: 'All prospects',    tone: 'navy' },
  recap:     { label: 'Recap',            tone: 'pale', sub: 'Salvations, baptisms and new members' },
};
/* The decisions the Recap tile counts (computeGuestStats). */
const RECAP_TYPES = ['Salvation', 'Baptism', 'New Member'];

const COLUMNS = [
  { key: 'full_name', label: 'Name' },
  { key: 'type',      label: 'Type' },
  { key: 'phone',     label: 'Phone' },
  { key: 'email',     label: 'Email' },
  { key: 'first_visit', label: 'First visit' },
  { key: 'last_visit',  label: 'Last visit' },
  { key: 'status',    label: 'Status' },
];

/* "John + Jane, Smith. with son Tim (5)" → "JS". */
const initialsOf = full => {
  const { first, last } = parseGuestName(full);
  return ((first[0] || '') + (last[0] || first.split(/\s+/)[1]?.[0] || '')).toUpperCase() || '?';
};
const shortDate = d => {
  if (!d) return '—';
  const x = new Date(String(d).length === 10 ? `${d}T12:00:00` : d);
  const opts = { month: 'short', day: 'numeric' };
  if (x.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
  return x.toLocaleDateString('en-US', opts);
};

export default function GuestsPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const [guests, setGuests]   = useState([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab]         = useState(location.state?.prospect ? 'prospects' : 'guests'); // guests | prospects
  const [search, setSearch]   = useState(location.state?.q || '');
  /* Alphabetical to begin with. A prospect list is read to find a person, and
     most-recent-first means knowing when they visited before you can look them
     up. Any column header still re-sorts it. */
  const [sort, setSort]       = useState({ key: 'full_name', dir: 'asc' });
  const [selected, setSelected] = useState(new Set());

  const [picker, setPicker]   = useState(false);
  const [formType, setFormType] = useState(null);
  const [editGuest, setEditGuest] = useState(null);
  const [textOpen, setTextOpen] = useState(false);
  const [convoOpen, setConvoOpen] = useState(false);
  const [emailOpen, setEmailOpen] = useState(false);
  const [commentOpen, setCommentOpen] = useState(false);
  const [connectOpen, setConnectOpen] = useState(false);
  const [transfer, setTransfer] = useState(null);   // the guest being transferred to the directory
  const [weekView, setWeekView] = useState(null);   // null = this week, else a past week's start
  const [preview, setPreview] = useState(null);     // { html, filename, heading }
  const [exportPick, setExportPick] = useState(false);   // which export?
  const [building, setBuilding] = useState('');
  const [resetTick, setResetTick] = useState(0);    // bumps when 7:00 AM Sunday passes

  async function load() {
    setLoading(true);
    setGuests(await fetchGuests());
    setSelected(new Set());
    setLoading(false);
  }
  useEffect(() => { load(); }, []);

  // Roll the list over on its own the moment the Sunday 7:00 AM reset passes,
  // even if the page has been sitting open.
  useEffect(() => {
    const t = setTimeout(() => setResetTick(n => n + 1), msUntilNextReset() + 1000);
    return () => clearTimeout(t);
  }, [resetTick]);

  const deepLinked = useRef(false);
  useEffect(() => {
    if (deepLinked.current || !location.state?.add) return;
    setPicker(true);
    deepLinked.current = true;
  }, [location.state]);

  // Which guest week the list is showing — this week, or one picked from history.
  const activeWeek = useMemo(() => weekView || guestWeekStart(), [weekView, resetTick]);
  const stats = useMemo(() => computeGuestStats(guests, activeWeek), [guests, activeWeek]);
  const history = useMemo(() => listGuestWeeks(guests), [guests, resetTick]);
  const guestCount    = useMemo(() => guests.filter(g => !isProspect(g) && inGuestWeek(g, activeWeek)).length, [guests, activeWeek]);
  const prospectCount = useMemo(() => guests.filter(g => isProspect(g) && inGuestWeek(g, activeWeek)).length, [guests, activeWeek]);
  const allProspectCount = useMemo(() => guests.filter(isProspect).length, [guests]);
  const isProspectTab = tab === 'prospects' || tab === 'all';
  const counts = { guests: guestCount, prospects: prospectCount, all: allProspectCount, recap: stats.recap };

  const rows = useMemo(() => {
    /* Guests and Weekly Prospects are scoped to one guest week — that list
       resets Sunday 7:00 AM. All Prospects deliberately ignores the window:
       someone who first visited in June is still worth following up. */
    let list = tab === 'all'
      ? guests.filter(isProspect)
      : tab === 'recap'
      ? guests.filter(g => inGuestWeek(g, activeWeek) && RECAP_TYPES.includes(g.type))
      : guests.filter(g => inGuestWeek(g, activeWeek)
          && (tab === 'prospects' ? isProspect(g) : !isProspect(g)));
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter(g => [g.full_name, g.phone, g.email, g.type, g.status, g.assigned_name]
        .filter(Boolean).some(v => v.toLowerCase().includes(q)));
    }
    const { key, dir } = sort;
    /*
     * Compared as words, not as byte values. Plain < and > put every capitalised
     * name above every lower-case one, so PANSY LOUDERMILK landed in a block of
     * shouted names ahead of Patty King instead of beside her — and this list is
     * typed by different people, so the casing is never consistent.
     */
    list = [...list].sort((a, b) => {
      const av = String(a[key] ?? ''), bv = String(b[key] ?? '');
      const cmp = av.localeCompare(bv, undefined, { sensitivity: 'base', numeric: true });
      return dir === 'asc' ? cmp : -cmp;
    });
    return list;
  }, [guests, tab, search, sort, activeWeek]);

  function toggleSort(key) {
    setSort(s => s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' });
  }
  function toggleRow(id) {
    setSelected(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  }
  function toggleAll() {
    setSelected(s => s.size === rows.length ? new Set() : new Set(rows.map(r => r.id)));
  }
  async function bulkDelete() {
    if (!(await confirmDialog({ message: `Delete ${selected.size} ${selected.size === 1 ? 'entry' : 'entries'}?` }))) return;
    await deleteGuests([...selected]);
    load();
  }

  /*
   * Export shows exactly what the list shows: only the week being viewed.
   * It used to hand the whole `guests` array straight to the PDF, so every
   * previous week's guests printed too.
   */
  async function openPreview() {
    setExportPick(false);
    /* The prospect sheet is the care-list table, not the card layout — the two
       are printed side by side in a meeting and should match. */
    /* The prospect sheet prints whichever list is on screen. */
    if (isProspectTab) {
      setPreview(buildProspectsDoc(tab === 'all'
        ? guests.filter(isProspect)
        : guests.filter(g => isProspect(g) && inGuestWeek(g, activeWeek))));
      return;
    }
    const weekGuests = guests.filter(g => inGuestWeek(g, activeWeek));
    // Greeter comments live in their own table and share the same week window.
    const allComments = await fetchGreeterComments();
    const weekComments = allComments.filter(c => inGuestWeek(c, activeWeek));
    setPreview(buildGuestsDoc(weekGuests, 'guests', guestWeekLabel(activeWeek), weekComments));
  }

  /*
   * Meeting Flow — the three sheets a Sunday meeting runs on, as one document:
   * the week's recap, the prospect list, then the care list. The care sheet is
   * landscape and the other two are portrait, so they are stacked as separate
   * documents rather than forced into one page size.
   */
  async function openMeetingFlow() {
    setBuilding('flow');
    try {
      const weekGuests = guests.filter(g => inGuestWeek(g, activeWeek));
      const label = guestWeekLabel(activeWeek);
      const allComments = await fetchGreeterComments();
      const weekComments = allComments.filter(c => inGuestWeek(c, activeWeek));
      const careMembers = await fetchCareMembers();

      const recap     = buildGuestsDoc(weekGuests, 'guests', label, weekComments);
      const prospects = buildProspectsDoc(guests.filter(isProspect));
      const care      = buildCareDoc(careMembers);

      setExportPick(false);
      setPreview({
        heading: 'Meeting Flow',
        filename: 'meeting-flow',
        docs: [
          { title: 'Recap',     html: recap.html },
          { title: 'Prospects', html: prospects.html, landscape: true },
          { title: 'Cares',     html: care.html, landscape: true },
        ],
      });
    } catch (e) {
      alertDialog(`Could not build the meeting flow: ${e.message}`);
    } finally { setBuilding(''); }
  }

  /*
   * Move a guest onto the prospect list. `not_prospect` is cleared too — that
   * flag is what excludes someone from the prospect views, so leaving it set
   * would change their type but keep them out of the Prospects tab.
   */
  async function makeProspect(g) {
    const ok = await confirmDialog({
      title: 'Move to prospects',
      message: `Move ${g.full_name} to the prospect list? Nothing is deleted — they stay on this week's sheet, under Prospects.`,
      confirmLabel: 'Move to prospects',
    });
    if (!ok) return;
    const { error } = await saveGuest({ ...g, type: 'Prospect', not_prospect: false });
    if (error) return alertDialog(`Could not move ${g.full_name}: ${error.message}`);
    load();
  }

  async function removeGuest(g) {
    if (!(await confirmDialog({ message: `Delete ${g.full_name}?`, confirmLabel: 'Delete', danger: true }))) return;
    await deleteGuests([g.id]);
    load();
  }

  /* The entry stays on this list: its visits, notes and follow-up are still
     worked from here. It is linked to the directory now, and says so. */
  function onTransferred(res) {
    setTransfer(null);
    flashSaved(`In the directory as ${res.count === 1 ? `a ${res.type.toLowerCase()}` : `${res.type.toLowerCase()}s`}`);
    load();
  }

  function handleAction(key) {
    if (key === 'new') setPicker(true);
    else if (key === 'pdf') setExportPick(true);
    else if (key === 'text') setTextOpen(true);
    else if (key === 'convo') setConvoOpen(true);
    else if (key === 'email') setEmailOpen(true);
    else {
      const labels = { retainer: 'Digital Retainer' };
      alertDialog(`${labels[key] || 'This feature'} — coming soon.`);
    }
  }
  function handlePick(type) {
    setPicker(false);
    if (type === 'Comment') { setCommentOpen(true); return; }
    if (type === 'New Connection') { setConnectOpen(true); return; }
    setEditGuest(null); setFormType(type);
  }
  function openEdit(g) { setEditGuest(g); setFormType(g.type); }

  const showAddress = isProspectTab;
  const cols = COLUMNS.filter(c => !(c.key === 'first_visit' && showAddress));
  function pickList(key) { setTab(key); setSelected(new Set()); }

  return (
    <div className="gp-wrap">
      <TopNav onNewClick={() => setPicker(true)} />

      <main className="gp-scroll">
        <div className="gp-container">
          {/* ── Title, and finding someone ── */}
          <header className="gp-hero">
            <div className="gp-hero-l">
              <span className="gp-pill">Front Door</span>
              <h1 className="gp-title">Guest <em>List</em></h1>
            </div>
            <div className="gp-find">
              <div className="gp-search">
                <Icon d={P.search} size={18} className="gp-search-icon" />
                <input type="search" placeholder="Search by name, phone, or email" aria-label="Search the Guest List"
                  value={search} onChange={e => setSearch(e.target.value)} />
                {search && (
                  <button type="button" className="gp-search-clear" onClick={() => setSearch('')} aria-label="Clear search">
                    <Icon d={P.close} size={16} />
                  </button>
                )}
              </div>
              <div className="gp-find-row">
                <button type="button" className="gp-chip" onClick={() => handleAction('text')}>Start a text</button>
                <button type="button" className="gp-chip" onClick={() => handleAction('email')}>Send email</button>
                <button type="button" className="gp-chip" onClick={() => handleAction('convo')}>Conversations</button>
              </div>
            </div>
          </header>

          {/* ── New entry, and the four lists ── */}
          <div className="gp-tiles">
            <button type="button" className="gq gq-add" onClick={() => handleAction('new')}>
              <span className="gq-label">New entry</span>
              <span className="gq-add-foot">
                <span className="gq-plus" aria-hidden="true">+</span>
                <span className="gq-hint">A guest, a prospect, a decision</span>
              </span>
            </button>
            {Object.keys(LISTS).map(k => (
              <ListTile key={k} k={k} value={counts[k]} on={tab === k} onPick={() => pickList(k)} />
            ))}
          </div>

          {/* ── The people ── */}
          <section className="gp-results">
            <div className="gp-results-head">
              <h2 className="gp-results-title">{LISTS[tab].label}<span className="gp-count">{rows.length}</span></h2>
              <div className="gp-results-tools">
                {/* All prospects spans every week, so a week picker there would
                    promise filtering that does not apply. */}
                {tab !== 'all' && (
                  <div className="gp-select">
                    <select
                      value={weekView ? String(weekView.getTime()) : ''}
                      onChange={e => { setWeekView(e.target.value ? new Date(Number(e.target.value)) : null); setSelected(new Set()); }}
                      aria-label="Guest week"
                    >
                      <option value="">This week</option>
                      {history.map(w => (
                        <option key={w.start.getTime()} value={String(w.start.getTime())}>
                          {w.label} · {w.guests} guests, {w.prospects} prospects
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <button type="button" className="gp-chip sm" onClick={() => handleAction('pdf')}>Export</button>
                <button type="button" className="gp-chip sm ghost" onClick={() => handleAction('retainer')}>Digital retainer</button>
              </div>
            </div>

            {weekView && (
              <div className="gp-archive-note">
                <span>
                  Looking back at <strong>{guestWeekLabel(weekView)}</strong>. New entries always land in this week.
                </span>
                <button type="button" onClick={() => { setWeekView(null); setSelected(new Set()); }}>Back to this week</button>
              </div>
            )}

            <div className="gp-card">
              {loading ? (
                <div className="gp-state">Loading…</div>
              ) : rows.length === 0 ? (
                <div className="gp-state">
                  {search.trim()
                    ? <>Nobody here matches “{search.trim()}”.</>
                    : weekView
                    ? <>No {isProspectTab ? 'prospects' : tab === 'recap' ? 'decisions' : 'guests'} were recorded in {guestWeekLabel(weekView)}.</>
                    : tab === 'all'
                    ? <>No prospects yet. Move a guest to the prospect list from their row.</>
                    : tab === 'recap'
                    ? <>No salvations, baptisms or new members this week yet.</>
                    : <>No {isProspectTab ? 'prospects' : 'guests'} this week yet — the list cleared at 7:00 AM Sunday. Press <strong>New entry</strong> to add one.</>}
                </div>
              ) : (
                <div className="gp-table-scroll">
                  {/* Keyed by the list, so picking another tile deals the rows in again. */}
                  <table className="gp-table" key={tab}>
                    <thead>
                      <tr>
                        <th className="gp-check">
                          <input type="checkbox" checked={selected.size === rows.length && rows.length > 0} onChange={toggleAll}
                            aria-label="Select everyone" />
                        </th>
                        {cols.map(c => (
                          <th key={c.key} className={`gp-sortable gp-c-${c.key}`} onClick={() => toggleSort(c.key)}
                            aria-sort={sort.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                            {c.label}
                            {sort.key === c.key && <Icon d={sort.dir === 'asc' ? P.arrowUp : P.arrowDown} size={13} className="gp-sort-icon" />}
                          </th>
                        ))}
                        {showAddress && <th className="gp-c-address">Address</th>}
                        <th className="gp-c-menu" aria-label="Actions"></th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((g, i) => (
                        <tr key={g.id} className={selected.has(g.id) ? 'sel' : ''} style={{ '--d': `${Math.min(i, 14) * 30}ms` }}>
                          <td className="gp-check" onClick={e => e.stopPropagation()}>
                            <input type="checkbox" checked={selected.has(g.id)} onChange={() => toggleRow(g.id)}
                              aria-label={`Select ${g.full_name}`} />
                          </td>
                          <td className="gp-name gp-c-full_name" onClick={() => openEdit(g)}>
                            <span className="gp-who">
                              <span className="gp-av">{initialsOf(g.full_name)}</span>
                              <span className="gp-who-text">
                                <span className="gp-who-name">{g.full_name}</span>
                                {g.member_id && <span className="gp-indir">In directory</span>}
                              </span>
                            </span>
                          </td>
                          <td className="gp-c-type"><span className="gp-type" style={{ '--c': TYPE_COLORS[g.type] || '#6B7280' }}>{g.type}</span></td>
                          <td className="gp-muted gp-c-phone">{g.phone || '—'}</td>
                          <td className="gp-muted gp-c-email">{g.email || '—'}</td>
                          {!showAddress && <td className="gp-muted gp-c-first_visit">{shortDate(g.first_visit)}</td>}
                          <td className="gp-muted gp-c-last_visit">{shortDate(g.last_visit)}</td>
                          <td className="gp-c-status"><span className="gp-status" style={{ '--c': STATUS_COLORS[g.status] || '#6B7280' }}>{g.status}</span></td>
                          {showAddress && <td className="gp-muted gp-c-address">{g.address || '—'}</td>}
                          <td className="gp-row-menu gp-c-menu" onClick={e => e.stopPropagation()}>
                            <RowMenu label={`Actions for ${g.full_name}`} items={[
                              { key: 'edit', label: 'Edit', icon: P.edit, onSelect: () => openEdit(g) },
                              !isProspect(g) && { key: 'prospect', label: 'Move to prospects', icon: P.location, onSelect: () => makeProspect(g) },
                              { key: 'transfer', label: 'Transfer to directory', icon: P.personAdd, onSelect: () => setTransfer(g) },
                              g.member_id && {
                                key: 'view', label: 'View in directory', icon: P.person,
                                onSelect: () => navigate('/members', { state: { openMember: g.member_id } }),
                              },
                              { key: 'delete', label: 'Delete', icon: P.trash, danger: true, onSelect: () => removeGuest(g) },
                            ]} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>
        </div>
      </main>

      {/* Picking people brings up what can be done to them, over the page. */}
      {selected.size > 0 && (
        <div className="gp-bulk" role="region" aria-label="Selected entries">
          <span className="gp-bulk-count">{selected.size} selected</span>
          <button type="button" className="gp-bulk-clear" onClick={() => setSelected(new Set())}>Clear</button>
          <button type="button" className="gp-bulk-del" onClick={bulkDelete}><Icon d={P.trash} size={15} />Delete {selected.size}</button>
        </div>
      )}

      {picker && <GuestTypePicker onPick={handlePick} onClose={() => setPicker(false)} />}
      {formType && (
        <GuestForm type={formType} guest={editGuest}
          onClose={() => { setFormType(null); setEditGuest(null); }}
          onSaved={() => { setFormType(null); setEditGuest(null); load(); }} />
      )}
      {exportPick && (
        <div className="modal-overlay" onClick={() => setExportPick(false)}>
          <div className="modal sheet sf xp-pick" onClick={e => e.stopPropagation()} role="dialog" aria-label="Export">
            <div className="modal-grab" />
            <div className="modal-head">
              <h2>Export a <em>sheet</em></h2>
              <button className="modal-x" onClick={() => setExportPick(false)} aria-label="Close"><Icon d={P.close} size={20} /></button>
            </div>
            <div className="modal-body">
              <button className="xp-opt" onClick={openPreview} disabled={!!building}>
                <span className="xp-opt-ic"><Icon d={P.pdf} size={20} /></span>
                {/* On a prospects tab this button exports the prospect sheet, so say so. */}
                <span className="xp-opt-text">
                  <span className="xp-opt-name">{isProspectTab ? 'Prospect List' : 'Recap PDF'}</span>
                  <span className="xp-opt-sub">{isProspectTab
                    ? `${tab === 'all' ? 'Every prospect' : "This week's prospects"}, one row each, on landscape pages.`
                    : "This week's guests, prospects and greeter comments."}</span>
                </span>
              </button>
              <button className="xp-opt" onClick={openMeetingFlow} disabled={!!building}>
                <span className="xp-opt-ic"><Icon d={P.layers} size={20} /></span>
                <span className="xp-opt-text">
                  <span className="xp-opt-name">{building === 'flow' ? 'Building…' : 'Meeting Flow'}</span>
                  <span className="xp-opt-sub">Recap, the full prospect list, and the care list — one document.</span>
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
      {preview && (
        <DocPreviewModal
          html={preview.html}
          docs={preview.docs}
          filename={preview.filename}
          landscape={preview.landscape}
          title={`${preview.heading} — ${guestWeekLabel(activeWeek)}`}
          onClose={() => setPreview(null)}
        />
      )}
      {textOpen && <TextProspectsModal guests={guests} onClose={() => setTextOpen(false)} />}
      {convoOpen && <ConversationsModal guests={guests} onClose={() => setConvoOpen(false)} />}
      {emailOpen && <EmailTemplatePicker guests={guests} onClose={() => setEmailOpen(false)} />}
      {commentOpen && <CommentModal onClose={() => setCommentOpen(false)} onSaved={() => setCommentOpen(false)} />}
      {connectOpen && <NewConnectionModal onClose={() => setConnectOpen(false)} onSaved={() => setConnectOpen(false)} />}
      {transfer && <TransferToDirectory guest={transfer} onClose={() => setTransfer(null)} onDone={onTransferred} />}
    </div>
  );
}

/* A list's tile: its own colour always; the one showing has a tick and a ring. */
function ListTile({ k, value, on, onPick }) {
  const l = LISTS[k];
  const shown = useCountUp(value);
  return (
    <button type="button" className={`gq gq-${l.tone}${on ? ' on' : ''}`} aria-pressed={on} onClick={onPick}>
      <span className="gq-label">{l.label}{on && <Icon d={P.check} size={18} />}</span>
      <span className="gq-foot">
        <span className="gq-value">{shown}</span>
        {l.sub && <span className="gq-sub">{l.sub}</span>}
      </span>
    </button>
  );
}
