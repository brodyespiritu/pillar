import { useState, useEffect, useMemo } from 'react';
import { useLocation } from 'react-router-dom';
import TopNav from '../../components/TopNav';
import { P, Icon } from '../../lib/icons';
import {
  fetchStaff, updateStaff, removeStaff, resetPin, resetPassword, normalizeRole,
  fetchTimeOff, fetchChangeLog, ACTION_COLORS,
  setEmulation, timeAgo,
} from '../../lib/admin';
import EditUserModal from './EditUserModal';
import AddUserModal from './AddUserModal';
import { useAuth } from '../../context/AuthContext';
import { useControl } from '../../context/ControlContext';
import MergeTool from './MergeTool';
import { readableChanges } from '../../../supabase/functions/_shared/careChanges.ts';
import TimeOffTab from './TimeOffTab';
import RemindersTab from './RemindersTab';
import { confirmDialog, promptDialog } from '../../lib/dialog';
import { supabase } from '../../lib/supabase';
import { fetchAccounts, sendMessage } from '../../lib/email';
import { genInviteCode, buildInviteHtml } from '../../lib/invite';
import LocationsPanel from '../calendar/LocationsPanel';
import Segmented from '../../components/Segmented';
import { useCountUp } from '../../lib/useCountUp';
import './Admin.css';

/*
 * Admin, in the new look (user, 2026-10-21: "Redesign admin page to match our
 * new design"): the Care List's large title with its last word in italic and
 * Test mode as a switch beside it, the sections as a sliding segmented row,
 * then the staff as big-number tiles and a white card of people — a row each,
 * their role and state as chips, everything else under ⋯. The other sections'
 * panels share the same white cards (Admin.css).
 *
 * The Tools section and the "Coming soon" cards are gone: nothing in them did
 * anything yet.
 */
const TABS = [
  { key: 'users',   name: 'Staff' },
  { key: 'timeoff', name: 'Time off' },
  { key: 'data',    name: 'Data' },
  { key: 'email',   name: 'Email' },
];

export default function AdminPage() {
  const location = useLocation();
  const [tab, setTab] = useState(() => (TABS.some(t => t.key === location.state?.tab) ? location.state.tab : 'users'));
  const [testMode, setTestMode] = useState(false);
  const [staff, setStaff] = useState([]);
  const [timeOff, setTimeOff] = useState({ rows: [], missing: false });

  async function loadStaff() { setStaff(await fetchStaff()); }
  useEffect(() => { loadStaff(); fetchTimeOff().then(setTimeOff); }, []);

  const pendingPTO = timeOff.rows.filter(r => r.status === 'Pending').length;

  return (
    <div className="adm-wrap">
      <TopNav />

      <main className="adm-scroll">
        <div className="adm-container">
          <header className="adm-hero">
            <div className="adm-hero-l">
              <span className="adm-pill">Admin</span>
              <h1 className="adm-title">Pillar <em>Admin</em></h1>
            </div>
            {/* Everything simulated: nothing saved or sent. */}
            <label className={`adm-test${testMode ? ' on' : ''}`}>
              <span>Test mode</span>
              <input type="checkbox" checked={testMode} onChange={e => setTestMode(e.target.checked)} />
              <span className="adm-switch" aria-hidden="true"><span /></span>
            </label>
          </header>

          {testMode && (
            <p className="adm-testbanner" role="status">
              <Icon d={P.shield} size={16} />Test mode is on — nothing is saved or sent.
            </p>
          )}

          <Segmented role="tablist" label="Admin sections" className="adm-tabs" value={tab} onChange={setTab}
            options={TABS.map(t => ({
              key: t.key,
              label: <>{t.name}{t.key === 'timeoff' && pendingPTO > 0 && <span className="adm-tab-dot" aria-label={`${pendingPTO} waiting`} />}</>,
            }))} />

          {/* Keyed by the section, so each comes in fresh. */}
          <div className="adm-content" key={tab}>
            {tab === 'users'   && <UsersTab staff={staff} testMode={testMode} pendingPTO={pendingPTO} reload={loadStaff} onGoTimeOff={() => setTab('timeoff')} initialSearch={location.state?.q || ''} />}
            {tab === 'timeoff' && <TimeOffTab data={timeOff} staff={staff} testMode={testMode} reload={() => fetchTimeOff().then(setTimeOff)} reloadStaff={loadStaff} />}
            {tab === 'data' && (<>
              <MergeTool testMode={testMode} />
              <ChangeLogTab />
            </>)}
            {tab === 'email' && (<>
              <RemindersTab staff={staff} testMode={testMode} />
              <div className="adm-panel">
                <div className="adm-panel-head"><h2>Event Locations &amp; Photos</h2></div>
                {/* The panel carries its own description, including a live
                    "N of M have a photo" count. */}
                <LocationsPanel />
              </div>
            </>)}
          </div>
        </div>
      </main>
    </div>
  );
}

