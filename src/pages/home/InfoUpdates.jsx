import { useCallback, useEffect, useState } from 'react';
import { P, Icon } from '../../lib/icons';
import { fetchInfoUpdates, changeLines, reviewInfoUpdate } from '../../lib/infoUpdate';
import { sinceLabel } from '../../lib/memberRequests';
import { summary } from '../../../supabase/functions/_shared/infoUpdate.ts';
import './InfoUpdates.css';

// Info updates, on Home (user, 2026-12-08): what members sent from bethesda.rsvp/update after confirming
// their number by text. Each shows who, then every changed line as it was and as they'd like it, side by
// side, and a new photo beside the one on file. Approve puts it all on their record at once (and in the
// Change Log); Decline only marks it. Shows only while something is waiting.

const POLL_MS = 60 * 1000;
const initials = (n) => String(n || '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';

function Face({ src, name, size = 44 }) {
  return (
    <span className="iuh-face" style={{ '--s': `${size}px` }}>
      {src ? <img src={src} alt="" /> : <span>{initials(name)}</span>}
    </span>
  );
}

function Detail({ req, busy, error, onApprove, onDecline, onCancel }) {
  const lines = changeLines(req);
  const who = req.member?.name || 'A member';
  const signIn = lines.some((l) => l.field === 'phone' || l.field === 'email');
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onCancel(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onCancel]);
  return (
    <div className="iuh-scrim" role="presentation" onClick={onCancel}>
      <div className="iuh-card" role="dialog" aria-modal="true" aria-label={`${who}'s info update`} onClick={(e) => e.stopPropagation()}>
        <div className="iuh-card-head">
          <Face src={req.member?.photo_url} name={who} size={56} />
          <div className="iuh-card-who">
            <h3 className="iuh-who">{who}</h3>
            <p className="iuh-when">Sent {sinceLabel(req.submitted_at)}</p>
          </div>
          <button type="button" className="iuh-x" onClick={onCancel} aria-label="Close"><Icon d={P.close} size={18} /></button>
        </div>

        {req.via === 'name' ? (
          <div className="iuh-note">
            <p className="iuh-note-label">Found by name</p>
            <p className="iuh-note-text">The church didn't have the number they used, so they typed their name and answered two questions about their record. Check with them before approving a new mobile.</p>
          </div>
        ) : null}

        {req.photo ? (
          <div className="iuh-photos">
            <figure className="iuh-photo">
              {req.member?.photo_url ? <img src={req.member.photo_url} alt={`${who}'s photo on file`} /> : <span className="iuh-photo-none">None</span>}
              <figcaption>On file</figcaption>
            </figure>
            <figure className="iuh-photo">
              <img src={req.photo} alt={`${who}'s new photo`} />
              <figcaption>New photo</figcaption>
            </figure>
          </div>
        ) : null}

        {lines.length ? (
          <div className="iuh-table" role="table" aria-label="Changes">
            <div className="iuh-tr iuh-th" role="row">
              <span role="columnheader" />
              <span role="columnheader">Was</span>
              <span role="columnheader">New</span>
            </div>
            {lines.map((l) => (
              <div className="iuh-tr" role="row" key={l.field}>
                <span className="iuh-field" role="rowheader">{l.label}</span>
                <span className={`iuh-old${l.before ? '' : ' none'}`} role="cell">{l.before || 'Not set'}</span>
                <span className={`iuh-new${l.after ? '' : ' none'}`} role="cell">{l.after || 'Taken off'}</span>
              </div>
            ))}
          </div>
        ) : null}

        {req.note ? (
          <div className="iuh-note">
            <p className="iuh-note-label">Their note</p>
            <p className="iuh-note-text">{req.note}</p>
          </div>
        ) : null}

        {error ? <p className="iuh-err">{error}</p> : null}
        <div className="iuh-actions">
          <button type="button" className="iuh-btn primary" disabled={busy} onClick={onApprove}>Approve</button>
          <button type="button" className="iuh-btn" disabled={busy} onClick={onDecline}>Decline</button>
        </div>
        {signIn ? <p className="iuh-fine">Their email and mobile are how they sign in to the app. After approving, they sign in with the new one.</p> : null}
      </div>
    </div>
  );
}

export default function InfoUpdates() {
  const [rows, setRows] = useState(null);
  const [open, setOpen] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [listError, setListError] = useState('');

  const load = useCallback(async () => {
    try { setRows(await fetchInfoUpdates()); setListError(''); }
    catch (e) { setRows([]); setListError(e.message || 'Couldn’t read the info updates.'); }
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, POLL_MS);
    return () => clearInterval(t);
  }, [load]);
  const close = useCallback(() => { setOpen(null); setError(''); }, []);

  if (!rows || (rows.length === 0 && !listError)) return null;

  const review = async (approve) => {
    setBusy(true); setError('');
    try {
      await reviewInfoUpdate(open.id, approve);
      setRows((l) => l.filter((r) => r.id !== open.id));
      setOpen(null);
    } catch (e) {
      setError(e.message || 'That didn’t save.');
    } finally { setBusy(false); load(); }
  };

  return (
    <section className="iuh" aria-label="Info updates">
      <div className="iuh-head">
        <h2 className="iuh-title">Info updates</h2>
        <span className="iuh-count">{rows.length} waiting</span>
      </div>
      <div className="iuh-list">
        {rows.map((r) => (
          <button type="button" key={r.id} className="iuh-row" onClick={() => { setError(''); setOpen(r); }}>
            <Face src={r.photo || r.member?.photo_url} name={r.member?.name} />
            <span className="iuh-main">
              <span className="iuh-name">{r.member?.name || 'A member'}</span>
              <span className="iuh-sum">{summary(r.changes, !!r.photo, !!r.note)}{r.via === 'name' ? ' · Found by name' : ''}</span>
            </span>
            <span className="iuh-since">{sinceLabel(r.submitted_at)}</span>
          </button>
        ))}
      </div>
      {listError ? <p className="iuh-err">{listError}</p> : null}
      {open ? (
        <Detail req={open} busy={busy} error={error} onCancel={close}
          onApprove={() => review(true)} onDecline={() => review(false)} />
      ) : null}
    </section>
  );
}
