import { confirmDialog, alertDialog } from "../../lib/dialog";
import { flashSaved } from '../../lib/flash';
import { useState, useEffect, useMemo, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { useIsMobile } from '../../lib/useIsMobile';
import MembersMobile from './MembersMobile';
import TopNav from '../../components/TopNav';
import { P, Icon } from '../../lib/icons';
import { useAuth } from '../../context/AuthContext';
import { normalizeRole } from '../../lib/admin';
import { printHtml } from '../../lib/printDoc';
import { copyText } from '../../lib/clipboard';
import {
  fetchChurchMembers, saveChurchMember, deleteChurchMember, initials, fileToAvatarDataUrl,
  readClipboardImage, removeWhiteBackground,
  FAMILY_POSITIONS, GENDERS, MARITAL_STATUSES, JOINED_HOW_OPTIONS, PROSPECT_RECORD, INACTIVE,
  fmtMDY, ageFromBirthday, familyMembers,
  parseCsv, mapIndividualList, importMembers,
  allGroups, inGroup, assignedToDeacon, deaconOf, DEACON_GROUP, groupByFamily, partnersOf,
  isHiddenProspect, isInactive,
  createNewHousehold, newHouseholdPatch,
} from '../../lib/members';
import ManageGroupsModal from './ManageGroupsModal';
import GroupsSheet from './GroupsSheet';
import DateField from '../../components/DateField';
import Segmented from '../../components/Segmented';
import MemberFinancial from './MemberFinancial';
import { useCountUp } from '../../lib/useCountUp';
import AddFamilyModal from './AddFamilyModal';
import DivorceSheet from './DivorceSheet';
import FamilyPositionsSheet from './FamilyPositionsSheet';
import '../care/Modal.css';
import '../../styles/sheetForm.css';
import './Members.css';

/*
 * The Directory (user, 2026-10-21: "Redesign directory page to our new
 * design"), drawn like the Care List: a large title with the search beside it,
 * tall tiles with big counts — Add member, then Everyone, Prospects and
 * Inactive, which are the lists — and the people as white cards.
 */
const LISTS = {
  all:       { label: 'Everyone',  tone: 'blue' },
  prospects: { label: 'Prospects', tone: 'soft' },
  inactive:  { label: 'Inactive',  tone: 'navy' },
};

/*
 * Where someone stands, in two switches (user, 2026-10-21: "Either someone is an
 * active member or prospect, or inactive member or prospect"). They write the
 * same two fields Mark as prospect and Mark as inactive always did —
 * record_type and status — so the member app reads them exactly as before.
 * The import's other status fields (Member Status, Record Type's other values,
 * Status Code, Active) are no longer shown; their data is left as it is.
 */
const KINDS = [{ key: 'Member', label: 'Member' }, { key: PROSPECT_RECORD, label: 'Prospect' }];
const STANDINGS = [{ key: 'Active', label: 'Active' }, { key: INACTIVE, label: 'Inactive' }];
const kindOf = m => (isHiddenProspect(m) ? PROSPECT_RECORD : 'Member');
const standingOf = m => (isInactive(m) ? INACTIVE : 'Active');

/* "Jane Doe" → "Jane" and "Doe": the surname takes the titles' serif italic. */
function splitName(name = '') {
  const t = String(name).trim();
  const i = t.lastIndexOf(' ');
  return i === -1 ? ['', t] : [t.slice(0, i), t.slice(i + 1)];
}

export default function MembersPage() {
  const location = useLocation();
  const isMobile = useIsMobile();
  const { profile } = useAuth();
  const isAdmin = normalizeRole(profile?.role) === 'Admin';
  const [data, setData]   = useState({ rows: [], missing: false });
  const [search, setSearch] = useState('');
  const [edit, setEdit]   = useState(location.state?.add ? {} : null);
  const [viewing, setViewing] = useState(null);
  const [importing, setImporting] = useState(false);
  const [page, setPage] = useState(0);
  const [list, setList] = useState('all');           // all | prospects | inactive
  const [groupFilter, setGroupFilter] = useState('');
  /* Groups, in one place (GroupsSheet), for all staff; another page's "Manage groups" opens it here.
     A group's Directory members open in the Directory's editor (admins), and come back to Groups. */
  const [groupsOpen, setGroupsOpen] = useState(!!location.state?.groups);
  const [directoryGroup, setDirectoryGroup] = useState(null);   // the group open in the Directory's editor
  /* Asked for again while already here (Settings opens over the Directory): open it then too. */
  const [askedKey, setAskedKey] = useState(location.key);
  if (location.state?.groups && askedKey !== location.key) {
    setAskedKey(location.key);
    setGroupsOpen(true);
  }
  const importRef = useRef(null);
  const openedRef = useRef(false);
  const PAGE_SIZE = 12;

  async function load() {
    const d = await fetchChurchMembers();
    setData(d);
    // keep an open profile in sync after edits/deletes
    setViewing(v => v ? (d.rows.find(x => x.id === v.id) || null) : v);
  }
  useEffect(() => { load(); }, []);

  // Open a specific member when arriving from Reports (?state.openMember), once.
  useEffect(() => {
    if (openedRef.current) return;
    const id = location.state?.openMember;
    if (id && data.rows.length) {
      const m = data.rows.find(x => x.id === id);
      if (m) { setViewing(m); openedRef.current = true; }
    }
  }, [data.rows, location.state]);

  async function onImportFile(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImporting(true);
    try {
      const text = await file.text();
      const mapped = mapIndividualList(parseCsv(text));
      if (!mapped.length) { setImporting(false); return alertDialog('No members found in that file.'); }
      if (!(await confirmDialog({ title: 'Import members', message: `Import ${mapped.length} members from "${file.name}"? People already imported (same source id) will be updated, not duplicated.`, confirmLabel: 'Import' }))) {
        setImporting(false); return;
      }
      const { data: res, error } = await importMembers(mapped);
      setImporting(false);
      if (error) return alertDialog(`Import failed: ${error.message}`);
      await load();
      alertDialog(`Import complete.\n\n${res.inserted} added · ${res.updated} updated\nDirectory now has ${res.total} members.`);
    } catch (err) {
      setImporting(false);
      alertDialog(`Could not read that file: ${err.message}`);
    }
  }

  /*
   * Out of their parents' household and into their own — the eighteenth
   * birthday case. Nothing is deleted; they keep the record, the roll and the
   * groups, and simply stop being filed under someone else's family.
   */
  async function newHousehold(m) {
    const others = familyMembers(data.rows, m);
    const ok = await confirmDialog({
      title: 'Create new household',
      message: others.length
        ? `Move ${m.name} into their own household, separate from ${others.map(o => o.name).join(', ')}? `
          + `${m.name} becomes the head of it. Nothing is deleted, and the rest of the household is unchanged.`
        : `${m.name} is not in a household with anyone else. Create one for them anyway?`,
      confirmLabel: 'Create household',
    });
    if (!ok) return;
    const { error } = await createNewHousehold(m);
    if (error) return alertDialog(`Could not update ${m.name}: ${error.message}`);
    flashSaved();
    await load();
    /* Kept open, showing the new household — the person doing this usually
       wants to see it took. */
    setViewing(v => (v && v.id === m.id ? { ...v, ...newHouseholdPatch(v) } : v));
  }

  /* Member or prospect, active or inactive: shown at once, saved behind it,
     put back if the save is refused. */
  async function setStanding(m, patch) {
    setViewing(v => (v && v.id === m.id ? { ...v, ...patch } : v));
    const { error } = await saveChurchMember({ ...patch, id: m.id });
    if (error) {
      setViewing(v => (v && v.id === m.id ? { ...v, record_type: m.record_type, status: m.status } : v));
      return alertDialog(`Could not update ${m.name}: ${error.message}`);
    }
    flashSaved();
    load();
  }

  /*
   * Prospect and Inactive records are deliberately kept out of the directory.
   * Saving one made it vanish with no explanation, which reads as "it didn't
   * save" — say where it went and switch the filter to show it.
   */
  async function onMemberSaved(saved) {
    setEdit(null);
    await load();
    // Prospects stay visible, so only an Inactive save needs explaining.
    if (!saved || !isInactive(saved) || list === 'inactive') return;
    setList('inactive');
    alertDialog(`${saved.name} is saved as inactive, so they are kept out of the main member list. Showing the Inactive list now.`);
  }

  async function removeMember(m) {
    if (!(await confirmDialog({ message: `Remove ${m.name}? This cannot be undone.` }))) return;
    /* Refused while they still have prepaid dinner money (supabase/dinner-checkin.sql) — say why. */
    const { error } = await deleteChurchMember(m.id);
    if (error) return alertDialog({ title: `${m.name} wasn’t removed`, message: error.message });
    setViewing(null);
    load();
  }

  const groups = useMemo(() => allGroups(data.rows.filter(m => !isInactive(m))), [data.rows]);
  const counts = useMemo(() => ({
    all: data.rows.filter(m => !isInactive(m)).length,
    prospects: data.rows.filter(isHiddenProspect).length,
    inactive: data.rows.filter(isInactive).length,
  }), [data.rows]);
  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    /* Prospects sit in the directory with everyone else, a Prospect pill on
       their picture — hiding them meant 119 imported people were invisible
       with no hint why. Inactive still steps out of the way, and each still
       has its own tile. */
    let out = list === 'prospects' ? data.rows.filter(isHiddenProspect)
      : list === 'inactive' ? data.rows.filter(isInactive)
      : data.rows.filter(m => !isInactive(m));
    if (groupFilter) out = out.filter(m => inGroup(m, groupFilter));
    if (q) out = out.filter(m => [m.name, m.phone, m.email, m.tags, m.family, m.family_name]
      .filter(Boolean).some(v => v.toLowerCase().includes(q)));
    return out;
  }, [data.rows, search, list, groupFilter]);

  useEffect(() => { setPage(0); }, [search, list, groupFilter]);
  /* Opening someone, or moving from one person to the next, starts at the top. */
  const scrollRef = useRef(null);
  useEffect(() => { if (scrollRef.current) scrollRef.current.scrollTop = 0; }, [viewing?.id]);
  const shownCount = useCountUp(rows.length);
  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const pageRows = rows.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE);

  /* The phone gets its own directory — a grid of people rather than a table
     with a pager, which is unusable at this width. It loads its own rows, so
     none of the desktop state above applies to it. */
  if (isMobile) return <MembersMobile />;

  return (
    <div className="mbr-wrap">
      <TopNav />
      <main className="mbr-scroll" ref={scrollRef}>
        <div className="mbr-container">
          {viewing ? (
            <MemberProfile
              key={viewing.id}
              member={viewing}
              allRows={data.rows}
              onOpenMember={m => setViewing(m)}
              onChanged={load}
              onBack={() => setViewing(null)}
              onEdit={() => setEdit(viewing)}
              onNewHousehold={familyMembers(data.rows, viewing).length ? () => newHousehold(viewing) : null}
              onStanding={patch => setStanding(viewing, patch)}
              onDelete={() => removeMember(viewing)}
              isAdmin={isAdmin}
            />
          ) : (<>
            {/* ── Title, and finding someone ── */}
            <header className="mbr-hero">
              <div className="mbr-hero-l">
                <span className="mbr-pill">My Church</span>
                <h1 className="mbr-title">Church <em>Directory</em></h1>
              </div>
              <div className="mbr-find">
                <div className="mbr-search">
                  <Icon d={P.search} size={18} className="mbr-search-icon" />
                  <input type="search" placeholder="Search by name, phone, or email" aria-label="Search the directory"
                    value={search} onChange={e => setSearch(e.target.value)} />
                  {search && (
                    <button type="button" className="mbr-search-clear" onClick={() => setSearch('')} aria-label="Clear search">
                      <Icon d={P.close} size={16} />
                    </button>
                  )}
                </div>
                <div className="mbr-find-row">
                  <div className="mbr-select">
                    <select value={groupFilter} onChange={e => setGroupFilter(e.target.value)} aria-label="Filter by group">
                      <option value="">All groups</option>
                      {groups.map(g => <option key={g} value={g}>{g}</option>)}
                    </select>
                  </div>
                  {isAdmin && <input ref={importRef} type="file" accept=".csv,text/csv" hidden onChange={onImportFile} />}
                  <button type="button" className="mbr-chip" onClick={() => setGroupsOpen(true)} disabled={importing}>
                    {importing ? 'Importing…' : 'Groups'}
                  </button>
                </div>
              </div>
            </header>

            {/* ── Add, and the three lists ── */}
            <div className="mbr-tiles">
              <button type="button" className="dq dq-add" onClick={() => setEdit({})}>
                <span className="dq-label">Add member</span>
                <span className="dq-add-foot">
                  <span className="dq-plus" aria-hidden="true">+</span>
                  <span className="dq-hint">A member, a family, a prospect</span>
                </span>
              </button>
              {Object.keys(LISTS).map(k => (
                <ListTile key={k} k={k} value={counts[k]} on={list === k} onPick={() => setList(k)} />
              ))}
            </div>

            {/* A half-loaded directory is what made added members "disappear" —
                never let it look complete again. */}
            {data.partial && (
              <div className="mbr-partial">
                <span>Only part of the directory loaded, so some members are missing from this list.</span>
                <button type="button" onClick={load}>Try again</button>
              </div>
            )}

            {/* ── The people ── */}
            <section className="mbr-results">
              <div className="mbr-results-head">
                <h2 className="mbr-results-title">
                  {LISTS[list].label}{groupFilter && <span className="mbr-results-group">in {groupFilter}</span>}
                  <span className="mbr-count">{shownCount}</span>
                </h2>
                {rows.length > PAGE_SIZE && (
                  <div className="mbr-pager">
                    <button type="button" className="mbr-pager-btn" onClick={() => setPage(p => Math.max(0, p - 1))} disabled={safePage === 0} aria-label="Previous page">
                      <Icon d={P.chevL} size={18} />
                    </button>
                    <span className="mbr-pager-info">
                      {safePage * PAGE_SIZE + 1}–{Math.min(rows.length, safePage * PAGE_SIZE + PAGE_SIZE)} of {rows.length}
                    </span>
                    <button type="button" className="mbr-pager-btn" onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))} disabled={safePage >= totalPages - 1} aria-label="Next page">
                      <Icon d={P.chevR} size={18} />
                    </button>
                  </div>
                )}
              </div>

              {data.missing ? (
                <div className="mbr-state">
                  <p className="mbr-state-title">Set up the directory</p>
                  <p>Run supabase/members-schema.sql to turn on the church directory.</p>
                </div>
              ) : rows.length === 0 ? (
                <div className="mbr-state">
                  <p className="mbr-state-title">{search ? 'Nobody matches your search' : list === 'all' && !groupFilter ? 'Nobody in the directory yet' : 'Nobody here'}</p>
                  <p>{search ? 'Try a different name or number.' : list === 'all' && !groupFilter ? 'Add your first member to get started.' : 'Pick another tile or group to see more people.'}</p>
                </div>
              ) : (
                /* Keyed by the page and list, so turning a page deals the cards in again. */
                <div className="mbr-grid" key={`${list}-${groupFilter}-${safePage}`}>
                  {pageRows.map((m, i) => <MemberCard key={m.id} member={m} delay={i * 35} onOpen={() => setViewing(m)} />)}
                </div>
              )}
            </section>
          </>)}
        </div>
      </main>

      {edit && <MemberModal member={edit} onClose={() => setEdit(null)} onSaved={onMemberSaved} onDeleted={() => { setEdit(null); load(); }} />}
      {groupsOpen && !directoryGroup && (
        <GroupsSheet
          rows={data.rows}
          isAdmin={isAdmin}
          onClose={() => setGroupsOpen(false)}
          onOpenDirectory={name => setDirectoryGroup(name)}
        />
      )}
      {directoryGroup && isAdmin && (
        <ManageGroupsModal
          rows={data.rows}
          initial={directoryGroup}
          onClose={() => setDirectoryGroup(null)}
          onChanged={load}
          onImport={() => importRef.current?.click()}
        />
      )}
    </div>
  );
}