/* ═══════════ Users ═══════════ */
function UsersTab({ staff, testMode, pendingPTO, reload, onGoTimeOff, initialSearch = '' }) {
  const { user } = useAuth();
  const { requestControl } = useControl();
  const [search, setSearch] = useState(initialSearch);
  const [menu, setMenu] = useState(null);
  const [menuUp, setMenuUp] = useState(false);
  const [editUser, setEditUser] = useState(null);
  const [addOpen, setAddOpen] = useState(false);

  function openMenu(id, e) {
    if (menu === id) { setMenu(null); return; }
    const rect = e.currentTarget.getBoundingClientRect();
    setMenuUp(window.innerHeight - rect.bottom < 280);   // flip up if little room below
    setMenu(id);
  }

  const stats = useMemo(() => ({
    total: staff.length,
    active: staff.filter(s => s.active !== false).length,
    admins: staff.filter(s => normalizeRole(s.role) === 'Admin').length,
    pto: pendingPTO,
  }), [staff, pendingPTO]);

  const rows = useMemo(() => {
    let list = staff;
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter(s => [s.name, s.email, s.role, s.department].filter(Boolean).some(v => v.toLowerCase().includes(q)));
    }
    return [...list].sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base' }));
  }, [staff, search]);

  async function doSave(patch) {
    if (testMode) { toast('Test Mode: changes not saved.'); setEditUser(null); return; }
    /* A database trigger blocks non-admins from changing role, permissions or
       active status. Swallowing that error closed the dialog as if it had
       saved — keep it open and say what happened. */
    const { error } = await updateStaff(editUser.id, patch);
    if (error) return toast(`Could not save: ${error.message}`);
    setEditUser(null); reload();
  }
  async function doReset(u) {
    if (testMode) return toast('Test Mode: PIN not reset.');
    const pin = await promptDialog({ title: 'Reset PIN', message: `Set a new 4-digit PIN for ${u.name}:`, numeric: true, maxLength: 4, placeholder: '4 digits', confirmLabel: 'Set PIN' });
    if (!pin || !/^\d{4}$/.test(pin)) return;
    const { error } = await resetPin(u.id, pin);
    if (error) return toast(`Could not reset PIN: ${error.message}`);
    toast('PIN reset.'); reload();
  }
  async function doResetPassword(u) {
    setMenu(null);
    if (testMode) return toast('Test Mode: password not reset.');
    const pw = await promptDialog({ title: 'Reset login password', message: `Set a new login password for ${u.name}. Share it with them — they can change it later.`, placeholder: 'New password (min 6 characters)', confirmLabel: 'Reset password' });
    if (!pw) return;
    if (pw.length < 6) return toast('Password must be at least 6 characters.');
    const { error } = await resetPassword(u.id, pw);
    if (error) return toast(`Could not reset password: ${error.message}`);
    toast(`Password reset for ${u.name}.`);
  }
  async function doInvite(u) {
    setMenu(null);
    if (testMode) return toast('Test Mode: invite not sent.');
    if (!u.email) return toast('This user has no email on file.');
    const code = genInviteCode();
    const { error: cErr } = await supabase.from('staff').update({ invite_code: code }).eq('id', u.id);
    if (cErr) return toast(`Could not save invite: ${cErr.message}`);
    const accts = await fetchAccounts();
    const account = accts.find(a => a.app_password) || accts[0];
    if (!account) return toast('Connect a mail account in the Email module to send invites.');
    try {
      await sendMessage(account, { to: u.email, subject: 'Set up your Pillar account', htmlBody: buildInviteHtml(u, code) });
      toast(`Invite emailed to ${u.email}.`);
    } catch (e) {
      toast(`Code saved, but the email failed: ${e.message}`);
    }
  }
  async function doRemove(u) {
    setMenu(null);
    if (!(await confirmDialog({ title: 'Remove user', message: `Remove ${u.name}? This removes their profile from Pillar.`, danger: true, confirmLabel: 'Remove' }))) return;
    if (testMode) return toast('Test Mode: user not removed.');
    const { error } = await removeStaff(u.id);
    if (error) return toast(`Could not remove: ${error.message}`);
    toast('User removed.'); reload();
  }

  return (
    <div className="adm-users">
      {/* The staff at a glance; the time off waiting opens Time off. */}
      <section className="adm-tiles" aria-label="Staff at a glance">
        <Tile tone="navy" label="Staff" value={stats.total} sub={`${stats.active} active`} />
        <Tile tone="soft" label="Admins" value={stats.admins} sub="Can change anything here" />
        <Tile tone="pale" label="Inactive" value={stats.total - stats.active} sub="Kept, but can’t sign in" />
        <Tile tone="blue" label="Time off" value={stats.pto} sub={stats.pto ? 'Waiting for you' : 'Nothing waiting'} onClick={onGoTimeOff} />
      </section>

      <section className="adm-card" aria-labelledby="adm-staff-h">
        <div className="adm-card-head">
          <h2 id="adm-staff-h">Everyone <em>on staff</em></h2>
          <div className="adm-card-tools">
            <div className="adm-search">
              <Icon d={P.search} size={16} />
              <input type="search" placeholder="Search staff" value={search} onChange={e => setSearch(e.target.value)} aria-label="Search staff" />
            </div>
            <button type="button" className="adm-add" onClick={() => setAddOpen(true)}><Icon d={P.plus} size={16} />Add user</button>
          </div>
        </div>

        <div className="adm-people">
          {rows.map((u, i) => {
            const role = normalizeRole(u.role);
            const active = u.active !== false;
            return (
              <div key={u.id} className={`adm-person${active ? '' : ' off'}`} style={{ '--d': `${Math.min(i, 12) * 30}ms` }}>
                <button type="button" className="adm-person-main" onClick={() => setEditUser(u)} title={`Edit ${u.name}`}>
                  <span className="adm-avatar">{(u.name || '?').split(' ').map(w => w[0]).slice(0, 2).join('').toUpperCase()}</span>
                  <span className="adm-person-id">
                    <span className="adm-person-name">{u.name}</span>
                    <span className="adm-person-email">{u.email}</span>
                  </span>
                </button>
                <span className="adm-person-dept">{u.department || '—'}</span>
                <span className={`adm-chip role-${role.toLowerCase()}`}>{role}</span>
                <span className={`adm-chip pin ${u.pin_hash ? 'ok' : 'none'}`}>{u.pin_hash ? 'PIN set' : 'No PIN'}</span>
                <span className={`adm-chip state ${active ? 'ok' : 'none'}`}>{active ? 'Active' : 'Inactive'}</span>
                <span className="adm-actions-cell">
                  <button type="button" className="adm-menu-btn" onClick={e => openMenu(u.id, e)} aria-label={`More for ${u.name}`} aria-expanded={menu === u.id}>
                    <Icon d={P.more} size={18} />
                  </button>
                  {menu === u.id && (<>
                    <div className="adm-menu-backdrop" onClick={() => setMenu(null)} />
                    <div className={`adm-menu ${menuUp ? 'up' : ''}`} role="menu">
                      <button role="menuitem" onClick={() => { setEditUser(u); setMenu(null); }}><Icon d={P.edit} size={15} />Edit and permissions</button>
                      <button role="menuitem" disabled={u.id === user?.id} onClick={() => { setMenu(null); requestControl(u.id, u.name); }}>
                        <Icon d={P.radio} size={15} />Control{u.id === user?.id ? ' (you)' : ''}
                      </button>
                      <button role="menuitem" onClick={() => { setMenu(null); doReset(u); }}><Icon d={P.lock} size={15} />Reset PIN</button>
                      <button role="menuitem" onClick={() => { setMenu(null); doResetPassword(u); }}><Icon d={P.person} size={15} />Reset login password</button>
                      <button role="menuitem" onClick={() => doInvite(u)}><Icon d={P.mail} size={15} />Send invite</button>
                      <button role="menuitem" onClick={() => { setMenu(null); setEmulation({ id: u.id, name: u.name, role: normalizeRole(u.role) }); toast(`Now viewing as ${u.name}.`); }}>
                        <Icon d={P.person} size={15} />See Pillar as them
                      </button>
                      <button role="menuitem" className="danger" onClick={() => doRemove(u)}><Icon d={P.trash} size={15} />Remove</button>
                    </div>
                  </>)}
                </span>
              </div>
            );
          })}
          {rows.length === 0 && <p className="adm-empty">{search.trim() ? `Nobody on staff matches “${search.trim()}”.` : 'Nobody on staff yet.'}</p>}
        </div>
      </section>

      {editUser && <EditUserModal user={editUser} testMode={testMode} onClose={() => setEditUser(null)} onSave={doSave} />}
      {addOpen && <AddUserModal testMode={testMode} onClose={() => setAddOpen(false)}
        onCreated={(f, test) => {
          setAddOpen(false);
          toast(test ? 'Test Mode: user not created.' : `${f?.name || 'User'} added.`);
          if (!test) { setSearch(''); reload(); }   // clear any filter so the new user is visible
        }} />}
    </div>
  );
}

