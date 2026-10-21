import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { P, Icon } from '../../lib/icons';
import { fetchThreads, guestThreads, sendText, markRead, normPhone, formatPhone, sepLabel } from '../../lib/conversations';
import { useMaintenance, maintenanceLabel } from '../../lib/maintenance';
import TextProspectsModal from './TextProspectsModal';
import '../sms/Sms.css';
import './conversations.css';

/*
 * The Guest List's texting, in one window the way the Texting page is (user,
 * 2026-10-21: "Combine view conversations and start a text onto one just like
 * sms"): down the left, New text and Text one guest, then the conversations;
 * beside them whichever is open. It opens on New text. New text stays mounted
 * while a conversation is open, so a text half written is still there.
 *
 * Only the Guest List's own texts and the replies to them are here, never the
 * Texting page's (user, 2026-10-21) — lib/conversations guestThreads.
 */
const initials = n => (n || '#').trim().split(/\s+/).map(w => w[0]).filter(Boolean).slice(0, 2).join('').toUpperCase() || '#';

export default function ConversationsModal({ guests = [], onClose }) {
  const [threads, setThreads] = useState([]);
  const [missing, setMissing] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [mode, setMode] = useState('new');      // new | pick | thread
  const [activeKey, setActiveKey] = useState(null);
  const composerRef = useRef(null);
  const [draft, setDraft] = useState(null);   // transient thread for a brand-new message
  const [search, setSearch] = useState('');
  const [compose, setCompose] = useState('');
  /* The box grows with the message, as the Texting page's does. */
  const composeRef = useRef(null);
  useLayoutEffect(() => {
    const el = composeRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [compose]);
  const [sending, setSending] = useState(false);
  const [sendErr, setSendErr] = useState('');
  /* Scheduled texting maintenance greys out the reply box. */
  const paused = useMaintenance();
  const [guestSearch, setGuestSearch] = useState('');
  const scrollRef = useRef(null);

  const guestByPhone = useMemo(() => {
    const m = {};
    for (const g of guests) if (g.phone?.trim()) m[normPhone(g.phone)] = g;
    return m;
  }, [guests]);

  const displayName = t => t.name || guestByPhone[t.key]?.full_name || formatPhone(t.number);

  async function refresh() {
    const { rows, missing } = await fetchThreads();
    setThreads(guestThreads(rows)); setMissing(missing); setLoaded(true);
  }
  useEffect(() => { refresh(); }, []);
  useEffect(() => {
    const id = setInterval(refresh, 12000);   // live-ish: pick up replies
    return () => clearInterval(id);
  }, []);

  /* Closing while New text is open lets it ask first, if a text is part way.
     From a conversation it just closes — the text is kept for 24 hours. */
  function requestClose() {
    if (mode === 'new' && composerRef.current) composerRef.current.attemptClose();
    else onClose();
  }
  const closeRef = useRef(requestClose);
  closeRef.current = requestClose;

  // Full screen leaves no backdrop to click past, so Escape is the way out.
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') closeRef.current(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Conversations list = threads where the person replied (per the feature spec).
  const listed = useMemo(() => {
    let rows = threads.filter(t => t.hasInbound);
    if (search.trim()) {
      const q = search.toLowerCase();
      rows = rows.filter(t => [displayName(t), t.number, t.lastBody].filter(Boolean).some(v => v.toLowerCase().includes(q)));
    }
    return rows;
  }, [threads, search, guestByPhone]);

  // Resolve the active thread (a real one, or the transient draft).
  const active = useMemo(() => {
    const real = threads.find(t => t.key === activeKey);
    if (real) return real;
    if (draft && draft.key === activeKey) return draft;
    return null;
  }, [threads, draft, activeKey]);

  // Mark inbound read + scroll to bottom when the active thread updates.
  useEffect(() => {
    if (active?.unreadIds?.length) markRead(active.unreadIds).then(refresh);
  }, [active?.key, active?.messages?.length]); // eslint-disable-line
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [active?.key, active?.messages?.length]);

  function openThread(key) { setMode('thread'); setActiveKey(key); }
  function startWith(guest) {
    const key = normPhone(guest.phone);
    setDraft({ key, number: guest.phone, name: guest.full_name, messages: [], unreadIds: [] });
    setActiveKey(key); setMode('thread'); setGuestSearch('');
  }
  function newText() { setMode('new'); setActiveKey(null); }
  function pickGuest() { setMode('pick'); setActiveKey(null); }

  async function send() {
    const text = compose.trim();
    if (paused || !text || !active || sending) return;
    setSending(true);
    setSendErr('');
    /* The result was ignored, so a reply that never went still cleared the box
       and looked sent. Only a delivered one clears it; otherwise the text stays
       and the reason is shown. */
    const res = await sendText({ number: active.number, name: active.name || displayName(active), body: text, status: 'Reply', source: 'guests' });
    if (res?.sent) setCompose('');
    else setSendErr(res?.failed?.[0]?.error || 'That message did not send.');
    await refresh();
    setSending(false);
  }

  const pickList = useMemo(() => {
    const q = guestSearch.trim().toLowerCase();
    return guests
      .filter(g => g.phone?.trim())
      .filter(g => !q || [g.full_name, g.phone].filter(Boolean).some(v => v.toLowerCase().includes(q)))
      .slice(0, 40);
  }, [guests, guestSearch]);

  return (
    <div className="cv-overlay" onClick={requestClose}>
      <div className="cv-modal" onClick={e => e.stopPropagation()}>
        {/* ── Sidebar ── */}
        <aside className="cv-side">
          <div className="cv-side-head">
            <h2>Text <em>guests</em></h2>
          </div>
          <nav className="sms-side-nav cv-nav" aria-label="Texting">
            <button type="button" className={`sms-side-item ${mode === 'new' ? 'on' : ''}`}
              aria-current={mode === 'new' ? 'page' : undefined} onClick={newText}>
              <Icon d={P.edit} size={18} />New text
            </button>
            <button type="button" className={`sms-side-item ${mode === 'pick' ? 'on' : ''}`}
              aria-current={mode === 'pick' ? 'page' : undefined} onClick={pickGuest}>
              <Icon d={P.person} size={18} />Text one guest
            </button>
          </nav>
          <p className="sms-hist-h cv-list-h" id="cv-list-h">Conversations</p>
          <div className="cv-search">
            <Icon d={P.search} size={15} />
            <input placeholder="Search" value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          <div className="cv-list">
            {!loaded && <div className="cv-list-empty">Loading…</div>}
            {loaded && missing && <div className="cv-list-empty">Run sms-inbound-schema.sql to enable conversations.</div>}
            {loaded && !missing && listed.length === 0 && (
              <div className="cv-list-empty">No replies yet. When someone answers a text sent from here, they’ll show up here.</div>
            )}
            {listed.map(t => (
              <button key={t.key} className={`cv-thread ${mode === 'thread' && t.key === activeKey ? 'on' : ''}`} onClick={() => openThread(t.key)}>
                <span className="cv-ava">{initials(displayName(t))}</span>
                <span className="cv-thread-main">
                  <span className="cv-thread-top">
                    <span className="cv-thread-name">{displayName(t)}</span>
                    <span className="cv-thread-time">{new Date(t.lastAt).toLocaleDateString([], { month: 'numeric', day: 'numeric' })}</span>
                  </span>
                  <span className="cv-thread-prev">{t.lastDir === 'out' ? 'You: ' : ''}{t.lastBody}</span>
                </span>
                {t.unreadIds.length > 0 && <span className="cv-unread" />}
              </button>
            ))}
          </div>
        </aside>

        {/* ── Thread / compose ── */}
        <section className="cv-main">
          <button className="cv-close" onClick={requestClose} aria-label="Close"><Icon d={P.close} size={18} /></button>

          <div className="cv-pane" hidden={mode !== 'new'}>
            <TextProspectsModal embedded ref={composerRef} guests={guests} onClose={onClose} />
          </div>

          {mode === 'new' ? null : mode === 'pick' ? (
            <div className="cv-pick">
              <div className="cv-pick-head">Text one guest</div>
              <div className="cv-search cv-pick-search">
                <Icon d={P.search} size={15} />
                <input autoFocus placeholder="Search guests…" value={guestSearch} onChange={e => setGuestSearch(e.target.value)} />
              </div>
              <div className="cv-pick-list">
                {pickList.length === 0 && <div className="cv-list-empty">No guests with a phone number.</div>}
                {pickList.map(g => (
                  <button key={g.id} className="cv-pick-row" onClick={() => startWith(g)}>
                    <span className="cv-ava sm">{initials(g.full_name)}</span>
                    <span className="cv-pick-info">
                      <span className="cv-thread-name">{g.full_name}</span>
                      <span className="cv-thread-prev">{formatPhone(g.phone)}</span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ) : active ? (
            <>
              <header className="cv-conv-head">
                <span className="cv-ava sm">{initials(displayName(active))}</span>
                <div className="cv-conv-headinfo">
                  <span className="cv-conv-name">{displayName(active)}</span>
                  <span className="cv-conv-num">{formatPhone(active.number)}</span>
                </div>
              </header>

              <div className="cv-scroll" ref={scrollRef}>
                {active.messages.length === 0 && (
                  <div className="cv-thread-empty">Start of your conversation with {displayName(active)}.</div>
                )}
                {active.messages.map((m, i) => {
                  const prev = active.messages[i - 1];
                  const dir = m.direction || 'out';
                  const showSep = !prev || (new Date(m.created_at) - new Date(prev.created_at)) > 30 * 60 * 1000;
                  const failed = dir === 'out' && m.status === 'Failed';
                  return (
                    <div key={m.id || i}>
                      {showSep && <div className="cv-sep">{sepLabel(m.created_at)}</div>}
                      <div className={`cv-msg ${dir}`}>
                        <div className={`cv-bubble ${failed ? 'failed' : ''}`}>{m.body}</div>
                      </div>
                      {failed && <div className="cv-failed">Not delivered</div>}
                    </div>
                  );
                })}
              </div>

              {/* The Texting page's box: one white pill, the round blue Send inside it. */}
              <div className="cv-dock">
                <div className={`sms-chat-box ${paused ? 'paused' : ''}`}>
                  <div className="sms-chat-row">
                    <div className="sms-chat-field">
                      <textarea
                        ref={composeRef}
                        rows={1}
                        className="sms-chat-input cv-input"
                        placeholder={paused ? '' : `Text ${displayName(active)}`}
                        aria-label="Message"
                        value={compose}
                        disabled={!!paused}
                        onChange={e => { setCompose(e.target.value); setSendErr(''); }}
                        onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
                      />
                      {paused && <p className="sms-chat-paused" role="status">{maintenanceLabel(paused)}</p>}
                    </div>
                    <button type="button" className="sms-chat-send" onClick={send} disabled={!!paused || sending || !compose.trim()}
                      aria-label="Send" title="Send">
                      <Icon d={P.arrowUpward} size={20} />
                    </button>
                  </div>
                </div>
              </div>
              {sendErr && <p className="cv-send-err" role="alert">{sendErr}</p>}
            </>
          ) : (
            <div className="cv-placeholder">
              <div className="cv-placeholder-ic"><Icon d={P.chat} size={30} /></div>
              <p>Select a conversation</p>
              <span>Pick a conversation on the left, or start a new text.</span>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