/* A list's tile: its own colour always; the one showing has a tick and a ring. */
function ListTile({ k, value, on, onPick }) {
  const l = LISTS[k];
  const shown = useCountUp(value);
  return (
    <button type="button" className={`dq dq-${l.tone}${on ? ' on' : ''}`} aria-pressed={on} onClick={onPick}>
      <span className="dq-label">{l.label}{on && <Icon d={P.check} size={18} />}</span>
      <span className="dq-value">{shown}</span>
    </button>
  );
}

/* ── A person: the name large, their picture, how to reach them, their groups. ── */
function MemberCard({ member, delay = 0, onOpen }) {
  const meta = [member.phone, member.email].filter(Boolean).join(' · ');
  const tags = (member.tags || '').split(',').map(t => t.trim()).filter(Boolean);
  return (
    <button type="button" className="mbr-card" onClick={onOpen} style={{ '--d': `${delay}ms` }}>
      <div className="mbr-card-top">
        <div className="mbr-card-headtext">
          <h3 className="mbr-card-name">{member.name}</h3>
          {member.family && <p className="mbr-card-family">{member.family}</p>}
        </div>
        <div className="mbr-avwrap">
          <div className="mbr-avatar">
            {member.photo_url
              ? <img src={member.photo_url} alt="" />
              : <span>{initials(member.name)}</span>}
          </div>
          {isHiddenProspect(member) && <span className="mbr-ppill">Prospect</span>}
        </div>
      </div>
      <p className={`mbr-card-meta${meta ? '' : ' none'}`}>{meta || 'No phone or email'}</p>
      <div className="mbr-card-foot">
        <div className="mbr-card-tags">
          {isInactive(member) && <span className="mbr-tag off">Inactive</span>}
          {tags.slice(0, 3).map(t => <span key={t} className="mbr-tag">{t}</span>)}
          {tags.length > 3 && <span className="mbr-tag more">+{tags.length - 3}</span>}
        </div>
        <span className="mbr-card-go" aria-hidden="true"><Icon d={P.arrowRight} size={18} /></span>
      </div>
    </button>
  );
}

