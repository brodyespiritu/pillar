import { useEffect, useMemo, useState } from 'react';
import { P, Icon } from '../../lib/icons';
import { useAuth } from '../../context/AuthContext';
import { fetchMembers } from '../../lib/care';
import { fetchAccounts } from '../../lib/email';
import { fetchEmailGroups } from '../../lib/emailGroups';
import { confirmDialog } from '../../lib/dialog';
import { tapOpen, tapClose, tapSelect, tapConfirm, tapSaved, tapFailed } from '../../lib/haptics';
import { sendCareUpdates } from '../../lib/careUpdates';
import {
  prayerPeople, prayerDefault, prayerDetail, summarizePrayer, prayerSubject, prayerText, prayerHtml, lastGroup, rememberGroup,
} from '../../lib/prayerList';
import '../care/Modal.css';
import '../../styles/sheetForm.css';
import './PrayerListSheet.css';

/*
 * Email Prayer List (user, 2026-10-21): everyone on the Care List, one line
 * each, emailed to one of the email groups.
 *
 * Two questions, a card each. First the list: every line reads "[Name] needs
 * prayer"; a person's Details switch has the care AI summarize their care note
 * into a line — "Martha Greene is having surgery. Requests prayer." — which can
 * be reworded before it goes. Then who gets it, with the email as it will
 * read. One message per person, so nobody sees the rest of the list.
 */
const STEPS = ['The list', 'Send'];