/* ═══════════ Change Log ═══════════ */
function ChangeLogTab() {
  const [data, setData] = useState({ rows: [], missing: false });
  const [search, setSearch] = useState('');
  useEffect(() => { fetchChangeLog().then(setData); }, []);
  if (data.missing) return <Placeholder title="Change Log" icon={P.doc} desc="Run supabase/admin-schema.sql to enable the audit trail — every care-list Create / Update / Delete / Merge / Contact-Logged action with who, what, and when. Search, filter, and export to CSV." />;
  const rows = data.rows.filter(r => !search.trim() || [r.member_name, r.action, r.changed_by, readableChanges(r.details)].filter(Boolean).some(v => v.toLowerCase().includes(search.toLowerCase())));
  return (
    <div className="adm-panel">
      <div className="adm-panel-head">
        <h2>Change Log</h2>
        <div className="adm-search"><Icon d={P.search} size={16} /><input placeholder="Search log…" value={search} onChange={e => setSearch(e.target.value)} /></div>
      </div>
      <div className="adm-table-wrap">
        <table className="adm-table">
          <thead><tr><th>Member</th><th>Action</th><th>Details</th><th>By</th><th>When</th></tr></thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.id}>
                <td className="adm-user-name">{r.member_name}</td>
                <td><span className="adm-role" style={{ '--c': ACTION_COLORS[r.action] || '#6B7280' }}>{r.action}</span></td>
                <td className="adm-muted">{readableChanges(r.details)}</td>
                <td className="adm-muted">{r.changed_by}</td>
                <td className="adm-muted">{timeAgo(r.created_at)}</td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={5} className="adm-empty">No log entries yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ═══════════ A big-number tile, counting up as the Care List's do ═══════════ */
function Tile({ tone, label, value, sub, onClick }) {
  const shown = useCountUp(value);
  const inner = (<>
    <span className="adm-tile-label">{label}{onClick && <Icon d={P.arrowRight} size={17} />}</span>
    <span className="adm-tile-foot">
      <span className="adm-tile-value">{shown}</span>
      <span className="adm-tile-sub">{sub}</span>
    </span>
  </>);
  return onClick
    ? <button type="button" className={`adm-tile ${tone}`} onClick={onClick}>{inner}</button>
    : <div className={`adm-tile ${tone}`}>{inner}</div>;
}

/* ═══════════ Placeholder ═══════════ */
function Placeholder({ title, icon, desc }) {
  return (
    <div className="adm-placeholder">
      <div className="adm-placeholder-icon"><Icon d={icon} size={28} /></div>
      <h2>{title}</h2>
      <p>{desc}</p>
      <span className="adm-placeholder-tag">Coming soon</span>
    </div>
  );
}

/* tiny toast */
function toast(msg) {
  const el = document.createElement('div');
  el.className = 'adm-toast';
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; setTimeout(() => el.remove(), 300); }, 2200);
}