/* Two choices in the ⋯ menu under a small heading; the one that holds is ticked. */
function MenuChoices({ label, options, value, onPick }) {
  return (
    <div role="group" aria-label={label}>
      <div className="mp2-menu-sep" role="separator" />
      <p className="mp2-menu-label">{label}</p>
      {options.map(o => {
        const on = o.key === value;
        return (
          <button key={o.key} role="menuitemradio" aria-checked={on} className={on ? 'on' : ''}
            onClick={() => onPick(o.key)}>
            <span className="mp2-menu-tick" aria-hidden="true">{on && <Icon d={P.check} size={15} />}</span>
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/* ── Full member profile ── */
const PROFILE_TABS = ['Info', 'Notes', 'Groups', 'Attachments'];
/* Financial — prepaid dinner money and their dinners — is for admins (user, 2026-10-22). */
const ADMIN_TABS = [...PROFILE_TABS, 'Financial'];

function MemberProfile({ member, onNewHousehold, allRows = [], onOpenMember, onChanged, onBack, onEdit, onStanding, onDelete, isAdmin = false }) {
  const [tab, setTab] = useState('Info');
  const [menu, setMenu] = useState(false);
  const [addFam, setAddFam] = useState(false);
  const [divorcing, setDivorcing] = useState(false);
  const [positioning, setPositioning] = useState(false);
  const tags = (member.tags || '').split(',').map(t => t.trim()).filter(Boolean);
  /* A bare date ("1984-01-14") is read as that day here, not as midnight UTC —
     which in the Americas is the evening before, and put birthdays a day early. */
  const fmt = d => {
    if (!d) return null;
    const x = /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(`${d}T12:00:00`) : new Date(d);
    return x.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  };
  const mapUrl = member.address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(member.address)}` : null;
  const age = ageFromBirthday(member.birthday);
  const family = familyMembers(allRows, member);
  const partners = partnersOf(allRows, member);
  const myDeacon = deaconOf(allRows, member);
  const iShepherd = inGroup(member, DEACON_GROUP) ? assignedToDeacon(allRows, member.id) : [];
  const yesNo = v => (v === true ? 'Yes' : v === false ? 'No' : null);

  return (
    <div className="mp2">
      <button type="button" className="mp2-back" onClick={onBack}><Icon d={P.chevL} size={18} />Directory</button>

      {/* The picture, the name, where they stand, the dates — and Print and ⋯ at
          the right. Where they stand is changed from the ⋯ menu (user,
          2026-10-21: "put member/prospect active/inactive options in the three dots"). */}
      <div className="mp2-header">
        <div className="mp2-photo">
          {member.photo_url ? <img src={member.photo_url} alt={member.name} /> : <span>{initials(member.name)}</span>}
        </div>
        <div className="mp2-headinfo">
          <h1 className="mp2-name">{splitName(member.name)[0]} <em>{splitName(member.name)[1]}</em></h1>
          {/* Keyed by where they stand, so a change from the menu shows itself. */}
          <div className="mp2-pills" key={`${kindOf(member)}-${standingOf(member)}`}>
            <span className={`mp2-pill ${isHiddenProspect(member) ? 'prospect' : 'member'}`}>{isHiddenProspect(member) ? 'Prospect' : 'Member'}</span>
            <span className={`mp2-pill ${isInactive(member) ? 'inactive' : 'active'}`}>{isInactive(member) ? 'Inactive' : 'Active'}</span>
          </div>
          <p className="mp2-meta">
            {member.birthday && <>Birthday <strong>{fmt(member.birthday)}</strong> · </>}
            {member.updated_at && <>Updated <strong>{fmt(member.updated_at)}</strong> · </>}
            Added on <strong>{fmt(member.created_at) || '—'}</strong>
          </p>
        </div>
        <div className="mp2-head-actions">
          <button type="button" className="mp2-chip" onClick={() => printMember(member)}><Icon d={P.print} size={16} />Print</button>
          <div className="mp2-menuWrap">
            <button type="button" className="mp2-menu-btn" onClick={() => setMenu(m => !m)} aria-label="More for this member"
              aria-haspopup="menu" aria-expanded={menu}>
              <Icon d={P.more} size={20} />
            </button>
            {menu && (<>
              <div className="mp2-menu-backdrop" onClick={() => setMenu(false)} />
              <div className="mp2-menu" role="menu">
                {/* The full form stays here, since the photo lives only there;
                    each card on the page carries its own pencil. */}
                <button role="menuitem" onClick={() => { setMenu(false); onEdit(); }}><Icon d={P.edit} size={14} />Edit member</button>
                <MenuChoices label="Member or prospect" options={KINDS} value={kindOf(member)}
                  onPick={k => { setMenu(false); if (k !== kindOf(member)) onStanding({ record_type: k }); }} />
                <MenuChoices label="Active or inactive" options={STANDINGS} value={standingOf(member)}
                  onPick={k => { setMenu(false); if (k !== standingOf(member)) onStanding({ status: k }); }} />
                <div className="mp2-menu-sep" role="separator" />
                {/* Only where there is a household to leave — offering it to
                    someone already on their own says nothing. */}
                {onNewHousehold && (
                  <button role="menuitem" onClick={() => { setMenu(false); onNewHousehold(); }}>
                    <Icon d={P.users} size={14} />Create new household
                  </button>
                )}
                {/* For a grown-up who shares a household with another grown-up. */}
                {partners.length > 0 && (
                  <button role="menuitem" onClick={() => { setMenu(false); setDivorcing(true); }}>
                    <Icon d={P.forward} size={14} />Divorce
                  </button>
                )}
                <button role="menuitem" className="danger" onClick={() => { setMenu(false); onDelete(); }}><Icon d={P.trash} size={14} />Remove member</button>
              </div>
            </>)}
          </div>
        </div>
      </div>

      {/* Tabs */}
      <Segmented role="tablist" label="Member" className="mp2-tabs"
        options={(isAdmin ? ADMIN_TABS : PROFILE_TABS).map(t => ({ key: t, label: t }))} value={tab} onChange={setTab} />

      {/* Keyed by the tab, so each one rises in as it is picked. */}
      <div className="mp2-pane" key={tab}>

      {/* Body */}
      {tab === 'Financial' && isAdmin && <MemberFinancial member={member} onChanged={onChanged} />}

      {tab === 'Info' && (
        <div className="mp2-grid">
          <div className="mp2-col">
            <EditableCard title="Contact information" member={member} onSaved={onChanged}
              fields={[
                { key: 'name',    label: 'Name' },
                { key: 'address', label: 'Home address' },
                { key: 'phone',   label: 'Phone', placeholder: '(555) 123-4567' },
                { key: 'email',   label: 'Email', placeholder: 'jane@email.com' },
              ]}>
              <Row label="Name" value={member.name} />
              <Row label="Home address" value={member.address}
                extra={mapUrl && <a href={mapUrl} target="_blank" rel="noreferrer" className="mp2-link">View Map</a>} />
              <Row label="Phone" value={member.phone && <a href={`tel:${member.phone}`} className="mp2-link">{member.phone}</a>} copy={member.phone} />
              <Row label="Email" value={member.email && <a href={`mailto:${member.email}`} className="mp2-link">{member.email}</a>} copy={member.email} last />
            </EditableCard>

            <EditableCard title="Personal information" member={member} onSaved={onChanged}
              fields={[
                { key: 'family_position', label: 'Family position', type: 'select', options: FAMILY_POSITIONS },
                { key: 'birthday',        label: 'Birthday', type: 'date' },
                { key: 'gender',          label: 'Gender', type: 'select', options: GENDERS },
                { key: 'marital_status',  label: 'Marital status', type: 'select', options: MARITAL_STATUSES },
                { key: 'joined_how',      label: 'Joined how', type: 'select', options: JOINED_HOW_OPTIONS },
                { key: 'date_joined',     label: 'Date joined', type: 'date' },
                { key: 'include_directory', label: 'In the app’s directory', type: 'bool' },
              ]}>
              <Row label="Family position" value={member.family_position} />
              <Row label="Birthday" value={member.birthday && <>{fmtMDY(member.birthday)}{age != null && <span className="mp2-muted"> · {age} years old</span>}</>} />
              <Row label="Gender" value={member.gender} />
              <Row label="Marital status" value={member.marital_status} />
              <Row label="Joined how" value={member.joined_how} />
              <Row label="Date joined" value={fmtMDY(member.date_joined)} />
              <Row label="In the app’s directory" value={yesNo(member.include_directory)} last />
            </EditableCard>

            {/* Church staff (2026-09-21): a position here puts a "Church Staff" banner with that title on
                their profile in the member app. The card is always here, so it can be found: until
                member-directory-open.sql has added the column it says so instead of offering an edit. */}
            {'staff_title' in member ? (
              <EditableCard title="Church staff" member={member} onSaved={onChanged}
                fields={[{ key: 'staff_title', label: 'Position', placeholder: 'e.g. Communications Director', maxLength: 80 }]}>
                <Row label="Position" value={member.staff_title} last
                  extra={member.staff_title
                    ? 'The app shows a Church Staff banner with this title on their profile.'
                    : 'Add their position if they are on staff. The app then shows a Church Staff banner on their profile.'} />
              </EditableCard>
            ) : (
              <div className="mp2-card">
                <div className="mp2-card-head"><h2 className="mp2-card-title">Church staff</h2></div>
                <Row label="Position" value={null} last
                  extra="Staff positions turn on once member-directory-open.sql has been run in Supabase (SQL Editor)." />
              </div>
            )}
          </div>

          <aside className="mp2-side">
            <div className="mp2-sidecard">
              <div className="mp2-side-head">
                <p className="mp2-side-title">Family</p>
                {/* Everyone's position in the household, set in one go. */}
                {family.length > 0 && (
                  <button type="button" className="mp2-card-edit" onClick={() => setPositioning(true)}
                    title="Edit family positions" aria-label="Edit family positions">
                    <Icon d={P.edit} size={15} />
                  </button>
                )}
              </div>
              {family.length ? (
                <div className="mp2-family">
                  {family.map(fm => (
                    <button key={fm.id} type="button" className="mp2-family-item" onClick={() => onOpenMember?.(fm)}>
                      <span className="mp2-family-avatar">
                        {fm.photo_url ? <img src={fm.photo_url} alt={fm.name} /> : <span>{initials(fm.name)}</span>}
                      </span>
                      <span className="mp2-family-text">
                        <span className="mp2-family-name">{fm.name}</span>
                        {fm.family_position && <span className="mp2-family-role">{fm.family_position}</span>}
                      </span>
                      <Icon d={P.chevR} size={16} className="mp2-family-caret" />
                    </button>
                  ))}
                </div>
              ) : member.family ? (
                <p className="mp2-side-text">{member.family}</p>
              ) : (
                <p className="mp2-side-empty">No family recorded.</p>
              )}
              <button className="mp2-addfam" onClick={() => setAddFam(true)}>
                <Icon d={P.plus} size={14} />Add spouse or child
              </button>
            </div>
            <div className="mp2-sidecard">
              <p className="mp2-side-title">Groups</p>
              {tags.length ? <div className="mbr-card-tags">{tags.map(t => <span key={t} className="mbr-tag">{t}</span>)}</div>
                : <p className="mp2-side-empty">No groups assigned.</p>}
            </div>

            {(iShepherd.length > 0 || myDeacon) && (
              <div className="mp2-sidecard">
                <p className="mp2-side-title">{iShepherd.length > 0 ? 'Shepherding' : 'Your Deacon'}</p>
                {iShepherd.length > 0 ? (
                  <div className="mp2-family">
                    {groupByFamily(iShepherd).map(g => (
                      <button key={g.key} type="button" className="mp2-family-item" onClick={() => onOpenMember?.(g.head)}>
                        <span className="mp2-family-avatar">{g.head.photo_url ? <img src={g.head.photo_url} alt={g.label} /> : <span>{initials(g.label)}</span>}</span>
                        <span className="mp2-family-text">
                          <span className="mp2-family-name">{g.label}</span>
                          {g.members.length > 1 && <span className="mp2-family-role">{g.members.length} in household</span>}
                        </span>
                        <Icon d={P.chevR} size={16} className="mp2-family-caret" />
                      </button>
                    ))}
                  </div>
                ) : (
                  <button type="button" className="mp2-family-item" onClick={() => onOpenMember?.(myDeacon)}>
                    <span className="mp2-family-avatar">{myDeacon.photo_url ? <img src={myDeacon.photo_url} alt={myDeacon.name} /> : <span>{initials(myDeacon.name)}</span>}</span>
                    <span className="mp2-family-text"><span className="mp2-family-name">{myDeacon.name}</span><span className="mp2-family-role">Deacon</span></span>
                    <Icon d={P.chevR} size={16} className="mp2-family-caret" />
                  </button>
                )}
              </div>
            )}
          </aside>
        </div>
      )}

      {tab === 'Notes' && (
        <EditableCard title="Notes" member={member} onSaved={onChanged}
          fields={[{ key: 'notes', label: 'Notes', type: 'textarea', placeholder: 'Anything worth remembering…' }]}>
          {member.notes ? <p className="mp2-notes">{member.notes}</p> : <p className="mp2-side-empty">No notes yet.</p>}
        </EditableCard>
      )}
      {tab === 'Groups' && (
        <EditableCard title="Groups" member={member} onSaved={onChanged}
          fields={[{ key: 'tags', label: 'Groups / Tags', placeholder: 'e.g. Choir, Small Group A' }]}>
          {tags.length ? <div className="mbr-card-tags">{tags.map(t => <span key={t} className="mbr-tag">{t}</span>)}</div>
            : <p className="mp2-side-empty">This member isn't in any groups yet.</p>}
        </EditableCard>
      )}
      {tab === 'Attachments' && (
        <div className="mp2-card"><div className="mp2-card-head"><h2 className="mp2-card-title">Attachments</h2></div><p className="mp2-side-empty">No attachments — file uploads coming soon.</p></div>
      )}
      </div>

      {positioning && (
        <FamilyPositionsSheet member={member} family={family}
          onClose={() => setPositioning(false)}
          onDone={n => { setPositioning(false); flashSaved(n === 1 ? 'Position saved' : `${n} positions saved`); onChanged?.(); }} />
      )}
      {divorcing && partners.length > 0 && (
        <DivorceSheet member={member} partners={partners} rows={allRows}
          onClose={() => setDivorcing(false)}
          onDone={() => { setDivorcing(false); flashSaved('Separated into two households'); onChanged?.(); }} />
      )}
      {addFam && (
        <AddFamilyModal
          current={member}
          rows={allRows}
          onClose={() => setAddFam(false)}
          onAdded={() => { setAddFam(false); onChanged?.(); }}
        />
      )}
    </div>
  );
}


/*
 * A profile card you can edit in place: pencil in the corner, the same rows
 * turn into inputs, Save writes only this card's fields. Editing one detail no
 * longer means opening the whole member form and hunting for it.
 *
 * `fields` describes what to show — the same list drives the read view and the
 * edit view, so the two cannot drift apart.
 */
function EditableCard({ title, member, fields, onSaved, children }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const initialRef = useRef({});

  function start() {
    // An unset yes/no (e.g. Active, Include on Directory) means yes, as in the database rules.
    const initial = Object.fromEntries(fields.map(f => [f.key, member[f.key] ?? (f.type === 'bool' ? true : '')]));
    initialRef.current = initial;
    setDraft(initial);
    setError(''); setEditing(true);
  }

  async function save() {
    // Send only what changed: rewriting untouched fields can sign a member out of the app.
    const changed = Object.fromEntries(Object.entries(draft).filter(([k, v]) => v !== initialRef.current[k]));
    if (!Object.keys(changed).length) { setEditing(false); return; }
    setSaving(true); setError('');
    const { error: err } = await saveChurchMember({ ...changed, id: member.id });
    setSaving(false);
    if (err) return setError(err.message);
    setEditing(false);
    onSaved?.();
  }

  const set = (k, v) => setDraft(d => ({ ...d, [k]: v }));

  return (
    <div className={`mp2-card ${editing ? 'editing' : ''}`}>
      <div className="mp2-card-head">
        <h2 className="mp2-card-title">{title}</h2>
        {!editing && (
          <button className="mp2-card-edit" onClick={start} title={`Edit ${title}`} aria-label={`Edit ${title}`}>
            <Icon d={P.edit} size={15} />
          </button>
        )}
      </div>

      {editing ? (<>
        {/* Same rows, same label column — only the value becomes a control, so
            the card does not visibly change shape when you start editing. */}
        {fields.map((f, i) => (
          <div key={f.key} className={`mp2-row ${i === fields.length - 1 ? 'last' : ''}`}>
            <span className="mp2-row-label">{f.label}</span>
            <span className="mp2-row-value">
              {f.type === 'select'
                ? <SelectWithValue value={draft[f.key]} onChange={v => set(f.key, v)} options={f.options} />
                : f.type === 'bool'
                ? <Segmented label={f.label} options={YES_NO} value={draft[f.key] ? 'yes' : 'no'} onChange={k => set(f.key, k === 'yes')} />
                : f.type === 'date'
                ? <DateField value={draft[f.key] || ''} onChange={v => set(f.key, v)} />
                : f.type === 'textarea'
                ? <textarea rows={4} value={draft[f.key] || ''} onChange={e => set(f.key, e.target.value)} placeholder={f.placeholder} />
                : <input type={f.type || 'text'} value={draft[f.key] || ''} maxLength={f.maxLength}
                    onChange={e => set(f.key, e.target.value)} placeholder={f.placeholder} />}
            </span>
          </div>
        ))}
        {error && <p className="modal-error">{error}</p>}
        <div className="mp2-edit-foot">
          <button className="btn-ghost sm" onClick={() => setEditing(false)} disabled={saving}>Cancel</button>
          <button className="btn-primary sm" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
        </div>
      </>) : children}
    </div>
  );
}

const YES_NO = [{ key: 'yes', label: 'Yes' }, { key: 'no', label: 'No' }];

/* A <select> that always includes the current value, even if it isn't one of
   the presets (CSV imports may bring values like "STATEMENT"). */
function SelectWithValue({ value, onChange, options, placeholder = 'Select…' }) {
  const opts = value && !options.includes(value) ? [value, ...options] : options;
  return (
    <select value={value || ''} onChange={e => onChange(e.target.value)}>
      <option value="">{placeholder}</option>
      {opts.map(o => <option key={o} value={o}>{o}</option>)}
    </select>
  );
}

function Row({ label, value, extra, last, copy }) {
  return (
    <div className={`mp2-row ${last ? 'last' : ''}`}>
      <span className="mp2-row-label">{label}</span>
      <span className="mp2-row-value">
        {value || <em className="mp2-row-empty">Not set</em>}
        {extra && <div className="mp2-row-extra">{extra}</div>}
      </span>
      {copy && <CopyButton text={copy} what={label.toLowerCase()} />}
    </div>
  );
}

/* A phone number or email, copied in one press (user, 2026-10-21: "next to
   phone number and email, on the right side, add a copy icon"). The icon turns
   to a green tick for a moment to say it worked. */
function CopyButton({ text, what }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const t = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(t);
  }, [copied]);
  async function copy() {
    if (await copyText(text)) setCopied(true);
    else alertDialog(`Couldn't copy the ${what}. Select it and copy it instead.`);
  }
  return (
    <button type="button" className={`mp2-copy${copied ? ' done' : ''}`} onClick={copy}
      aria-label={copied ? `${what} copied` : `Copy ${what}`} title={copied ? 'Copied' : `Copy ${what}`}>
      {/* Keyed, so the tick and the copy icon each pop in as they swap. */}
      <Icon key={copied ? 'done' : 'copy'} d={copied ? P.check : P.copy} size={16} />
    </button>
  );
}

function printMember(m) {
  const esc = s => String(s || '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(m.name)}</title>
    <style>body{font-family:Georgia,serif;margin:40px;color:#1a1a1a}h1{font-size:24px}.r{margin:8px 0}.l{color:#666;display:inline-block;width:130px}</style></head><body>
    <h1>${esc(m.name)}</h1>
    <div class="r"><span class="l">Phone</span> ${esc(m.phone)}</div>
    <div class="r"><span class="l">Email</span> ${esc(m.email)}</div>
    <div class="r"><span class="l">Address</span> ${esc(m.address)}</div>
    <div class="r"><span class="l">Birthday</span> ${m.birthday ? new Date(m.birthday).toLocaleDateString() : ''}</div>
    <div class="r"><span class="l">Family</span> ${esc(m.family)}</div>
    <div class="r"><span class="l">Groups</span> ${esc(m.tags)}</div>
    <div class="r"><span class="l">Notes</span> ${esc(m.notes)}</div>
  </body></html>`;
  return printHtml(html, { filename: `member-${esc(m.name).replace(/\s+/g, '-').toLowerCase()}` });
}

/* ── Add / Edit member ── */
/* The cards of the member form, two questions each (user, 2026-10-21: "Only ask
   two questions at a time. Like the other cards"). */
const MEMBER_STEPS = ['Name', 'Contact', 'Standing', 'About', 'Joined', 'Groups', 'Notes'];

/* Exported so the phone's directory can reuse it — it is a .modal.sheet, which
   mobileForms.css already restyles for a phone, so a second edit form would be
   two forms to keep in step for no gain. */
export function MemberModal({ member, onClose, onSaved, onDeleted }) {
  const editing = !!member.id;
  const [f, setF] = useState({
    name: member.name || '', phone: member.phone || '', email: member.email || '',
    address: member.address || '', photo_url: member.photo_url || '', birthday: member.birthday || '',
    family: member.family || '', tags: member.tags || '', status: standingOf(member), notes: member.notes || '',
    family_name: member.family_name || '', family_position: member.family_position || '',
    gender: member.gender || '', marital_status: member.marital_status || '',
    joined_how: member.joined_how || '', date_joined: member.date_joined || '',
    include_directory: member.include_directory ?? true,
    // church staff position — only on a record that has the column (member-directory-open.sql)
    ...('staff_title' in member ? { staff_title: member.staff_title || '' } : {}),
  });
  /* Member or prospect. An imported "Visitor" counts as a member here and is
     only rewritten if the switch is actually moved. */
  const [kind, setKind] = useState(kindOf(member));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [uploading, setUploading] = useState(false);
  const [step, setStep] = useState(0);
  const fileRef = useRef(null);
  const set = (k, v) => setF(p => ({ ...p, [k]: v }));

  async function onPhotoFile(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploading(true); setError('');
    try {
      const dataUrl = await fileToAvatarDataUrl(file);
      set('photo_url', dataUrl);
    } catch (err) {
      setError(err.message || 'Could not process that image.');
    }
    setUploading(false);
  }

  // Run a data URL through the white-background knockout and store it.
  async function applyCleaned(dataUrl) {
    setUploading(true); setError('');
    try { set('photo_url', await removeWhiteBackground(dataUrl)); }
    catch (err) { setError(err.message || 'Could not process that image.'); }
    setUploading(false);
  }

  async function onPasteClick() {
    const dataUrl = await readClipboardImage();
    if (dataUrl) return applyCleaned(dataUrl);
    setError('Copy an image, then press ⌘V (Ctrl+V) here to paste it.');
  }

  async function onRemoveWhite() {
    if (f.photo_url) applyCleaned(f.photo_url);
  }

  // Paste an image anywhere in the modal with ⌘V / Ctrl+V.
  useEffect(() => {
    function onPaste(e) {
      const item = [...(e.clipboardData?.items || [])].find(it => it.type.startsWith('image/'));
      if (!item) return;
      e.preventDefault();
      const blob = item.getAsFile();
      if (!blob) return;
      const reader = new FileReader();
      reader.onload = () => applyCleaned(reader.result);
      reader.readAsDataURL(blob);
    }
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, []);

  /* Two questions to a card, as every form sheet asks them. A name first:
     nothing goes on without one. */
  function next() {
    if (step === 0 && !f.name.trim()) { setError('Give their name first.'); return; }
    setError('');
    setStep(n => Math.min(n + 1, MEMBER_STEPS.length - 1));
  }
  function goTo(i) {
    if (i > 0 && !f.name.trim()) { setError('Give their name first.'); return; }
    setError('');
    setStep(i);
  }

  async function save() {
    if (!f.name.trim()) { setStep(0); setError('Give their name first.'); return; }
    setSaving(true); setError('');
    const record = !editing || kind !== kindOf(member) ? { record_type: kind } : {};
    const { data, error } = await saveChurchMember({ ...f, ...record, id: member.id });
    setSaving(false);
    if (error) { setError(error.message); return; }
    onSaved(data);
  }
  async function remove() {
    if (!(await confirmDialog({ message: `Remove ${f.name}? This cannot be undone.` }))) return;
    const { error: err } = await deleteChurchMember(member.id);
    if (err) return setError(err.message);
    onDeleted();
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal sheet sf" onClick={e => e.stopPropagation()} role="dialog" aria-label={editing ? 'Edit member' : 'Add member'}>
        <div className="modal-grab" />
        <div className="modal-head">
          <h2>{editing ? 'Edit' : 'Add'} <em>member</em></h2>
          <button className="modal-x" onClick={onClose} aria-label="Close"><Icon d={P.close} size={20} /></button>
        </div>
        <div className="gf-steps wrap">
          {MEMBER_STEPS.map((label, i) => (
            <button key={label} type="button" className={`gf-step ${step === i ? 'active' : ''} ${step > i ? 'done' : ''}`}
              onClick={() => goTo(i)} aria-current={step === i ? 'step' : undefined}>
              <span className="gf-step-num">{step > i ? <Icon d={P.check} size={13} /> : i + 1}</span>
              <span>{label}</span>
            </button>
          ))}
        </div>

        {/* Keyed by the step, so each card of questions comes in fresh. */}
        <div className="modal-body" key={step}>
          {step === 0 && (<>
            <p className="gf-q">What’s their name?</p>
            <label className="field-group"><span>Full name</span>
              <input value={f.name} onChange={e => set('name', e.target.value)} placeholder="Jane Doe" autoFocus
                onKeyDown={e => { if (e.key === 'Enter') next(); }} />
            </label>
            <p className="gf-q">Add a photo?</p>
            <div className="mbr-photo-row">
              <div className="mbr-avatar lg">
                {f.photo_url ? <img src={f.photo_url} alt="" /> : <span>{initials(f.name)}</span>}
              </div>
              <div className="mbr-photo-actions">
                <input ref={fileRef} type="file" accept="image/*" hidden onChange={onPhotoFile} />
                <div className="mbr-photo-btns">
                  <button type="button" className="btn-ghost sm" onClick={() => fileRef.current?.click()} disabled={uploading}>
                    <Icon d={P.person} size={14} />{uploading ? 'Processing…' : f.photo_url ? 'Change' : 'Upload'}
                  </button>
                  <button type="button" className="btn-ghost sm" onClick={onPasteClick} disabled={uploading}>
                    <Icon d={P.paperclip} size={14} />Paste image
                  </button>
                </div>
                {f.photo_url && (
                  <div className="mbr-photo-btns">
                    <button type="button" className="btn-ghost sm" onClick={onRemoveWhite} disabled={uploading}>
                      <Icon d={P.layers} size={14} />Remove white background
                    </button>
                    <button type="button" className="mbr-photo-remove" onClick={() => set('photo_url', '')}>Remove</button>
                  </div>
                )}
                <span className="mbr-photo-hint">Upload, or copy a photo and press ⌘V. White around a circular avatar is removed automatically.</span>
              </div>
            </div>
          </>)}

          {step === 1 && (<>
            <p className="gf-q">How do we reach them?</p>
            <div className="field-row">
              <label className="field-group"><span>Phone</span><input value={f.phone} onChange={e => set('phone', e.target.value)} placeholder="(555) 123-4567" autoFocus /></label>
              <label className="field-group"><span>Email</span><input value={f.email} onChange={e => set('email', e.target.value)} placeholder="jane@email.com" /></label>
            </div>
            <p className="gf-q">Where do they live?</p>
            <label className="field-group"><span>Address</span><input value={f.address} onChange={e => set('address', e.target.value)} placeholder="123 Main St, City, State" /></label>
          </>)}

          {/* Member or prospect, active or inactive — the two things that decide
              where they show in the directory — then their household. */}
          {step === 2 && (<>
            <p className="gf-q">Where do they stand?</p>
            <div className="field-row">
              <div className="field-group"><span>Member or prospect</span>
                <Segmented wide label="Member or prospect" options={KINDS} value={kind} onChange={setKind} />
              </div>
              <div className="field-group"><span>Active or inactive</span>
                <Segmented wide label="Active or inactive" options={STANDINGS} value={f.status} onChange={v => set('status', v)} />
              </div>
            </div>
            <p className="gf-q">Which household are they in?</p>
            <div className="field-row">
              <label className="field-group"><span>Household name</span><input value={f.family_name} onChange={e => set('family_name', e.target.value)} placeholder="e.g. Smith Family" /></label>
              <label className="field-group"><span>Family position</span>
                <SelectWithValue value={f.family_position} onChange={v => set('family_position', v)} options={FAMILY_POSITIONS} placeholder="Select…" />
              </label>
            </div>
          </>)}

          {step === 3 && (<>
            <p className="gf-q">When’s their birthday?</p>
            <DateField label="Birthday" value={f.birthday} onChange={v => set('birthday', v)} openOn="1980-01-01" />
            <p className="gf-q">A little more about them</p>
            <div className="field-row">
              <label className="field-group"><span>Gender</span>
                <SelectWithValue value={f.gender} onChange={v => set('gender', v)} options={GENDERS} placeholder="Select…" />
              </label>
              <label className="field-group"><span>Marital status</span>
                <SelectWithValue value={f.marital_status} onChange={v => set('marital_status', v)} options={MARITAL_STATUSES} placeholder="Select…" />
              </label>
            </div>
          </>)}

          {step === 4 && (<>
            <p className="gf-q">How and when did they join?</p>
            <div className="field-row">
              <label className="field-group"><span>Joined how</span>
                <SelectWithValue value={f.joined_how} onChange={v => set('joined_how', v)} options={JOINED_HOW_OPTIONS} placeholder="Select…" />
              </label>
              <DateField label="Date joined" value={f.date_joined || ''} onChange={v => set('date_joined', v)} />
            </div>
            <p className="gf-q">Show them in the app?</p>
            <label className="sf-toggle">
              <span className="sf-toggle-text">
                <strong>In the app’s directory</strong>
                Shown in the church directory members see in the app.
              </span>
              <input type="checkbox" checked={!!f.include_directory} onChange={e => set('include_directory', e.target.checked)} />
              <span className="sf-toggle-track" aria-hidden="true"><span /></span>
            </label>
          </>)}

          {step === 5 && (<>
            <p className="gf-q">Which groups are they in?</p>
            <label className="field-group"><span>Groups</span><input value={f.tags} onChange={e => set('tags', e.target.value)} placeholder="e.g. Choir, Small Group A" autoFocus /></label>
            {'staff_title' in f && (<>
              <p className="gf-q">Are they on staff?</p>
              <label className="field-group"><span>Church staff position</span>
                <input value={f.staff_title} maxLength={80} onChange={e => set('staff_title', e.target.value)}
                  placeholder="e.g. Communications Director — blank if not on staff" />
              </label>
            </>)}
          </>)}

          {step === 6 && (<>
            <p className="gf-q">Anything worth remembering?</p>
            <label className="field-group"><span>Notes</span><textarea rows={5} value={f.notes} onChange={e => set('notes', e.target.value)} placeholder="Anything worth remembering…" autoFocus /></label>
          </>)}

          {error && <p className="modal-error">{error}</p>}
        </div>
        <div className="modal-foot">
          {editing && <button className="btn-danger" onClick={remove}><Icon d={P.trash} size={15} />Delete</button>}
          {step > 0
            ? <button className="btn-ghost" onClick={() => { setError(''); setStep(step - 1); }}>Back</button>
            : <button className="btn-ghost" onClick={onClose}>Cancel</button>}
          {/* Someone being added is walked through to the end; someone being
              edited can be saved from whichever card the change was on. */}
          {step < MEMBER_STEPS.length - 1 && (
            <button className={editing ? 'btn-ghost' : 'btn-primary'} onClick={next}>Next</button>
          )}
          {(editing || step === MEMBER_STEPS.length - 1) && (
            <button className="btn-primary" onClick={save} disabled={saving}>{saving ? 'Saving…' : editing ? 'Save changes' : 'Add member'}</button>
          )}
        </div>
      </div>
    </div>
  );
}
