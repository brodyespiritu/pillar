import { useState, useEffect, useLayoutEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { P, Icon } from '../../lib/icons';
import { useAuth } from '../../context/AuthContext';
import { isProspect } from '../../lib/guests';
import {
  assembleMessage, getLastMassTexts, sendProspectSms,
  saveSession, loadSession, clearSession,
} from '../../lib/sms';
import { useMaintenance, maintenanceLabel } from '../../lib/maintenance';
import '../care/Modal.css';
import '../sms/Sms.css';
import './Guests.css';

/*
 * Text prospects (user, 2026-10-21: "make sure the texting prospects looks just
 * like the sms page but in a card format"): the Texting page's conversation in
 * a card — its question in the middle, the round white box with the blue arrow,
 * the grey choices under it, the texts as blue bubbles and Pillar's answer on
 * the left with the dots while they go out. The steps are the same as before:
 * the message everyone gets, a line of their own above and below it for each
 * person, a look at every text, then Send.
 *
 * `embedded`, it is New text in the Guest List's texting window, beside the
 * conversations (user, 2026-10-21: "Combine view conversations and start a
 * text onto one just like sms"): no card or close of its own — the window has
 * those — and its ref's attemptClose() asks before leaving part way.
 */
const peopleWord = n => (n === 1 ? '1 person' : `${n} people`);
const initialsOf = n => String(n || '').replace(/[^A-Za-z\s]/g, ' ').trim().split(/\s+/).filter(Boolean)
  .map(w => w[0]).slice(0, 2).join('').toUpperCase() || '?';

export default function TextProspectsModal({ guests, onClose, embedded = false, ref }) {
  const { user } = useAuth();
  /* Scheduled texting maintenance locks the final Send. Writing and personalising
     still work — the session is saved, so the texts can go once the window closes. */
  const paused = useMaintenance();

  const prospects = useMemo(() => guests.filter(isProspect), [guests]);
  const withPhone = useMemo(() => prospects.filter(p => p.phone?.trim()), [prospects]);
  const noPhone   = useMemo(() => prospects.filter(p => !p.phone?.trim()), [prospects]);

  const [phase, setPhase]     = useState('compose'); // compose|personalize|review|sending|done
  const [shared, setShared]   = useState('');
  const [selected, setSelected] = useState(() => new Set(withPhone.map(p => p.id)));
  const [drafts, setDrafts]   = useState({});        // { id: { note, closing } }
  const [pIndex, setPIndex]   = useState(0);
  const [results, setResults] = useState(null);
  const [lastTexts, setLastTexts] = useState({});
  const [resumePrompt, setResumePrompt] = useState(false);
  const [exitPrompt, setExitPrompt] = useState(false);
  const [showWho, setShowWho] = useState(false);     // the list of who gets it, in place of the question
  const feedRef = useRef(null);

  // resume prior session?
  useEffect(() => {
    const s = loadSession();
    if (s && s.shared) setResumePrompt(s);
  }, []);

  function doResume(s) {
    setShared(s.shared || '');
    setSelected(new Set(s.selected || []));
    setDrafts(s.drafts || {});
    setPhase(s.phase || 'compose');
    setPIndex(s.pIndex || 0);
    setResumePrompt(false);
  }
  function discardResume() { clearSession(); setResumePrompt(false); }

  // persist as we go
  useEffect(() => {
    if (phase === 'compose' && !shared) return;
    if (phase === 'done') return;
    saveSession({ phase, shared, selected: [...selected], drafts, pIndex });
  }, [phase, shared, selected, drafts, pIndex]);

  const recipients = useMemo(() => withPhone.filter(p => selected.has(p.id)), [withPhone, selected]);

  const toggle = id => setSelected(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const selectAll   = () => setSelected(new Set(withPhone.map(p => p.id)));
  const deselectAll = () => setSelected(new Set());
  const setDraft = (id, k, v) => setDrafts(d => ({ ...d, [id]: { ...d[id], [k]: v } }));

  function attemptClose() {
    if ((phase === 'compose' && !shared) || phase === 'done') { onClose(); return; }
    setExitPrompt(true);
  }
  useImperativeHandle(ref, () => ({ attemptClose }));

  /* Done: a card closes; in the texting window it is ready for the next text. */
  function finish() {
    clearSession();
    if (!embedded) { onClose(); return; }
    setPhase('compose'); setShared(''); setDrafts({}); setPIndex(0); setResults(null);
    setSelected(new Set(withPhone.map(p => p.id)));
  }

  async function goPersonalize() {
    const nums = recipients.map(r => r.phone.trim());
    setLastTexts(await getLastMassTexts(nums));
    setPIndex(0);
    setPhase('personalize');
  }

  async function fireSend() {
    if (paused) return;
    setPhase('sending');
    const messages = recipients.map(r => ({
      to_number: r.phone.trim(),
      to_name: r.full_name,
      body: assembleMessage(drafts[r.id]?.note, shared, drafts[r.id]?.closing),
    }));
    const res = await sendProspectSms(messages, undefined, undefined, undefined, 'guests');   // the Guest List's own
    setResults(res);
    setPhase('done');
  }

  const cur = recipients[pIndex];
  const prev = recipients[pIndex - 1];
  const last = cur ? lastTexts[cur.phone?.trim()] : null;
  const atLast = pIndex >= recipients.length - 1;

  /* The conversation keeps its newest part in view, as the Texting page does. */
  useEffect(() => {
    const el = feedRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [phase, pIndex, results]);

  /* The blue arrow does what comes next: on to the lines for each person, the
     next person, the review, and last of all Send. */
  function next() {
    if (phase === 'compose') { setShowWho(false); goPersonalize(); }
    else if (phase === 'personalize') { if (atLast) setPhase('review'); else setPIndex(i => i + 1); }
    else if (phase === 'review') fireSend();
  }
  function back() {
    if (phase === 'personalize') { if (pIndex === 0) setPhase('compose'); else setPIndex(i => i - 1); }
    else if (phase === 'review') { setPIndex(recipients.length - 1); setPhase('personalize'); }
  }
  const canNext = phase === 'compose' ? !!shared.trim() && recipients.length > 0
    : phase === 'review' ? !paused && recipients.length > 0
    : phase === 'personalize';
  const nextLabel = phase === 'compose' ? 'Next: a line for each person'
    : phase === 'personalize' ? (atLast ? 'Look over the texts' : `Next: ${recipients[pIndex + 1]?.full_name}`)
    : `Send ${recipients.length} text${recipients.length === 1 ? '' : 's'}`;

  const texts = recipients.map(r => (
    <div key={r.id} className="sms-turn">
      <div className="sms-out">
        <div className="sms-out-bubble">{assembleMessage(drafts[r.id]?.note, shared, drafts[r.id]?.closing)}</div>
        <p className="sms-turn-meta">To {r.full_name}</p>
      </div>
    </div>
  ));
  const missed = results ? [
    ...(results.failed || []).map(f => ({ name: f.to_name, why: f.error })),
    ...(results.skipped || []).map(x => ({ name: x.to_name, why: x.reason })),
  ] : [];

  const body = (<>
        {/* ── The conversation ── */}
        <div className="sms-feed txc-feed" ref={feedRef} aria-live="polite">
          {phase === 'compose' && (showWho ? (
            <div className="txc-who">
              <div className="txc-who-head">
                <span>Who gets it <em>{recipients.length} of {withPhone.length}</em></span>
                <span>
                  <button type="button" onClick={selectAll}>Everyone</button>
                  <button type="button" onClick={deselectAll}>No one</button>
                </span>
              </div>
              <div className="txc-who-list">
                {withPhone.map(p => (
                  <label key={p.id} className="txc-who-row">
                    <input type="checkbox" checked={selected.has(p.id)} onChange={() => toggle(p.id)} />
                    <span className="txc-av">{initialsOf(p.full_name)}</span>
                    <span className="txc-who-name">{p.full_name}</span>
                    <span className="txc-who-phone">{p.phone}</span>
                  </label>
                ))}
                {withPhone.length === 0 && <p className="txc-who-note">No prospects have a phone number on file.</p>}
              </div>
              {noPhone.length > 0 && (
                <p className="txc-who-note">Left out, with no phone on file: {noPhone.map(p => p.full_name).join(', ')}.</p>
              )}
            </div>
          ) : resumePrompt ? (
            <div className="sms-thread">
              <div className="sms-in">
                <span className="sms-in-ava" aria-hidden="true"><Icon d={P.sms} size={16} /></span>
                <div className="sms-in-col">
                  <div className="sms-in-bubble">
                    <span className="sms-in-head">You have a draft from earlier.</span>
                    <span className="txc-quote">{resumePrompt.shared}</span>
                  </div>
                  <div className="txc-acts">
                    <button type="button" className="txc-act primary" onClick={() => doResume(resumePrompt)}>Pick up where you left off</button>
                    <button type="button" className="txc-act" onClick={discardResume}>Start over</button>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="sms-chat-start">
              <h1 className="sms-chat-title">What should we send the prospects?</h1>
            </div>
          ))}

          {phase === 'personalize' && cur && (
            <div className="sms-thread">
              {last?.body && (
                <div className="sms-turn">
                  <div className="sms-out txc-past">
                    <div className="sms-out-bubble">{last.body}</div>
                    <p className="sms-turn-meta">The last text {cur.full_name} got from us</p>
                  </div>
                </div>
              )}
              <div className="sms-turn">
                <div className="sms-out">
                  <div className="sms-out-bubble" key={cur.id}>{assembleMessage(drafts[cur.id]?.note, shared, drafts[cur.id]?.closing)}</div>
                  <p className="sms-turn-meta">To {cur.full_name} · {pIndex + 1} of {recipients.length}</p>
                </div>
              </div>
            </div>
          )}

          {(phase === 'review' || phase === 'sending' || phase === 'done') && (
            <div className="sms-thread">
              {texts}
              {phase === 'sending' && (
                <div className="sms-in">
                  <span className="sms-in-ava" aria-hidden="true"><Icon d={P.sms} size={16} /></span>
                  <div className="sms-in-col">
                    <div className="sms-in-bubble typing"><span className="sms-dots" aria-hidden="true"><i /><i /><i /></span></div>
                    <p className="sms-turn-meta">Sending to {peopleWord(recipients.length)}</p>
                  </div>
                </div>
              )}
              {phase === 'done' && results && (
                <div className="sms-in">
                  <span className="sms-in-ava" aria-hidden="true"><Icon d={P.sms} size={16} /></span>
                  <div className="sms-in-col">
                    <div className={`sms-in-bubble ${!results.sent ? 'failed' : missed.length ? 'partial' : 'sent'}`}>
                      {results.sent
                        ? <span className="sms-in-head"><Icon d={P.check} size={16} />Sent to {peopleWord(results.sent)}.</span>
                        : <span className="sms-in-head"><Icon d={P.shield} size={16} />Nothing was sent.</span>}
                      {/* Who did not get one, and why — refused (opted out, not a mobile) or skipped (a landline, the same phone twice). */}
                      {missed.map((f, i) => <span key={i}><b>{f.name}</b>: {f.why}</span>)}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* ── The box, and the choices under it ── */}
        <div className="sms-chat-dock txc-dock">
          <div className="sms-chat-col">
            {phase === 'compose' && (<>
              <div className="sms-chat-box">
                <div className="sms-chat-row">
                  <div className="sms-chat-field">
                    <AutoText className="sms-chat-input txc-input" value={shared} onChange={setShared}
                      placeholder="Text the prospects" ariaLabel="The message everyone gets" />
                  </div>
                  <button type="button" className="sms-chat-send" onClick={next} disabled={!canNext}
                    aria-label={nextLabel} title={nextLabel}>
                    <Icon d={P.arrowRight} size={20} />
                  </button>
                </div>
              </div>
              <div className="sms-opts">
                <button type="button" className={`pill sms-opt${showWho ? ' open' : ''}`} onClick={() => setShowWho(w => !w)}>
                  <Icon d={P.users} size={18} /><span className="pill-prefix">Send to</span> Prospects
                  <em>{peopleWord(recipients.length)}</em>
                </button>
                <p className="txc-hint">Everyone gets this. Next, add a line of their own above and below it.</p>
              </div>
            </>)}

            {phase === 'personalize' && cur && (<>
              <div className="sms-chat-box replying txc-box">
                <AutoText className="sms-chat-input txc-line" value={drafts[cur.id]?.note || ''}
                  onChange={v => setDraft(cur.id, 'note', v)} autoFocus key={`n${cur.id}`}
                  placeholder={`A line to start, like “Hey ${cur.full_name.split(/[\s,+]/)[0]}, great meeting you Sunday!”`}
                  ariaLabel={`Personal note for ${cur.full_name}`} />
                <div className="sms-chat-quote">
                  <span className="sms-chat-quote-text">
                    <b>Everyone gets</b>
                    <span>{shared}</span>
                  </span>
                </div>
                <div className="sms-chat-row">
                  <div className="sms-chat-field">
                    <AutoText className="sms-chat-input txc-line" value={drafts[cur.id]?.closing || ''}
                      onChange={v => setDraft(cur.id, 'closing', v)} key={`c${cur.id}`}
                      placeholder="A line to end, like “Looking forward to seeing you! — Pastor”"
                      ariaLabel={`Closing for ${cur.full_name}`} />
                  </div>
                  <button type="button" className="sms-chat-send" onClick={next} aria-label={nextLabel} title={nextLabel}>
                    <Icon d={P.arrowRight} size={20} />
                  </button>
                </div>
              </div>
              <div className="sms-opts">
                <button type="button" className="pill sms-opt" onClick={back}>
                  <Icon d={P.chevL} size={18} />{pIndex === 0 ? 'Back to the message' : `Back to ${prev.full_name}`}
                </button>
                {prev && (
                  <button type="button" className="pill sms-opt" onClick={() => {
                    setDrafts(d => ({ ...d, [cur.id]: { note: d[prev.id]?.note || '', closing: d[prev.id]?.closing || '' } }));
                  }}>
                    <Icon d={P.doc} size={18} />Use the same lines as {prev.full_name}
                  </button>
                )}
              </div>
            </>)}

            {phase === 'review' && (<>
              <div className={`sms-chat-box${paused ? ' paused' : ''}`}>
                <div className="sms-chat-row">
                  <p className="txc-ready">
                    {paused ? maintenanceLabel(paused) : `${recipients.length} text${recipients.length === 1 ? '' : 's'} ready to send`}
                  </p>
                  <button type="button" className="sms-chat-send" onClick={next} disabled={!canNext}
                    aria-label={nextLabel} title={nextLabel}>
                    <Icon d={P.arrowUpward} size={20} />
                  </button>
                </div>
              </div>
              <div className="sms-opts">
                <button type="button" className="pill sms-opt" onClick={back}>
                  <Icon d={P.chevL} size={18} />Back to {recipients[recipients.length - 1]?.full_name}
                </button>
              </div>
            </>)}

            {phase === 'done' && (
              <button type="button" className="txc-done" onClick={finish}>Done</button>
            )}
          </div>
        </div>

        {/* Leaving part way: keep it for later, or let it go. */}
        {exitPrompt && (
          <div className="tx-confirm">
            <div className="tx-confirm-box">
              <p className="tx-confirm-title">Save and exit?</p>
              <p className="tx-confirm-sub">Your progress is saved for 24 hours — resume anytime.</p>
              <div className="tx-confirm-actions">
                <button className="txc-act" onClick={() => { clearSession(); onClose(); }}>Discard</button>
                <button className="txc-act" onClick={() => setExitPrompt(false)}>Keep editing</button>
                <button className="txc-act primary" onClick={onClose}>Save & exit</button>
              </div>
            </div>
          </div>
        )}
  </>);

  if (embedded) {
    return (
      <div className="txc embedded" role="region" aria-label="New text to the prospects">
        <header className="cv-conv-head">
          <span className="cv-ava sm"><Icon d={P.users} size={16} /></span>
          <div className="cv-conv-headinfo">
            <span className="cv-conv-name">New text</span>
            <span className="cv-conv-num">To the prospects · {peopleWord(recipients.length)}</span>
          </div>
        </header>
        {body}
      </div>
    );
  }

  return (
    <div className="modal-overlay txc-overlay" onClick={attemptClose}>
      <div className="txc" onClick={e => e.stopPropagation()} role="dialog" aria-label="Text prospects">
        <div className="txc-top">
          <span className="txc-label">Text prospects</span>
          <button type="button" className="txc-x" onClick={attemptClose} aria-label="Close"><Icon d={P.close} size={20} /></button>
        </div>
        {body}
      </div>
    </div>
  );
}

/* A box that grows with what is typed, up to the Texting page's limit. */
function AutoText({ value, onChange, className, placeholder, ariaLabel, autoFocus }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 260)}px`;
  }, [value]);
  return (
    <textarea ref={ref} rows={1} className={className} value={value} placeholder={placeholder}
      aria-label={ariaLabel} autoFocus={autoFocus} onChange={e => onChange(e.target.value)} />
  );
}