export default function PrayerListSheet({ members: given, onClose }) {
  const { user, profile } = useAuth();
  const sender = profile?.name || '';
  const [members, setMembers] = useState(given || []);
  const [details, setDetails] = useState({});          // id → their line, while their details are on
  const [writing, setWriting] = useState({});          // id → true while the AI summarizes their note
  const [why, setWhy] = useState({});                  // id → why their line came from their care type instead
  const [step, setStep] = useState(0);
  const [groups, setGroups] = useState(null);          // { name: [{ email, name }] }
  const [missing, setMissing] = useState(false);
  const [account, setAccount] = useState(null);
  const [group, setGroup] = useState('');
  const [sending, setSending] = useState(false);
  const [progress, setProgress] = useState(null);
  const [result, setResult] = useState(null);          // { sent, failed }
  const [error, setError] = useState('');

  useEffect(() => { tapOpen(); }, []);
  useEffect(() => {
    let live = true;
    (async () => {
      /* Fresh from the database, so someone added a minute ago is on it. */
      const [fresh, g, accts] = await Promise.all([fetchMembers(), fetchEmailGroups(), fetchAccounts()]);
      if (!live) return;
      if (fresh?.length) setMembers(fresh);
      setGroups(g.groups || {});
      setMissing(!!g.missing);
      setAccount(accts.find(a => a.app_password) || accts[0] || null);
      const names = Object.keys(g.groups || {});
      const remembered = lastGroup();
      setGroup(names.includes(remembered) ? remembered : names.find(n => /prayer/i.test(n)) || names[0] || '');
    })();
    return () => { live = false; };
  }, []);

  const people = useMemo(() => prayerPeople(members), [members]);
  const lines = useMemo(() => people.map(p => (details[p.id] ?? prayerDefault(p)).trim() || prayerDefault(p)), [people, details]);
  const busy = Object.keys(writing).length > 0;
  const recipients = useMemo(() => (groups?.[group] || []).filter(r => /\S+@\S+\.\S+/.test(r.email || '')), [groups, group]);
  const subject = useMemo(() => prayerSubject(), []);
  const text = useMemo(() => prayerText(lines, { sender }), [lines, sender]);

  async function setDetail(p, on) {
    tapSelect();
    if (!on) {
      setDetails(d => { const next = { ...d }; delete next[p.id]; return next; });
      setWhy(w => { const next = { ...w }; delete next[p.id]; return next; });
      return;
    }
    setDetails(d => ({ ...d, [p.id]: '' }));
    setWriting(w => ({ ...w, [p.id]: true }));
    const { lines: got, error: err } = await summarizePrayer([p.id]);
    setWriting(w => { const next = { ...w }; delete next[p.id]; return next; });
    /* Turned off again while it was writing: leave it off. */
    setDetails(d => (p.id in d ? { ...d, [p.id]: got[p.id] || prayerDetail(p) } : d));
    if (!got[p.id]) setWhy(w => ({ ...w, [p.id]: err || 'Nothing in their note to summarize.' }));
  }

  function close() {
    if (sending) return;
    tapClose();
    onClose();
  }

  async function send(targets = recipients.map(r => r.email)) {
    if (!targets.length || sending) return;
    const ok = await confirmDialog({
      title: 'Email the prayer list?',
      message: `${lines.length} ${lines.length === 1 ? 'person' : 'people'} on the list, sent to ${targets.length} ${targets.length === 1 ? 'person' : 'people'} on ${group}.`,
      confirmLabel: `Send to ${targets.length}`,
    });
    if (!ok) return;
    tapConfirm();
    setSending(true); setError(''); setResult(null);
    setProgress({ done: 0, total: targets.length, sent: 0, failed: 0 });
    try {
      const res = await sendCareUpdates({
        account, recipients: targets, subject, text, html: prayerHtml(lines, { sender }),
        senderName: sender, createdBy: user?.id, onProgress: setProgress,
      });
      rememberGroup(group);
      setResult(res);
      if (res.failed.length) tapFailed(); else tapSaved();
    } catch (e) {
      setError(String(e?.message || e));
      tapFailed();
    }
    setSending(false);
  }

  const failedEmails = (result?.failed || []).map(f => f.email);
  const names = Object.keys(groups || {});
  const onCount = Object.keys(details).length;

  return (
    <div className="modal-overlay" onClick={close}>
      <div className="modal sheet sf pl-sheet" onClick={e => e.stopPropagation()} role="dialog" aria-label="Email prayer list">
        <div className="modal-grab" />
        <div className="modal-head">
          <h2>Email prayer <em>list</em></h2>
          <button className="modal-x" onClick={close} disabled={sending} aria-label="Close"><Icon d={P.close} size={20} /></button>
        </div>

        {!result && !sending && (
          <div className="gf-steps">
            {STEPS.map((label, i) => (
              <button key={label} type="button" className={`gf-step ${step === i ? 'active' : ''} ${step > i ? 'done' : ''}`}
                onClick={() => setStep(i)} aria-current={step === i ? 'step' : undefined}>
                <span className="gf-step-num">{step > i ? <Icon d={P.check} size={13} /> : i + 1}</span>
                <span>{label}</span>
              </button>
            ))}
          </div>
        )}

        {/* Keyed by what is showing, so each card comes in fresh. */}
        <div className="modal-body" key={result ? 'done' : sending ? 'sending' : step}>
          {result ? (
            <div className={`pl-done${failedEmails.length ? ' warn' : ''}`}>
              <div className="pl-done-ic"><Icon d={failedEmails.length ? P.shield : P.check} size={26} /></div>
              <p className="pl-done-title">{result.sent ? `Sent to ${result.sent} ${result.sent === 1 ? 'person' : 'people'}` : 'Nothing was sent'}</p>
              {failedEmails.length > 0 && (<>
                <p className="pl-done-sub">These did not go out: {failedEmails.join(', ')}</p>
                <p className="pl-done-sub">{result.failed[0].error}</p>
              </>)}
            </div>
          ) : sending ? (
            <div className="pl-sending">
              <p className="pl-sending-title">Sending {Math.min((progress?.done || 0) + 1, progress?.total || 1)} of {progress?.total || 0}…</p>
              <div className="pl-bar"><span style={{ width: `${progress?.total ? (progress.done / progress.total) * 100 : 0}%` }} /></div>
              <p className="pl-done-sub">Keep this open until it finishes.</p>
            </div>
          ) : step === 0 ? (<>
            <p className="gf-q">Who are we praying for?</p>
            <p className="sf-note">
              Everyone on the Care List. Each line says they need prayer; turn on Details to say what for.
            </p>
            {people.length === 0 ? (
              <p className="pl-empty">Nobody is on the Care List right now.</p>
            ) : (
              <div className="pl-list">
                {people.map(p => {
                  const on = details[p.id] !== undefined;
                  return (
                    <div key={p.id} className={`pl-row${on ? ' on' : ''}`}>
                      <div className="pl-row-top">
                        <span className="pl-name">{p.name}{p.category && <em>{p.category}</em>}</span>
                        <label className="sf-toggle pl-switch">
                          <span className="pl-switch-label">Details</span>
                          <input type="checkbox" checked={on} onChange={e => setDetail(p, e.target.checked)}
                            aria-label={`Say what ${p.name} needs prayer for`} />
                          <span className="sf-toggle-track" aria-hidden="true"><span /></span>
                        </label>
                      </div>
                      {on ? (<>
                        <input className="pl-line-input" value={details[p.id]} maxLength={220} autoFocus
                          disabled={!!writing[p.id]} placeholder={writing[p.id] ? 'Summarizing their care note…' : ''}
                          onChange={e => setDetails(d => ({ ...d, [p.id]: e.target.value }))}
                          aria-label={`What the list says about ${p.name}`} />
                        {why[p.id] && <p className="pl-why">Started from their care type — {why[p.id]}</p>}
                      </>) : (
                        <p className="pl-line">{prayerDefault(p)}</p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </>) : (<>
            <p className="gf-q">Who gets it?</p>
            {groups === null ? (
              <p className="pl-empty">Loading lists…</p>
            ) : missing || !names.length ? (
              <p className="pl-empty">No email lists yet. Add one in Settings, under Email Groups.</p>
            ) : (
              <div className="pl-groups" role="radiogroup" aria-label="Email list">
                {names.map(n => (
                  <button key={n} type="button" role="radio" aria-checked={group === n}
                    className={`pl-group${group === n ? ' on' : ''}`} onClick={() => { tapSelect(); setGroup(n); }}>
                    {n}<span>{(groups[n] || []).length}</span>
                  </button>
                ))}
              </div>
            )}
            {group && (
              <p className="sf-note">
                {recipients.length
                  ? recipients.map(r => r.name || r.email).join(', ')
                  : `Nobody on ${group} has an email address yet.`}
              </p>
            )}

            <p className="gf-q">What they’ll get</p>
            <div className="pl-preview">
              <p className="pl-preview-subject">{subject}</p>
              <p className="pl-preview-lede">Please keep these in your prayers:</p>
              <ul>{lines.map((l, i) => <li key={people[i]?.id || i}>{l}</li>)}</ul>
            </div>
          </>)}

          {error && <p className="modal-error">{error}</p>}
        </div>

        <div className="modal-foot">
          {result ? (<>
            {failedEmails.length > 0 && <button className="btn-ghost" onClick={() => send(failedEmails)}>Try those again</button>}
            <button className="btn-primary" onClick={close}>Done</button>
          </>) : step === 0 ? (<>
            <span className="pl-foot-note">{onCount ? `${onCount} with details` : ''}</span>
            <button className="btn-ghost" onClick={close} disabled={sending}>Cancel</button>
            <button className="btn-primary" onClick={() => setStep(1)} disabled={!people.length || busy}>
              {busy ? 'Summarizing…' : 'Next'}
            </button>
          </>) : (<>
            <button className="btn-ghost" onClick={() => setStep(0)} disabled={sending}>Back</button>
            <button className="btn-primary" onClick={() => send()} disabled={sending || !recipients.length || !people.length}>
              <Icon d={P.send} size={16} />
              {sending ? 'Sending…' : recipients.length ? `Send to ${recipients.length} ${recipients.length === 1 ? 'person' : 'people'}` : 'Send'}
            </button>
          </>)}
        </div>
      </div>
    </div>
  );
}
