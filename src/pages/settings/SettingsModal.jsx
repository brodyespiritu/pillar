import { alertDialog } from "../../lib/dialog";
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { P, Icon } from '../../lib/icons';
import { useAuth } from '../../context/AuthContext';
import { supabase } from '../../lib/supabase';
import { enableDesktopNotifications, notificationPermission, getPermission, blockedHelpText, unsupportedHelpText } from '../../lib/notify';
import { enablePush as subscribePush, pushSupported } from '../../lib/push';
import './Settings.css';

const SECTIONS = [
  { key: 'general',       label: 'General',       icon: P.settings },
  { key: 'notifications', label: 'Notifications', icon: P.announce },
  { key: 'groups',        label: 'Email Groups',  icon: P.mail },
  { key: 'security',      label: 'Security',      icon: P.lock },
  { key: 'integrations',  label: 'Integrations',  icon: P.link },
];

export default function SettingsModal({ section = 'general', onClose }) {
  const [active, setActive] = useState(section);

  useEffect(() => {
    const h = e => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);

  return (
    <div className="setm-overlay" onClick={onClose}>
      <div className="setm-card" onClick={e => e.stopPropagation()}>
        <button className="setm-x" onClick={onClose} aria-label="Close"><Icon d={P.close} size={20} /></button>
        <div className="setm-body">
          <nav className="set-nav">
            <p className="set-nav-title">Settings</p>
            {SECTIONS.map(s => (
              <button key={s.key} className={`set-nav-item ${active === s.key ? 'on' : ''}`} onClick={() => setActive(s.key)}>
                <Icon d={s.icon} size={16} />{s.label}
              </button>
            ))}
          </nav>

          <section className="set-main">
            {active === 'general'       && <General />}
            {active === 'notifications' && <Notifications />}
            {active === 'groups'        && <GroupsMoved onClose={onClose} />}
            {active === 'security'      && <Security />}
            {active === 'integrations'  && <Integrations />}
          </section>
        </div>
      </div>
    </div>
  );
}

/* ── Reusable switch ── */
function Switch({ on, onChange }) {
  return (
    <button type="button" role="switch" aria-checked={on}
            className={`set-switch ${on ? 'on' : ''}`} onClick={() => onChange(!on)}><i /></button>
  );
}

/* ── General ── */
const LS = k => `pillar_settings_${k}`;
function useLocalState(key, initial) {
  const [v, setV] = useState(() => {
    try { const raw = localStorage.getItem(LS(key)); return raw ? JSON.parse(raw) : initial; } catch { return initial; }
  });
  useEffect(() => { try { localStorage.setItem(LS(key), JSON.stringify(v)); } catch { /* ignore */ } }, [key, v]);
  return [v, setV];
}

function General() {
  const { profile } = useAuth();
  const [org, setOrg] = useLocalState('org', 'Bethesda Baptist Church');
  const [tz, setTz]   = useLocalState('tz', Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York');
  const [weekStart, setWeekStart] = useLocalState('weekStart', 'Sunday');

  return (
    <div>
      <SectionHead title="General" sub="Basic information for your workspace." />
      <Row label="Organization" hint="Shown across Pillar.">
        <input className="set-input" value={org} onChange={e => setOrg(e.target.value)} />
      </Row>
      <Row label="Your name" hint="Managed in Admin.">
        <input className="set-input" value={profile?.name || ''} disabled />
      </Row>
      <Row label="Time zone">
        <select className="set-input" value={tz} onChange={e => setTz(e.target.value)}>
          {['America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Phoenix'].map(z => <option key={z} value={z}>{z.replace('America/', '').replace('_', ' ')}</option>)}
        </select>
      </Row>
      <Row label="Week starts on" last>
        <select className="set-input" value={weekStart} onChange={e => setWeekStart(e.target.value)}>
          <option>Sunday</option><option>Monday</option>
        </select>
      </Row>
    </div>
  );
}

/* ── Notifications (the Email / Desktop matrix) ── */
const NOTIF = [
  { cat: 'Care', rows: [
    { key: 'care_attention', label: 'A member needs attention' },
    { key: 'care_visit',     label: 'A care visit is logged' },
  ] },
  { cat: 'Guests', rows: [
    { key: 'guest_new',      label: 'A new guest is added' },
    { key: 'guest_prospect', label: 'A new prospect to follow up' },
  ] },
  { cat: 'Communications', rows: [
    { key: 'sms_reply',      label: 'Someone replies to a text' },
    { key: 'sms_scheduled',  label: 'A scheduled text is sent' },
  ] },
  { cat: 'Calendar', rows: [
    { key: 'event_soon',     label: 'An event is coming up' },
    { key: 'event_changed',  label: 'An event is created or changed' },
  ] },
];
const NOTIF_DEFAULT = Object.fromEntries(NOTIF.flatMap(g => g.rows).map(r => [r.key, { email: true, desktop: false }]));

function Notifications() {
  const { user } = useAuth();
  const [prefs, setPrefs] = useLocalState('notif', NOTIF_DEFAULT);
  const [perm, setPerm]   = useState(notificationPermission());

  useEffect(() => { getPermission().then(setPerm); }, []);

  const set = (key, chan, val) => setPrefs(p => ({ ...p, [key]: { ...NOTIF_DEFAULT[key], ...p[key], [chan]: val } }));
  const disableAllDesktop = () => setPrefs(p => {
    const next = { ...p };
    for (const k of Object.keys(NOTIF_DEFAULT)) next[k] = { ...NOTIF_DEFAULT[k], ...next[k], desktop: false };
    return next;
  });
  async function enablePush() {
    const res = await enableDesktopNotifications();
    setPerm(res);
    if (res === 'denied')      { alertDialog(blockedHelpText()); return; }
    if (res === 'unsupported') { alertDialog(unsupportedHelpText()); return; }

    /*
     * Permission alone only covers notifications raised by a page that is
     * already open. Subscribing as well is what lets one arrive when Pillar is
     * closed. Failing here is not fatal — in-app alerts still work — but the
     * reason is worth saying out loud, because on iPhone it is usually "add it
     * to the Home Screen first" and nothing on screen would otherwise explain
     * the silence.
     */
    if (!pushSupported()) return;
    const sub = await subscribePush(user?.id);
    if (!sub.ok) alertDialog(sub.reason);
  }

  return (
    <div>
      {perm !== 'granted' && (
        <div className="set-banner">
          <div className="set-banner-ic"><Icon d={P.announce} size={20} /></div>
          <div className="set-banner-text">
            <strong>Allow desktop notifications</strong>
            <span>Get real-time updates in the app. Enable notifications to stay informed.</span>
          </div>
          <button className="set-banner-btn" onClick={enablePush}>Enable</button>
        </div>
      )}

      <div className="set-notif-head">
        <div>
          <SectionHead title="Notifications" sub="Manage when and how you're notified." inline />
        </div>
        <div className="set-notif-cols">
          <div className="set-col"><Icon d={P.mail} size={17} /><span>Email</span></div>
          <div className="set-col">
            <Icon d={P.grid} size={17} /><span>Desktop</span>
            <button className="set-col-link" onClick={disableAllDesktop}>Disable all</button>
          </div>
        </div>
      </div>

      {NOTIF.map(group => (
        <div key={group.cat} className="set-notif-group">
          <p className="set-notif-cat">{group.cat}</p>
          {group.rows.map(r => {
            const v = { ...NOTIF_DEFAULT[r.key], ...prefs[r.key] };
            return (
              <div key={r.key} className="set-notif-row">
                <span className="set-notif-label">{r.label}</span>
                <div className="set-notif-toggle"><Switch on={v.email} onChange={val => set(r.key, 'email', val)} /></div>
                <div className="set-notif-toggle"><Switch on={v.desktop} onChange={val => set(r.key, 'desktop', val)} /></div>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/* ── Email Groups ──
   Groups are made and kept in one place now: Directory, under Groups (user,
   2026-10-26: "How can we minimize the different routes of creating groups").
   The email lists that were here are there, with the texting and Directory
   parts of the same groups. */
function GroupsMoved({ onClose }) {
  const navigate = useNavigate();
  return (
    <div>
      <SectionHead title="Email Groups" sub="Every group now lives in one place." />
      <div className="set-moved">
        <p>
          Email groups have moved to <strong>Directory, under Groups</strong>, beside the texting and Directory
          parts of the same groups. It’s the one place to make a group, and to add or take off its emails.
        </p>
        <button className="btn-primary sm" onClick={() => { onClose(); navigate('/members', { state: { groups: true } }); }}>
          <Icon d={P.users} size={14} />Open Groups
        </button>
      </div>
    </div>
  );
}

/* ── Security ── */
function Security() {
  const { user, signOut } = useAuth();
  const [pin, setPin] = useState('');
  const [confirm, setConfirm] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  async function savePin() {
    setMsg('');
    if (!/^\d{4}$/.test(pin)) { setMsg('PIN must be 4 digits.'); return; }
    if (pin !== confirm) { setMsg('PINs do not match.'); return; }
    setBusy(true);
    const { error } = await supabase.from('staff').update({ pin_hash: pin }).eq('id', user.id);
    setBusy(false);
    if (error) setMsg(error.message);
    else { setMsg('PIN updated.'); setPin(''); setConfirm(''); }
  }

  return (
    <div>
      <SectionHead title="Security" sub="Your sign-in PIN and session." />
      <Row label="New PIN" hint="4 digits, used on the lock screen.">
        <input className="set-input" type="password" inputMode="numeric" maxLength={4} value={pin} onChange={e => setPin(e.target.value.replace(/\D/g, ''))} placeholder="••••" />
      </Row>
      <Row label="Confirm PIN">
        <input className="set-input" type="password" inputMode="numeric" maxLength={4} value={confirm} onChange={e => setConfirm(e.target.value.replace(/\D/g, ''))} placeholder="••••" />
      </Row>
      <div className="set-row-actions">
        {msg && <span className={`set-msg ${/updated/.test(msg) ? 'ok' : 'err'}`}>{msg}</span>}
        <button className="btn-primary sm" onClick={savePin} disabled={busy || !pin || !confirm}>Update PIN</button>
      </div>
      <div className="set-divider" />
      <Row label="Session" hint="Sign out of Pillar on this device." last>
        <button className="btn-ghost sm" onClick={signOut}><Icon d={P.lock} size={14} />Sign out</button>
      </Row>
    </div>
  );
}

/* ── Integrations ── */
function Integrations() {
  const items = [
    { name: 'Email (SMTP)', desc: 'Gmail / Yahoo via app password — connected in the Email module.', icon: P.mail },
    { name: 'SMS (Telnyx)', desc: 'Broadcasts, scheduling, and two-way replies via the Telnyx edge functions.', icon: P.chat },
    { name: 'Attendance AI (Claude)', desc: 'Estimates fellowship headcount from a livestream frame.', icon: P.shield },
    { name: 'Database (Supabase)', desc: 'Members, guests, calendar, messages, and settings storage.', icon: P.layers },
  ];
  return (
    <div>
      <SectionHead title="Integrations" sub="Services powering Pillar." />
      <div className="set-integrations">
        {items.map(i => (
          <div key={i.name} className="set-integration">
            <div className="set-int-ic"><Icon d={i.icon} size={20} /></div>
            <div className="set-int-text"><span className="set-int-name">{i.name}</span><span className="set-int-desc">{i.desc}</span></div>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ── Shared bits ── */
function SectionHead({ title, sub, inline }) {
  return (
    <div className={`set-head ${inline ? 'inline' : ''}`}>
      <h1>{title}</h1>
      {sub && <p>{sub}</p>}
    </div>
  );
}
function Row({ label, hint, children, last }) {
  return (
    <div className={`set-fieldrow ${last ? 'last' : ''}`}>
      <div className="set-fieldrow-l">
        <span className="set-fieldrow-label">{label}</span>
        {hint && <span className="set-fieldrow-hint">{hint}</span>}
      </div>
      <div className="set-fieldrow-c">{children}</div>
    </div>
  );
}
