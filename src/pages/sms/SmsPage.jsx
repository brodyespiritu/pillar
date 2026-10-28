import { confirmDialog } from "../../lib/dialog";
import { useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Link, useLocation } from 'react-router-dom';
import TopNav from '../../components/TopNav';
import { P, Icon } from '../../lib/icons';
import { useAuth } from '../../context/AuthContext';
import {
  fetchContacts, addContact, addContacts, updateContact, deleteContact,
  fetchGroups, deleteGroup,
  fetchMemberships, setContactGroups, importFromPillar,
  sendBroadcast, smsSegments, fetchLandlines, fetchDeaconDirectory, planRecipients,
  targetSpec, reachedPhones, sendSummary, isDeaconsGroup, fetchPollAnswers,
  fetchLibrary, deleteLibraryItem, recordSend, saveToLibrary, createRsvpLink, fetchRsvpInfo,
  silentRecipients, REMINDER_TEXT, REMIND_STATUS,
  fetchScheduled, scheduleBroadcast, cancelScheduled,
} from '../../lib/broadcast';
import { fetchChurchMembers, initials } from '../../lib/members';
import { fetchGuests, isProspect } from '../../lib/guests';
import { fetchThreads, mergeMessage, sendText, markRead, setRsvp, normPhone, formatPhone, sepLabel } from '../../lib/conversations';
import { useSmsLive } from '../../lib/smsLive';
import { useTyping, typingLine } from '../../lib/smsTyping';
/* The conversation primitives — .cv-scroll, .cv-msg, .cv-bubble, .cv-compose,
   .cv-send, .cv-ava, .cv-placeholder — are shared with the Guests conversations
   modal. None of that file's shell selectors match this markup. */
import '../guests/conversations.css';
import { tallyReplies, parseHeadcount } from '../../lib/rsvp';
import { groupCampaigns } from '../../lib/campaigns';
import { buildHistory, sameText } from '../../lib/smsHistory';
import { buildDinnerSheets } from '../../lib/dinnerSheet';
import DocPreviewModal from '../../components/DocPreviewModal';
import { pollOptions, pollChoice } from '../../lib/poll';
import RsvpLink, { MenuEditor } from './RsvpLink';
import DeaconMessages from './DeaconMessages';
import Workflows from './Workflows';
import { countWaiting } from '../../lib/workflows';
import { SmsMeterBox, SmsCostLine } from './SmsMeter';
import { meterText, money } from '../../lib/smsMeter';
import { useWeekBudget, confirmBudget, budgetLabel } from '../../lib/smsBudget';
import { canSeeDeaconMessages } from '../../lib/deaconMessages';
import PillMenu from './PillMenu';
import { splitByHours, windowOpen, WINDOW_LABEL } from '../../lib/quietHours';
import { REPEATS, repeatSummary } from '../../lib/recurrence';
import { NEW_GROUP, DISCLOSURE_DEFAULT, STOP_LINE, withStopLine, clearApproved } from '../../lib/consent';
import { useMaintenance, maintenanceLabel } from '../../lib/maintenance';
import '../care/Modal.css';
import '../admin/Admin.css';
import { useIsMobile } from '../../lib/useIsMobile';
import SmsMobile from './SmsMobile';
import './Sms.css';

/* Dinner is the one that changes behaviour: its replies are tallied. */
const MESSAGE_TYPES = [
  { key: 'Dinner',  label: 'Dinner invitation', icon: P.meal,  hint: 'Count the replies into a headcount' },
  /* A poll takes its options from the message text — "[1] Immediately" — so the
     wording people read and the answers we accept can never drift apart. */
  { key: 'Poll',    label: 'Poll',            icon: P.check, hint: 'Numbered options; replies record a choice' },
  { key: 'General', label: 'General message', icon: P.sms,   hint: 'An ordinary message' },
];

/*
 * The sections, listed down the sidebar under New text the way a chat app
 * lists its places under New chat. Broadcast is the conversation itself,
 * reached by New text and the history; Responses is not listed — a past send
 * opens it, with that send's replies, from its "Answer in Responses" button.
 */
const SECTIONS = [
  { key: 'library',  name: 'Library',  icon: P.book },
  { key: 'contacts', name: 'Contacts', icon: P.person },
  { key: 'groups',   name: 'Groups',   icon: P.users },
  /* If/then texts drafted for staff to send (Workflows.jsx). */
  { key: 'workflow', name: 'Workflow', icon: P.repeat },
];

/* Tabs that fill the window rather than sitting in a column of text. */
const PANE_TABS = ['responses', 'deacons'];

/*
 * What the page last loaded, kept for the session — in memory only — so that
 * coming back to Texting shows the Recents and the rest at once while a fresh
 * load runs behind them. Keyed by who is signed in, so it is never shown to
 * anyone else on the same computer.
 */
let lastLoad = { owner: null };
const RECENTS = 8;
const remembered = (owner, key, fallback) => (owner && lastLoad.owner === owner && key in lastLoad ? lastLoad[key] : fallback);

export default function SmsPage() {
  const { user, profile } = useAuth();
  const owner = user?.id || null;
  const isMobile = useIsMobile();
  /* The Groups page opens straight on a tab here: Contacts, to put people in a group. */
  const { state: arrived } = useLocation();
  const [tab, setTab] = useState(SECTIONS.some(s => s.key === arrived?.tab) ? arrived.tab : 'broadcast');
  /* Care alerts are only readable by staff with Cares access — the same rule
     the database enforces (supabase/sms-deacon-visibility.sql). */
  const seeDeacons = canSeeDeaconMessages(profile);
  const sections = useMemo(
    () => (seeDeacons ? [...SECTIONS, { key: 'deacons', name: 'Deacons', icon: P.shield }] : SECTIONS),
    [seeDeacons],
  );
  const [contacts, setContacts] = useState(() => remembered(owner, 'contacts', { rows: [], missing: false }));
  const [threads, setThreads] = useState(() => remembered(owner, 'threads', { rows: [], missing: false }));
  /* The message log comes last; until it does, nobody can be counted as not having answered. */
  const [threadsReady, setThreadsReady] = useState(() => remembered(owner, 'threads', null) !== null);
  const [groups, setGroups] = useState(() => remembered(owner, 'groups', { rows: [], missing: false }));
  const [members, setMembers] = useState(() => remembered(owner, 'members', [])); // group memberships
  const [library, setLibrary] = useState(() => remembered(owner, 'library', { rows: [], missing: false }));
  const [libraryLoaded, setLibraryLoaded] = useState(() => remembered(owner, 'library', null) !== null);
  const [scheduled, setScheduled] = useState(() => remembered(owner, 'scheduled', { rows: [], missing: false }));
  const [draft, setDraft] = useState({ body: '', n: 0 }); // n bumps to remount compose
  /* Who a send can actually reach: numbers Telnyx refuses as landlines, and the
     directory's deacons, which a Deacons-group text is limited to. */
  const [landlines, setLandlines] = useState(() => remembered(owner, 'landlines', new Set()));
  const [deacons, setDeacons] = useState(() => remembered(owner, 'deacons', null));
  const [pollAnswers, setPollAnswers] = useState(() => remembered(owner, 'pollAnswers', []));
  /* The sends made this session, shown as a conversation on Broadcast, and
     which past send the history has open ('new' for none). Kept here rather
     than in the composer so a trip to another section, or picking a message
     from the Library, does not wipe them. */
  const [chat, setChat] = useState([]);
  const [view, setView] = useState('new');

  /*
   * Each list shows as soon as its own load is back. The Recents need only the
   * library — one quick read — so they no longer wait on the whole message log;
   * their reply counts fill in when it arrives.
   */
  async function load() {
    if (lastLoad.owner !== owner) lastLoad = { owner };
    const keep = (key, set) => v => { lastLoad[key] = v; set(v); };
    await Promise.all([
      fetchContacts().then(keep('contacts', setContacts)),
      fetchGroups().then(keep('groups', setGroups)),
      fetchMemberships().then(keep('members', setMembers)),
      fetchLibrary().then(keep('library', l => { setLibrary(l); setLibraryLoaded(true); })),
      fetchScheduled().then(keep('scheduled', setScheduled)),
      fetchThreads().then(keep('threads', th => { setThreads(th); setThreadsReady(true); })),
      fetchLandlines().then(keep('landlines', setLandlines)),
      fetchDeaconDirectory().then(keep('deacons', setDeacons)),
      fetchPollAnswers().then(keep('pollAnswers', setPollAnswers)),
    ]);
  }
  useEffect(() => { load(); }, []);

  /* Live (user, 2026-10-21: "make sure it updates in real time"): a text in or
     out is folded into its conversation as it happens, and the sent messages
     are read again when they change — no reload, no waiting for a refresh. */
  useSmsLive({
    onMessage: m => setThreads(t => {
      const next = { ...t, rows: mergeMessage(t.rows || [], m) };
      if (lastLoad.owner === owner) lastLoad.threads = next;
      return next;
    }),
    onLibrary: () => fetchLibrary().then(l => {
      if (lastLoad.owner === owner) lastLoad.library = l;
      setLibrary(l);
    }),
  });

  /* Drafts waiting on the Workflow section, for its badge. Kept current by the
     section while it is open; worked out once, after the rest, otherwise. */
  const [wfWaiting, setWfWaiting] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => { countWaiting().then(setWfWaiting).catch(() => {}); }, 1500);
    return () => clearTimeout(t);
  }, []);

  const useMessage = body => { setDraft(d => ({ body, n: d.n + 1 })); setView('new'); setTab('broadcast'); };

  const history = useMemo(
    () => buildHistory(threads.rows, library.rows, contacts.rows),
    [threads.rows, library.rows, contacts.rows],
  );
  /* The eight most recent (user, 2026-10-21: "only keep the previous 8 recent
     conversations"). Only the list is shorter — every send is still in the
     Library, and still opens. */
  const recents = history.slice(0, RECENTS);
  /* What this week's texts have cost, against the weekly budget (lib/smsBudget). */
  const week = useWeekBudget(threads.rows, scheduled.rows);

  const missing = contacts.missing && groups.missing;

  if (isMobile) {
    return (
      <SmsMobile
        owner={user?.id}
        contacts={contacts.rows}
        groups={groups.rows}
        members={members}
        threads={threads.rows}
        library={library.rows}
        landlines={landlines}
        deacons={deacons}
        pollAnswers={pollAnswers}
        week={week}
        reload={load}
      />
    );
  }

  /* A fresh conversation, the way a chat app's New chat is. A draft in the box
     is kept; only the thread above it is cleared. */
  const newText = () => { setTab('broadcast'); setView('new'); setChat([]); };
  const openPast = key => { setTab('broadcast'); setView(key); };
  const pane = PANE_TABS.includes(tab);

  return (
    <div className="sms-wrap sms-light chat">
      <TopNav />
      <main className="sms-scroll chat">
        {/*
          * A chat app's shape: the sidebar down the left — New text, the
          * sections, then the history of sends — and beside it whichever is
          * open. The page itself does not scroll; the sidebar and the open
          * section each scroll on their own, so the message box stays put.
          */}
        <div className="sms-chat-layout">
          <aside className="sms-hist" aria-label="Texting">
            <nav className="sms-side-nav" aria-label="Texting sections">
              <button type="button" className={`sms-side-item ${tab === 'broadcast' && view === 'new' ? 'on' : ''}`}
                onClick={newText} disabled={missing}>
                <Icon d={P.edit} size={18} />New text
              </button>
              {sections.map(s => (
                <button key={s.key} type="button" className={`sms-side-item ${tab === s.key ? 'on' : ''}`}
                  aria-current={tab === s.key ? 'page' : undefined} onClick={() => setTab(s.key)} disabled={missing}>
                  <Icon d={s.icon} size={18} />{s.name}
                  {s.key === 'workflow' && wfWaiting > 0 && (
                    <span className="sms-side-count" aria-label={`${wfWaiting} waiting`}>{wfWaiting}</span>
                  )}
                </button>
              ))}
            </nav>

            <p className="sms-hist-h" id="sms-hist-h">Recents</p>
            {recents.length === 0 ? (
              <p className="sms-hist-empty">
                {libraryLoaded ? 'Texts you send appear here, with their responses.' : 'Loading…'}
              </p>
            ) : (
              <ul className="sms-hist-list" aria-labelledby="sms-hist-h">
                {recents.map(h => {
                  const on = tab === 'broadcast' && view === h.key;
                  return (
                    <li key={h.key}>
                      <button type="button" className={`sms-hist-item ${on ? 'on' : ''}`}
                        aria-current={on ? 'true' : undefined} title={h.body} onClick={() => openPast(h.key)}>
                        <span className="sms-hist-label">{h.label}</span>
                        {h.replies.length > 0 && (
                          <span className="sms-hist-count"
                            aria-label={`${h.replies.length} ${h.replies.length === 1 ? 'response' : 'responses'}`}>
                            {h.replies.length}
                          </span>
                        )}
                        {h.unread > 0 && <span className="sms-hist-dot" aria-label={`${h.unread} unread`} />}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </aside>

          <section className="sms-chat-main">
            {missing ? (
              <div className="sms-section">
                <div className="sms-container">
                  <div className="adm-placeholder">
                    <div className="adm-placeholder-icon"><Icon d={P.sms} size={28} /></div>
                    <h2>Set up SMS</h2>
                    <p>Run <strong>supabase/sms-schema.sql</strong> and <strong>supabase/broadcast-schema.sql</strong> to enable contacts, groups, and congregation texting.</p>
                  </div>
                </div>
              </div>
            ) : tab === 'broadcast' ? (
              <Broadcast key={draft.n} owner={user?.id} initialBody={draft.body}
                         contacts={contacts.rows} groups={groups.rows} members={members}
                         landlines={landlines} deacons={deacons} reload={load}
                         threads={threads.rows} threadsReady={threadsReady} history={history} view={view} setView={setView}
                         thread={chat} setThread={setChat} onOpen={setTab} week={week} />
            ) : (
              <div className={`sms-section ${pane ? 'pane' : ''}`}>
                <div className={`sms-container ${pane ? 'pane' : ''}`}>
                  {tab === 'library'   && <Library library={library} scheduled={scheduled} onUse={useMessage} reload={load} />}
                  {tab === 'contacts'  && <Contacts owner={user?.id} contacts={contacts.rows} groups={groups.rows} members={members} reload={load} />}
                  {tab === 'groups'    && <Groups groups={groups.rows} members={members}
                                       contacts={contacts.rows} deacons={deacons} reload={load} />}
                  {tab === 'responses' && <Responses threads={threads} contacts={contacts.rows}
                    library={library.rows} pollAnswers={pollAnswers} reload={load} />}
                  {tab === 'deacons' && seeDeacons && <DeaconMessages deacons={deacons || []} />}
                  {tab === 'workflow' && <Workflows owner={user?.id} onSent={load} onWaiting={setWfWaiting} />}
                </div>
              </div>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}

/*
 * What this week's texts have cost against the budget (lib/smsBudget), last in
 * the list under the box. Amber from four-fifths of the way, red past it.
 */
function WeekBudget({ week }) {
  const state = week.total > week.budget ? 'over' : week.total >= week.budget * 0.8 ? 'near' : '';
  return (
    <span className={`sms-opt sms-budget ${state}`}
      title={`${money(week.spent)} sent since Sunday 7:00 AM${week.queued ? `, ${money(week.queued)} scheduled` : ''}`}>
      <Icon d={P.money} size={18} />This week<em>{money(week.total)} of {budgetLabel(week.budget)}</em>
    </span>
  );
}

/* ═══════════ Broadcast ═══════════ */
/*
 * A conversation with the congregation, laid out like a chat app: the history
 * of sends down the left, each with its responses, and on the right the
 * conversation with the message box pinned to the bottom and the choices that
 * shape a send — who it goes to, what kind of message, when — in a row under
 * it. Each message sent becomes a bubble, answered by a bubble that "types"
 * while the texts go out and then says how it went.
 *
 * Every rule of the old composer still holds: the same confirmation before
 * anything goes, the same recipient rules as the server, the live price, the
 * maintenance lock, the dinner link and the poll check.
 */
const wait = ms => new Promise(r => { setTimeout(r, ms); });
const peopleWord = n => `${Number(n || 0).toLocaleString('en-US')} ${n === 1 ? 'person' : 'people'}`;
const whenLabel = d => d.toLocaleString('en-US',
  { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
/* Long enough that the reply reads as an answer rather than a flicker, short
   enough not to keep anyone waiting; a real send that takes longer simply
   keeps the dots going until it is done. */
const TYPING_MS = 1400;

const firstNameOf = n => String(n || '').trim().split(/\s+/)[0] || 'Someone';

/*
 * When a response lands above it, the typing bubble glides down to its new
 * place rather than jumping there (user, 2026-10-21: "make sure the typing
 * bubble animates down if responses are actively coming in"): where it was is
 * remembered, and after each change it is drawn from there to where it is now.
 * It also brings itself into view as it appears.
 */
function useSlideDown(ref) {
  const was = useRef(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const now = el.offsetTop;
    const before = was.current;
    was.current = now;
    if (before === null) { el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); return; }
    if (now <= before || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    el.animate?.([{ transform: `translateY(${before - now}px)` }, { transform: 'translateY(0)' }],
      { duration: 340, easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)' });
  });
}

/* The same, in a one-to-one conversation (Responses), in its own bubbles. */
function CvTypingBubble({ names }) {
  const ref = useRef(null);
  useSlideDown(ref);
  return (
    <div className="cv-msg in sms-typing-cv" aria-live="polite" ref={ref}>
      <div className="cv-bubble sms-typing-bubble">
        <span>{typingLine(names)}</span>
        <span className="sms-dots" aria-hidden="true"><i /><i /><i /></span>
      </div>
    </div>
  );
}

/* Another staff member writing in this conversation: their name, then the
   three dots, in a bubble on the left under the latest response. */
function TypingBubble({ names }) {
  const ref = useRef(null);
  useSlideDown(ref);
  return (
    <div className="sms-in sms-typing" aria-live="polite" ref={ref}>
      <span className="sms-in-ava person" aria-hidden="true">{names[0].slice(0, 1).toUpperCase()}</span>
      <div className="sms-in-col">
        <div className="sms-in-bubble sms-typing-bubble">
          <span>{typingLine(names)}</span>
          <span className="sms-dots" aria-hidden="true"><i /><i /><i /></span>
        </div>
      </div>
    </div>
  );
}

function Broadcast({ owner, initialBody = '', contacts, groups, members, landlines, deacons, reload,
  threads = [], threadsReady = true, history = [], view = 'new', setView, thread = [], setThread, onOpen, week = null }) {
  /* view: 'new' is this session's conversation; anything else is the key of a
     past send picked from the history in the sidebar. */
  const [target, setTarget] = useState('all');   // 'all' | groupId
  const [body, setBody] = useState(initialBody);
  const [sending, setSending] = useState(false);
  const [scheduling, setScheduling] = useState(false);   // modal open
  const [sheets, setSheets] = useState(null);            // a dinner's printed sheets, open in the preview
  /* Who else is writing in this conversation (lib/smsTyping), and saying so
     for this person while the box has something in it. */
  const { profile } = useAuth();
  const me = useMemo(() => ({ id: owner, name: firstNameOf(profile?.name) }), [owner, profile?.name]);
  const { names: typists, typing, stopped } = useTyping(`send:${view}`, me);
  useEffect(() => { if (body.trim()) typing(); else stopped(); }, [body, typing, stopped]);

  /* Scheduled texting maintenance: the composer greys out, locks, and says until
     when. The send functions refuse during a window regardless — this is so
     nobody writes a whole message only to be told so when they press send. */
  const paused = useMaintenance();
  /* A Dinner send has its replies counted into a headcount on the Responses
     tab; everything else is just a message. */
  const [msgType, setMsgType] = useState('General');
  /* The shareable reservation link for this dinner, once someone asks for it.
     Asking opens the menu first — what is being served shows on the form. */
  const [link, setLink] = useState('');
  const [menu, setMenu] = useState(null);        // null until "Create link" is pressed
  const [linking, setLinking] = useState(false);
  const [linkErr, setLinkErr] = useState('');
  const field = useRef(null);
  const end = useRef(null);
  /* Answering one person from a past send: who and what, while the box is in
     reply mode; the answers on their way out, shown in place until the
     reload brings them back from the log; and the right-click menu on a reply. */
  const [replyTo, setReplyTo] = useState(null);
  /* Reminding who has not answered the latest dinner: the box holds the
     reminder, ready to edit, and keeps whatever draft was there to put back. */
  const [remindPlan, setRemindPlan] = useState(null);   // { who, held, covered, prompt, title, draft }
  const [pending, setPending] = useState([]);
  const [ctx, setCtx] = useState(null);         // the right-click menu: { x, y, reply }
  const ctxRef = useRef(null);

  /* Open the editor on whatever this dinner already has, not a blank slate. */
  async function openMenu() {
    setMenu(['']);
    const info = await fetchRsvpInfo(body);
    setMenu(info.menu.length ? info.menu : ['']);
  }

  async function saveLink() {
    if (linking) return;
    setLinking(true); setLinkErr('');
    const res = await createRsvpLink(owner, body, menu);
    setLinking(false);
    if (res.error) setLinkErr(res.error);
    else { setLink(res.url); setMenu(null); }
  }
  /* A different message is a different dinner — the old link is not its link. */
  useEffect(() => { setLink(''); setMenu(null); setLinkErr(''); }, [body, msgType]);

  /*
   * Who this reaches, by the same rules the server applies at the moment of
   * sending: nobody who texted STOP, nobody still waiting in New (unless this is
   * the New group), no landlines, one text per phone, and for the Deacons group
   * only numbers belonging to a deacon in the member directory.
   */
  const { list: recipients } = useMemo(
    () => planRecipients({ target, contacts, groups, members, landlines, deacons }),
    [target, contacts, groups, members, landlines, deacons],
  );

  /*
   * Reminding who has not answered the latest dinner invitation — offered
   * under the type when the type is Dinner. The same review sheet the
   * Responses tab used: the list and the wording first, family members who
   * already answered left out, texting hours kept, a confirmation before
   * anything goes.
   */
  const reminder = useDinnerReminder({ threads, paused, reload });
  const lastDinner = useMemo(
    () => history.filter(h => h.type === 'Dinner' && h.sentAt)
      .sort((a, b) => b.sentAt.localeCompare(a.sentAt))[0] || null,
    [history],
  );
  const waiting = useMemo(
    () => (lastDinner ? silentRecipients(lastDinner.body, threads).length : 0),
    [lastDinner, threads],
  );

  const targetLabel = target === 'all'
    ? 'All congregation'
    : (groups.find(g => g.id === target)?.name || 'Group');

  /* The price as it is typed: segments, people, and where the next one starts. */
  /* A reply goes to one person, a reminder to those who have not answered. */
  const people = replyTo ? 1 : remindPlan ? remindPlan.who.length : recipients.length;
  const meter = useMemo(() => meterText(body, people), [body, people]);
  const price = meter.segments && people ? money(meter.cost) : '';

  /* The box grows with the message, one line to a dozen, then scrolls. The
     marked-up backdrop is pinned to the textarea's box, so it follows. */
  useLayoutEffect(() => {
    const ta = field.current?.querySelector('textarea');
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, 260)}px`;
  }, [body, thread.length, replyTo]);

  const picked = view === 'new' ? null : history.find(h => h.key === view) || null;
  /* The dinner Export prints: the one open in the feed, or else — writing a
     dinner — the latest one sent (user, 2026-10-21: "For dinner texts, add an
     option under the typing bar that says, 'Export'"). */
  const exportDinner = picked ? (picked.type === 'Dinner' || picked.showTally ? picked : null)
    : msgType === 'Dinner' ? lastDinner : null;

  /* Who has not answered the dinner open in the feed, for its Remind button. */
  const pickedWaiting = useMemo(
    () => (picked?.type === 'Dinner' ? silentRecipients(picked.body, threads).length : 0),
    [picked, threads],
  );

  /* Leaving a past send leaves its reply behind, and closes any menu; opening
     one ends a reminder in progress and puts the draft back. */
  useEffect(() => {
    setReplyTo(null); setCtx(null);
    if (view !== 'new') endRemind();
  }, [view]);   // eslint-disable-line react-hooks/exhaustive-deps

  /*
   * Opening a past send reads its replies, so they are marked read — the job
   * the Responses tab did when a message was picked there — and the history's
   * unread dot clears. Once per opening; the reload that follows brings the
   * same send back with nothing left unread, so it does not repeat.
   */
  useEffect(() => {
    if (!picked) return;
    const ids = picked.replies.filter(r => !r.read_at && r.id).map(r => r.id);
    if (ids.length) markRead(ids).then(() => reload?.());
  }, [view]);   // eslint-disable-line react-hooks/exhaustive-deps

  /* The right-click menu closes the way any menu does: a click elsewhere,
     Escape, or the page moving under it. Its first item takes focus, so it
     works from the keyboard too. */
  useEffect(() => {
    if (!ctx) return undefined;
    ctxRef.current?.querySelector('button:not(:disabled)')?.focus();
    const away = e => { if (!ctxRef.current?.contains(e.target)) setCtx(null); };
    const esc = e => { if (e.key === 'Escape') setCtx(null); };
    const close = () => setCtx(null);
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [ctx]);

  /* Reply to one response: the box takes the message as a quote above what is
     typed, and the text goes to that one person as an ordinary text. */
  function startReply(r) {
    const number = r.thread?.number || r.to_number || '';
    setCtx(null);
    setReplyTo({
      id: r.id, body: r.body, number,
      who: r.who || formatPhone(number),
      /* Never a formatted phone as a name: fetchThreads takes a thread's name
         from the first non-empty to_name it sees. */
      name: /^[\d\s()+.-]*$/.test(r.who || '') ? '' : r.who,
      campaign: picked?.body || undefined,
      /* A website reservation is given a deliberately impossible number. */
      webOnly: normPhone(number).startsWith('0'),
    });
    requestAnimationFrame(() => field.current?.querySelector('textarea')?.focus());
  }

  /*
   * Remind who has not answered the latest dinner, from the box: it takes the
   * reminder wording, ready to edit, and the line under it says who will get
   * it and who is left out. The same people the Responses tab would have
   * chosen — family already answered, texting hours, STOP — and the same
   * confirmation every send has.
   */
  /* Any dinner from the history can be chased (user, 2026-10-20: "make sure
     the remind feature is available for dinner reservations") — the one open
     in the feed, or else the latest. */
  async function startRemind(dinner = lastDinner) {
    if (!dinner || reminder.checking || paused) return;
    const plan = await reminder.prepare({ key: dinner.key, label: dinner.label, prompt: dinner.body });
    setReplyTo(null);
    setView('new');
    setRemindPlan({ ...plan, draft: body });
    setBody(REMINDER_TEXT);
    requestAnimationFrame(() => field.current?.querySelector('textarea')?.focus());
  }
  function endRemind() {
    if (!remindPlan) return;
    setBody(remindPlan.draft || '');
    setRemindPlan(null);
  }

  async function sendRemind() {
    const plan = remindPlan;
    const text = body.trim();
    if (!plan || !text || paused || sending || !plan.who.length) return;
    const n = plan.who.length;
    if (!(await confirmDialog({ message: `Send this reminder to ${peopleWord(n)}?` }))) return;
    if (!(await confirmBudget({ week, meter }))) return;
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setView('new');
    setThread(t => [...t, {
      id, body: text, people: n, cost: price, status: 'sending',
      meta: `Reminder to ${peopleWord(n)} who haven’t answered${price ? ` · ${price}` : ''}`,
    }]);
    setBody(plan.draft || '');
    setRemindPlan(null);
    setSending(true);
    let out;
    try {
      [out] = await Promise.all([reminder.deliver(plan, text), wait(TYPING_MS)]);
    } catch (e) {
      out = { res: { sent: 0, failed: [{ error: e?.message || 'The texting service did not answer.' }] }, ok: [], held: [] };
    }
    setSending(false);
    const r = sendSummary(out.res);
    if (r.sent) {
      patch(id, { status: r.notSent ? 'partial' : 'sent', sent: r.sent, notSent: r.notSent, skipped: r.skipped, reason: r.reason });
      reload?.();
    } else {
      patch(id, {
        status: 'failed',
        reason: !out.ok?.length && out.held?.length
          ? `It is outside ${WINDOW_LABEL} where they live, so nobody could be texted.`
          : r.reason,
      });
    }
  }

  async function sendReply() {
    const r = replyTo;
    const text = body.trim();
    if (!r || !text || paused || sending || r.webOnly) return;
    const key = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setPending(p => [...p, { key, toId: r.id, body: text, status: 'sending' }]);
    setBody('');
    setReplyTo(null);
    setSending(true);
    let res;
    try {
      /* The same send the Responses tab used: logged as a Reply, filed under
         this message, so it is never mistaken for a new broadcast. */
      res = await sendText({ number: r.number, name: r.name, body: text, status: 'Reply', campaign: r.campaign });
    } catch (e) {
      res = { sent: 0, failed: [{ error: e?.message || 'The texting service did not answer.' }] };
    }
    setSending(false);
    if (res?.sent) {
      await reload?.();
      setPending(p => p.filter(x => x.key !== key));
    } else {
      const error = res?.failed?.[0]?.error || 'Could not send that message.';
      setPending(p => p.map(x => (x.key === key ? { ...x, status: 'failed', error } : x)));
      /* Nothing went out, so the words and the reply come back to the box —
         unless something new has been started there since. */
      setBody(b => b || text);
      setReplyTo(cur => cur || r);
    }
  }

  /* The newest turn stays in view as the thread grows, and a past send opens
     at its latest reply, the way a chat opens at the bottom. */
  const pickedKey = picked?.key || null;
  const pickedCount = picked?.replies.length || 0;
  /* Replies to this session's own sends, so the conversation follows them too. */
  const sessionReplies = useMemo(() => thread.reduce(
    (n, t) => n + (history.find(h => sameText(h.body) === sameText(t.body))?.replies.length || 0), 0), [thread, history]);
  const shownKey = useRef(null);
  useEffect(() => {
    if (!pickedKey && !thread.length) return;
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    /* Opening a past send lands at its latest reply at once; a reply arriving
       live, while it is open, is followed smoothly. Keyed on the send and its
       count of replies — the send itself is rebuilt on every change. */
    const opening = !!pickedKey && shownKey.current !== pickedKey;
    shownKey.current = pickedKey;
    end.current?.scrollIntoView({ behavior: still || opening ? 'auto' : 'smooth', block: 'end' });
  }, [thread, pickedKey, pickedCount, sessionReplies]);

  const patch = (id, change) => setThread(t => t.map(x => (x.id === id ? { ...x, ...change } : x)));

  async function send() {
    if (sending || paused || !body.trim() || !recipients.length) return;
    const n = recipients.length;
    if (!(await confirmDialog({ message: `Send this message to ${peopleWord(n)}?` }))) return;
    if (!(await confirmBudget({ week, meter, allChurch: target === 'all' }))) return;

    /* Everything the send needs, taken now: the box clears straight away, and
       a change of audience mid-send must not change who this one goes to. */
    const text = body.trim();
    const label = targetLabel;
    const kind = msgType;
    const list = recipients;
    const spec = targetSpec(target);
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setView('new');   // the send shows in this session's conversation, wherever the history was
    setThread(t => [...t, { id, body: text, label, people: n, cost: price, status: 'sending' }]);
    setBody('');
    setSending(true);
    let res;
    try {
      [res] = await Promise.all([sendBroadcast(list, text, undefined, undefined, spec), wait(TYPING_MS)]);
    } catch (e) {
      res = { sent: 0, failed: [{ error: e?.message || 'The texting service did not answer.' }] };
    }
    setSending(false);

    const r = sendSummary(res);
    if (r.sent) {
      patch(id, { status: r.notSent ? 'partial' : 'sent', sent: r.sent, notSent: r.notSent, skipped: r.skipped, reason: r.reason });
      await recordSend(owner, text, label, r.sent, null, kind);
      reload?.();
    } else {
      patch(id, { status: 'failed', reason: r.reason, restored: true });
      /* Nothing went out, so the words go back in the box — unless a new
         message has been started there since. */
      setBody(b => b || text);
    }
  }

  async function onScheduled({ sendAt, save, title, repeat }) {
    /* A scheduling sheet opened just before the window began must not slip one
       through: the box is locked during maintenance, but the sheet is not in it. */
    if (paused) { setScheduling(false); return; }
    /* Priced against the week it will go out in; going back leaves the sheet open. */
    if (!(await confirmBudget({ week: week?.at(sendAt), meter, allChurch: target === 'all', verb: 'Schedule' }))) return;
    const text = body.trim();
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const turn = { id, body: text, label: targetLabel, people: recipients.length, cost: price };
    const { error } = await scheduleBroadcast({
      owner, body: text, target_label: targetLabel, recipients, send_at: sendAt.toISOString(),
      message_type: msgType,
      repeat_rule: repeat,
      /* Recorded so a repeating send rebuilds its list each time instead of
         texting the congregation as it stood the day it was scheduled. */
      target_key: target,
    });
    setScheduling(false);
    setView('new');
    if (error) {
      const reason = /relation|does not exist/i.test(error.message || '')
        ? 'Run supabase/sms-library-schema.sql to enable scheduling.' : error.message;
      setThread(t => [...t, { ...turn, status: 'failed', reason }]);
      return;
    }
    if (save) await saveToLibrary(owner, text, targetLabel, recipients.length, title || null);
    setThread(t => [...t, { ...turn, status: 'scheduled', when: whenLabel(sendAt), repeats: repeatSummary(repeat, sendAt), saved: !!save }]);
    setBody('');
    reload?.();
  }

  const started = thread.length > 0;
  const canSend = replyTo
    ? !sending && !paused && !!body.trim() && !replyTo.webOnly
    : remindPlan
      ? !sending && !paused && !!body.trim() && remindPlan.who.length > 0
      : !sending && !paused && !!body.trim() && recipients.length > 0;
  const sendTo = replyTo ? replyTo.who : peopleWord(people);

  const composer = (
    <div className={`sms-chat-box ${paused ? 'paused' : ''} ${replyTo || remindPlan ? 'replying' : ''}`}>
      {/* Replying: the message being answered, above what is typed. */}
      {replyTo && (
        <div className="sms-chat-quote">
          <span className="sms-chat-quote-text">
            <b>Replying to {replyTo.who}</b>
            <span>{replyTo.body}</span>
          </span>
          <button type="button" className="sms-chat-quote-x" onClick={() => setReplyTo(null)} aria-label="Cancel the reply">
            <Icon d={P.close} size={16} />
          </button>
        </div>
      )}
      {/* Reminding: which message, above the reminder's wording. */}
      {remindPlan && (
        <div className="sms-chat-quote">
          <span className="sms-chat-quote-text">
            <b>Reminding who hasn’t answered</b>
            <span>{remindPlan.title}</span>
          </span>
          <button type="button" className="sms-chat-quote-x" onClick={endRemind} aria-label="Cancel the reminder">
            <Icon d={P.close} size={16} />
          </button>
        </div>
      )}
      <div className="sms-chat-row"
        onKeyDown={e => {
          if (e.key !== 'Escape') return;
          if (replyTo) { e.preventDefault(); setReplyTo(null); } else if (remindPlan) { e.preventDefault(); endRemind(); }
        }}>
      <button type="button" className="sms-chat-icon" onClick={() => onOpen?.('library')}
        disabled={!!paused} aria-label="Use a saved message" title="Use a saved message">
        <Icon d={P.plus} size={22} />
      </button>
      <div className="sms-chat-field" ref={field}>
        <SmsMeterBox meter={meter} className="sms-chat-input" rows={1} value={body}
          onChange={setBody}
          disabled={!!paused}
          placeholder={paused ? '' : replyTo ? `Reply to ${replyTo.who}` : remindPlan ? 'The reminder' : `Text ${target === 'all' ? 'the congregation' : targetLabel}`}
          ariaLabel="Message" />
        {paused && <p className="sms-chat-paused" role="status">{maintenanceLabel(paused)}</p>}
      </div>
      {price && (
        <span className="sms-chat-chip"
          title={`${meter.segments} segment${meter.segments === 1 ? '' : 's'} × ${peopleWord(people)}`}>
          {price}
        </span>
      )}
      <button type="button" className="sms-chat-send" onClick={replyTo ? sendReply : remindPlan ? sendRemind : send} disabled={!canSend}
        aria-label={`Send to ${sendTo}`}
        title={replyTo?.webOnly ? 'This reply came from the website form; there is no number to text.' : `Send to ${sendTo}`}>
        <Icon d={P.arrowUpward} size={20} />
      </button>
      </div>
    </div>
  );

  /* The choices, listed under the box the way a chat app lists its
     suggestions: an icon and a line of grey text each, the menus opening from
     them. inert locks them all at once during maintenance. */
  const options = (
    <div className="sms-opts" inert={paused ? true : undefined}>
      <PillMenu
        ariaLabel="Who to send to"
        className="sms-opt"
        icon={P.users}
        prefix="Send to"
        chevron={false}
        formatBadge={peopleWord}
        value={target}
        onChange={setTarget}
        options={[
          /* The number each option would actually text, not the size of the list. */
          { key: 'all', label: 'All congregation',
            badge: planRecipients({ target: 'all', contacts, groups, members, landlines, deacons }).list.length },
          ...groups.map(g => ({
            key: g.id, label: g.name,
            badge: planRecipients({ target: g.id, contacts, groups, members, landlines, deacons }).list.length,
          })),
        ]}
      />
      <PillMenu
        ariaLabel="Message type"
        className="sms-opt"
        icon={msgType === 'Dinner' ? P.meal : msgType === 'Poll' ? P.check : P.sms}
        chevron={false}
        value={msgType}
        onChange={setMsgType}
        options={MESSAGE_TYPES.map(mt => ({ key: mt.key, label: mt.label }))}
      />
      {msgType === 'Dinner' && lastDinner && (
        <button type="button" className="pill sms-opt"
          onClick={() => startRemind()}
          disabled={!!paused || !reminder.canRemind || reminder.checking}
          title={paused ? maintenanceLabel(paused)
            : !reminder.canRemind ? `Texts can only go out between ${WINDOW_LABEL}`
            : `Text everyone who hasn't answered "${lastDinner.label}"`}>
          <Icon d={P.announce} size={18} />
          {reminder.checking ? 'Checking…' : 'Remind who hasn’t answered'}
          <em>{waiting === 1 ? '1 person' : `${waiting} people`}</em>
        </button>
      )}
      {exportDinner && (
        <button type="button" className="pill sms-opt" onClick={() => setSheets(buildDinnerSheets(exportDinner))}
          title={`Print everyone coming to "${exportDinner.label}", and the plates to go`}>
          <Icon d={P.print} size={18} />Export
        </button>
      )}
      {/* The church iPad's check-in reads the latest dinner (pages/checkin). */}
      {exportDinner && lastDinner && exportDinner.key === lastDinner.key && (
        <Link to="/checkin" className="pill sms-opt" title="Check people in on the iPad as they come through the line">
          <Icon d={P.check} size={18} />Check-in
        </Link>
      )}
      <button type="button" className="pill sms-opt" onClick={() => setScheduling(true)}
        disabled={sending || !body.trim() || !recipients.length}
        title={body.trim() ? 'Pick a day and time' : 'Write the message first'}>
        <Icon d={P.clock} size={18} />Schedule for later
      </button>
      {week && <WeekBudget week={week} />}
    </div>
  );

  const extras = (
    <>
      <SmsCostLine meter={meter} people={recipients.length} week={replyTo ? null : week} warningsOnly />

      {/* What a poll will actually accept, read back from the wording. Written
          here so a numbered list that does not parse is caught before it goes
          out, not after nobody's replies are recorded. */}
      {msgType === 'Poll' && <PollPreview body={body} />}

      {msgType === 'Dinner' && (
        <div className="sms-dinner">
          {link ? <RsvpLink url={link} />
            : menu ? (<>
              <MenuEditor items={menu} onChange={setMenu} />
              <button type="button" className="sms-link-btn" onClick={saveLink} disabled={linking}>
                {linking ? 'Saving…' : 'Save'}
              </button>
            </>) : (
              <button type="button" className="sms-link-btn" onClick={openMenu} disabled={!body.trim()}>
                <Icon d={P.link} size={15} />Update link
              </button>
            )}
          {linkErr && <p className="sms-link-err">{linkErr}</p>}
          <p className="sms-type-hint">
            {link
              ? 'The website is updated. Same link every week — it always shows the current dinner.'
              : 'Replies are counted into a headcount, shown with the text in Recents.'}
          </p>
        </div>
      )}
    </>
  );

  /* The conversation, and under it the box at the foot of the page, with
     anything the message needs said about it (a poll's answers, a dinner's
     link, a costly character) just above the box. */
  return (
    <>
        <div className="sms-feed">
          {picked ? (
            /* Sent again as the same kind of message, so a dinner's replies are
               still counted and a poll's answers still recorded. */
            <PastSend item={picked} onReuse={it => { setBody(it.body); setMsgType(it.type || 'General'); setView('new'); }}
              remind={picked.type === 'Dinner' ? {
                waiting: threadsReady ? pickedWaiting : null,
                busy: reminder.checking,
                blocked: paused ? maintenanceLabel(paused)
                  : !reminder.canRemind ? `Texts can only go out between ${WINDOW_LABEL}` : '',
                start: () => startRemind(picked),
              } : null}
              pending={pending} replyingTo={replyTo?.id} typists={typists}
              onMenu={(e, r, at) => { e.preventDefault(); setCtx({ ...at, reply: r }); }} endRef={end} />
          ) : started ? (
            <div className="sms-thread" aria-live="polite">
              {thread.map(t => (
                <Turn key={t.id} turn={t} replyingTo={replyTo?.id} pending={pending}
                  item={t.status === 'sent' || t.status === 'partial' ? history.find(h => sameText(h.body) === sameText(t.body)) || null : null}
                  onMenu={(e, r, at) => { e.preventDefault(); setCtx({ ...at, reply: r }); }} />
              ))}
              {typists.length > 0 && <TypingBubble names={typists} />}
              <div ref={end} />
            </div>
          ) : (
            <div className="sms-chat-start">
              <h1 className="sms-chat-title">What should we send today?</h1>
              {typists.length > 0 && <div className="sms-typing-start"><TypingBubble names={typists} /></div>}
            </div>
          )}
        </div>
        <div className="sms-chat-dock">
          <div className="sms-chat-col">
            {replyTo || remindPlan ? <SmsCostLine meter={meter} people={people} warningsOnly /> : extras}
            {composer}
            {replyTo ? (
              <p className="sms-chat-note">
                {replyTo.webOnly
                  ? 'This reply came from the website form, so there is no number to text.'
                  : `Only ${replyTo.who} gets this, as an ordinary text.`}
              </p>
            ) : remindPlan ? (
              <p className="sms-chat-note">
                {remindPlan.who.length === 0
                  ? (remindPlan.held.length
                    ? `It is outside ${WINDOW_LABEL} where all ${remindPlan.held.length} of them live, so nobody can be texted right now.`
                    : 'Everyone who got it has already answered.')
                  : `${peopleWord(remindPlan.who.length)} will get this.`}
                {remindPlan.covered > 0 && ` ${remindPlan.covered} already covered by someone in their family.`}
                {remindPlan.who.length > 0 && remindPlan.held.length > 0 && ` ${remindPlan.held.length} outside ${WINDOW_LABEL} where they live.`}
                {' '}Anyone who replied, including a no, or texted STOP is left out.
              </p>
            ) : options}
          </div>
        </div>

      {ctx && (
        <div ref={ctxRef} className="sms-ctx" role="menu" aria-label="Response"
          style={{ left: Math.min(ctx.x, window.innerWidth - 212), top: Math.min(ctx.y, window.innerHeight - 110) }}>
          <button type="button" role="menuitem" onClick={() => startReply(ctx.reply)}>
            <Icon d={P.reply} size={17} />Reply
          </button>
          <button type="button" role="menuitem" onClick={() => {
            navigator.clipboard?.writeText(ctx.reply.body || '').catch(() => {});
            setCtx(null);
          }}>
            <Icon d={P.doc} size={17} />Copy text
          </button>
        </div>
      )}

      {sheets && (
        <DocPreviewModal docs={sheets.docs} filename={sheets.filename} title={`Dinner — ${sheets.heading}`}
          onClose={() => setSheets(null)} />
      )}

      {scheduling && (
        <ScheduleModal
          recipientCount={recipients.length}
          targetLabel={targetLabel}
          body={body}
          onClose={() => setScheduling(false)}
          onConfirm={onScheduled}
        />
      )}
    </>
  );
}

/*
 * A past send, opened from the history: the message as it went out, then the
 * replies it drew, oldest first so it reads down like the conversation it was,
 * and the dinner headcount under the last of them. Right-click a reply (or
 * focus it and press the menu key) to answer that one person from the box
 * below. An answer shows the way a phone shows a threaded reply: the message
 * it answers outlined in blue above it, the answer filled in beneath. The
 * person gets an ordinary text.
 */
const replyTime = iso => (iso ? new Date(iso).toLocaleString('en-US',
  { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');

/* Our answers to one reply: the staff replies in that person's thread after
   it and before they next wrote, whether sent from here or anywhere else. */
function answersTo(r) {
  const msgs = r.thread?.messages || [];
  const i = msgs.findIndex(m => m.id === r.id);
  if (i < 0) return [];
  const out = [];
  for (let j = i + 1; j < msgs.length; j++) {
    const m = msgs[j];
    if ((m.direction || 'out') === 'in') break;
    if (m.status === 'Reply') out.push(m);
  }
  return out;
}

function Answer({ quote, body, meta, failed = false }) {
  return (
    <div className={`sms-out answer ${failed ? 'failed' : ''}`}>
      <div className="sms-quote">{quote}</div>
      <div className="sms-out-bubble">{body}</div>
      {meta && <p className="sms-turn-meta">{meta}</p>}
    </div>
  );
}

/*
 * The replies to one send, oldest first, each with any answer to it — shared
 * by a past send opened from the Recents and by a text just sent here, so a
 * response lands under the message it answers wherever that message is shown
 * (user, 2026-10-21: "I responded and ... my 'Thanks' message" did not show).
 * Right-click a reply to answer it. Replies already there when the send was
 * shown sit still; one arriving live pops in.
 */
function ReplyList({ itemKey, replies, replyingTo = null, pending = [], onMenu }) {
  const seen = useRef({ key: null, ids: new Set() });
  if (seen.current.key !== itemKey) seen.current = { key: itemKey, ids: new Set(replies.map(r => r.id)) };
  useEffect(() => { for (const r of replies) seen.current.ids.add(r.id); });
  return replies.map((r, i) => (
    <div key={r.id || `${r.created_at}-${i}`} className="sms-reply-group">
      <div className={`sms-in reply${seen.current.ids.has(r.id) ? '' : ' fresh'}`}>
        <span className="sms-in-ava person" aria-hidden="true">{initials(r.who || '')}</span>
        <div className="sms-in-col">
          <span className="sms-reply-who">{r.who || 'Unknown'}<span> · {replyTime(r.created_at)}</span></span>
          <div className={`sms-in-bubble ${replyingTo && replyingTo === r.id ? 'answering' : ''}`}
            tabIndex={0} aria-haspopup="menu"
            title="Right-click to reply"
            onContextMenu={e => onMenu(e, r, { x: e.clientX, y: e.clientY })}
            onKeyDown={e => {
              if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
                const b = e.currentTarget.getBoundingClientRect();
                onMenu(e, r, { x: b.left + 12, y: b.bottom + 6 });
              }
            }}>
            {r.body}
          </div>
        </div>
      </div>
      {answersTo(r).map(a => (
        <Answer key={a.id} quote={r.body} body={a.body}
          meta={`To ${r.who || 'them'} · ${replyTime(a.created_at)}`} />
      ))}
      {pending.filter(p => p.toId === r.id).map(p => (
        <Answer key={p.key} quote={r.body} body={p.body} failed={p.status === 'failed'}
          meta={p.status === 'failed' ? `Not sent: ${p.error}` : 'Sending'} />
      ))}
    </div>
  
  ));
}

function PastSend({ item, onReuse, remind = null, pending = [], replyingTo = null, onMenu, endRef, typists = [] }) {
  const replies = [...item.replies].sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
  const meta = [
    item.to ? `To ${item.to}` : null,
    item.people ? peopleWord(item.people) : null,
    item.sentAt ? `last sent ${replyTime(item.sentAt)}` : null,
  ].filter(Boolean).join(' · ');
  return (
    <div className="sms-thread">
      <div className="sms-turn">
        <div className="sms-out">
          <div className="sms-out-bubble">{item.body}</div>
          {meta && <p className="sms-turn-meta">{meta}</p>}
          <div className="sms-past-actions">
            {/* A dinner: chase everyone who has not answered it, in the box below. */}
            {remind && (
              <button type="button" className="sms-reuse" onClick={remind.start}
                disabled={!!remind.blocked || remind.busy || !remind.waiting}
                title={remind.blocked || (remind.waiting === 0 ? 'Everyone has answered' : 'Text everyone who hasn’t answered')}>
                <Icon d={P.announce} size={14} />
                {remind.busy ? 'Checking…'
                  : remind.waiting === null ? 'Loading replies…'
                  : remind.waiting === 0 ? 'Everyone has answered'
                  : `Remind ${peopleWord(remind.waiting)} who ${remind.waiting === 1 ? 'hasn’t' : 'haven’t'} answered`}
              </button>
            )}
            <button type="button" className="sms-reuse" onClick={() => onReuse(item)}>
              <Icon d={P.edit} size={14} />Send this again
            </button>
          </div>
        </div>

        {replies.length === 0
          ? <p className="sms-past-empty">No responses yet.</p>
          : <ReplyList itemKey={item.key} replies={replies} replyingTo={replyingTo} pending={pending} onMenu={onMenu} />}

        {/* The headcount under the last reply, where the count is complete. */}
        {item.showTally && item.tally && (
          <p className="sms-past-tally"><b>{item.tally.total}</b> coming so far</p>
        )}

        {/* Someone on staff writing in this conversation: right under the latest response. */}
        {typists.length > 0 && <TypingBubble names={typists} />}
      </div>
      <div ref={endRef} />
    </div>
  );
}

/* One send: the message, then the answer to it — typing while the texts go
   out, then what happened — and then, live, whoever writes back. */
function Turn({ turn: t, item = null, replyingTo = null, pending = [], onMenu }) {
  const replies = item ? [...item.replies].sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || ''))) : [];
  return (
    <div className="sms-turn">
      <div className="sms-out">
        <div className="sms-out-bubble">{t.body}</div>
        <p className="sms-turn-meta">{t.meta || `To ${t.label} · ${peopleWord(t.people)}${t.cost ? ` · ${t.cost}` : ''}`}</p>
      </div>
      <div className="sms-in">
        <span className="sms-in-ava" aria-hidden="true"><Icon d={P.sms} size={16} /></span>
        <div className="sms-in-col">
          {t.status === 'sending' ? (<>
            <div className="sms-in-bubble typing">
              <span className="sms-dots" aria-hidden="true"><i /><i /><i /></span>
            </div>
            <p className="sms-turn-meta">Sending to {peopleWord(t.people)}</p>
          </>) : (
            <div className={`sms-in-bubble ${t.status}`}>
              {t.status === 'sent' && (<>
                <span className="sms-in-head"><Icon d={P.check} size={16} />Sent to {peopleWord(t.sent)}.</span>
                {t.skipped > 0 && <span>{t.skipped} skipped.</span>}
              </>)}
              {t.status === 'partial' && (<>
                <span className="sms-in-head"><Icon d={P.check} size={16} />Sent to {peopleWord(t.sent)}.</span>
                <span>{t.notSent} {t.notSent === 1 ? 'text was' : 'texts were'} not sent{t.reason ? `: ${t.reason}` : '.'}</span>
              </>)}
              {t.status === 'failed' && (<>
                <span className="sms-in-head"><Icon d={P.shield} size={16} />Nothing was sent.</span>
                {t.reason && <span>{t.reason}</span>}
                {t.restored && <span>Your message is back in the box.</span>}
              </>)}
              {t.status === 'scheduled' && (<>
                <span className="sms-in-head"><Icon d={P.clock} size={16} />Scheduled for {t.when}.</span>
                <span>
                  It goes to {peopleWord(t.people)}{t.repeats ? `, ${t.repeats.charAt(0).toLowerCase()}${t.repeats.slice(1)}` : ''}.
                  {t.saved ? ' Saved to the Library.' : ''}
                </span>
              </>)}
            </div>
          )}
        </div>
      </div>
      {/* There from the moment the send is, so its first reply pops in too. */}
      {item && <ReplyList itemKey={item.key} replies={replies} replyingTo={replyingTo} pending={pending} onMenu={onMenu} />}
      {item?.showTally && item.tally && replies.length > 0 && (
        <p className="sms-past-tally"><b>{item.tally.total}</b> coming so far</p>
      )}
    </div>
  );
}

/* ═══════════ Schedule for later ═══════════ */
function ScheduleModal({ recipientCount, targetLabel, body, onClose, onConfirm }) {
  const pad = n => String(n).padStart(2, '0');
  const toDateStr = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const toTimeStr = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

  // Default: one hour from now, rounded up to the next half hour
  const init = new Date(Date.now() + 60 * 60 * 1000);
  init.setMinutes(init.getMinutes() < 30 ? 30 : 60, 0, 0);

  const [date, setDate] = useState(toDateStr(init));
  const [time, setTime] = useState(toTimeStr(init));
  const [save, setSave] = useState(true);
  const [title, setTitle] = useState('');
  const [repeat, setRepeat] = useState('none');
  const [busy, setBusy] = useState(false);

  const PRESETS = useMemo(() => {
    const list = [];
    const today5 = new Date(); today5.setHours(17, 0, 0, 0);
    if (today5 > new Date()) list.push({ label: 'Today 5:00 PM', d: today5 });
    const tom9 = new Date(); tom9.setDate(tom9.getDate() + 1); tom9.setHours(9, 0, 0, 0);
    list.push({ label: 'Tomorrow 9:00 AM', d: tom9 });
    const sun = new Date(); sun.setDate(sun.getDate() + ((7 - sun.getDay()) % 7 || 7)); sun.setHours(8, 0, 0, 0);
    list.push({ label: `Sunday 8:00 AM`, d: sun });
    return list;
  }, []);

  const sendAt = useMemo(() => {
    if (!date || !time) return null;
    const d = new Date(`${date}T${time}`);
    return isNaN(d) ? null : d;
  }, [date, time]);
  const inFuture = sendAt && sendAt > new Date();
  const isPreset = p => sendAt && sendAt.getTime() === p.d.getTime();

  async function confirm() {
    if (!inFuture) return;
    setBusy(true);
    await onConfirm({ sendAt, save, title: title.trim(), repeat });
    setBusy(false);
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal sheet" style={{ width: 460 }} onClick={e => e.stopPropagation()}>
        <div className="modal-head"><h2>Schedule for later</h2>
          <button className="modal-x" onClick={onClose}><Icon d={P.close} size={20} /></button>
        </div>
        <div className="modal-body">
          <div className="sms-sched-summary">
            <div className="sms-sched-bubble">{body}</div>
            <span>Sends to <strong>{recipientCount}</strong> recipient{recipientCount === 1 ? '' : 's'} · {targetLabel}</span>
          </div>

          <div className="field-group"><span>When</span>
            <div className="sms-sched-presets">
              {PRESETS.map(p => (
                <button key={p.label} className={`sms-sched-preset ${isPreset(p) ? 'on' : ''}`}
                        onClick={() => { setDate(toDateStr(p.d)); setTime(toTimeStr(p.d)); }}>
                  {p.label}
                </button>
              ))}
            </div>
            <div className="sms-sched-when">
              <input type="date" value={date} min={toDateStr(new Date())} onChange={e => setDate(e.target.value)} />
              <input type="time" value={time} onChange={e => setTime(e.target.value)} />
            </div>
            {!inFuture && <span className="sms-sched-err">Pick a time in the future.</span>}
          </div>

          <div className="field-group"><span>Repeat</span>
            <div className="sms-sched-presets">
              {REPEATS.map(r => (
                <button key={r.key} className={`sms-sched-preset ${repeat === r.key ? 'on' : ''}`}
                        onClick={() => setRepeat(r.key)}>
                  {r.label}
                </button>
              ))}
            </div>
            {repeat !== 'none' && sendAt && (
              <span className="sms-sched-repeat">
                {repeatSummary(repeat, sendAt)} at{' '}
                {sendAt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}.
                Each send queues the next one, and the list is rebuilt every time so
                people added later are included.
              </span>
            )}
          </div>

          <label className={`sms-group-check ${save ? 'on' : ''}`} style={{ marginTop: 4 }}>
            <input type="checkbox" checked={save} onChange={() => setSave(s => !s)} />
            Save this message to the Library
          </label>
          {save && (
            <label className="field-group" style={{ marginTop: 10 }}><span>Library name (optional)</span>
              <input value={title} onChange={e => setTitle(e.target.value)} placeholder="e.g. Sunday service reminder" />
            </label>
          )}
        </div>
        <div className="modal-foot">
          <button className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" onClick={confirm} disabled={busy || !inFuture}>
            <Icon d={P.clock} size={15} />{busy ? 'Scheduling…' : 'Schedule'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ═══════════ Library ═══════════ */
function Library({ library, scheduled, onUse, reload }) {
  const fmtWhen = iso => new Date(iso).toLocaleString('en-US', {
    weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });

  if (library.missing && scheduled.missing) {
    return (
      <div className="adm-placeholder">
        <div className="adm-placeholder-icon"><Icon d={P.archive} size={28} /></div>
        <h2>Set up the Library</h2>
        <p>Run <strong>supabase/sms-library-schema.sql</strong> to enable saved messages and scheduled sends.</p>
      </div>
    );
  }

  const pending = scheduled.rows.filter(s => s.status === 'pending' || s.status === 'processing');
  const past    = scheduled.rows.filter(s => s.status === 'sent' || s.status === 'failed').slice(-3);

  async function cancel(s) {
    /* A repeating schedule is only ever one pending row — the next occurrence is
       written when this one sends — so cancelling it ends the whole series. */
    const repeating = s.repeat_rule && s.repeat_rule !== 'none';
    if (!(await confirmDialog({
      title: repeating ? 'End this repeating text?' : 'Cancel this scheduled text?',
      message: repeating
        ? `${repeatSummary(s.repeat_rule, new Date(s.send_at))}. Ending it stops this send and every one after it.`
        : undefined,
      confirmLabel: repeating ? 'End series' : 'Cancel it',
      danger: true,
    }))) return;
    await cancelScheduled(s.id); reload();
  }
  async function removeItem(item) {
    if (!(await confirmDialog({ message: 'Delete this message from the library?' }))) return;
    await deleteLibraryItem(item.id); reload();
  }

  return (
    <div className="sms-library">
      {(pending.length > 0 || past.length > 0) && (
        <div className="adm-panel">
          <div className="adm-panel-head"><h2>Scheduled</h2></div>
          <div className="sms-lib-list">
            {pending.map(s => (
              <div key={s.id} className="sms-lib-row">
                <div className="sms-lib-icon sched"><Icon d={P.clock} size={17} /></div>
                <div className="sms-lib-main">
                  <span className="sms-lib-body">{s.body}</span>
                  <span className="sms-lib-meta">
                    Sends {fmtWhen(s.send_at)} · {(s.recipients || []).length} recipients · {s.target_label}
                    {s.repeat_rule && s.repeat_rule !== 'none' &&
                      ` · ${repeatSummary(s.repeat_rule, new Date(s.send_at))}`}
                  </span>
                </div>
                <button className="btn-ghost sm" onClick={() => cancel(s)}>
                  {s.repeat_rule && s.repeat_rule !== 'none' ? 'End series' : 'Cancel'}
                </button>
              </div>
            ))}
            {past.map(s => (
              <div key={s.id} className="sms-lib-row past">
                <div className={`sms-lib-icon ${s.status}`}><Icon d={s.status === 'sent' ? P.check : P.shield} size={17} /></div>
                <div className="sms-lib-main">
                  <span className="sms-lib-body">{s.body}</span>
                  <span className="sms-lib-meta">
                    {s.status === 'sent' ? `Sent ${fmtWhen(s.sent_at || s.send_at)} · ${s.sent_count ?? 0} delivered` : `Failed · ${s.error || 'unknown error'}`}
                  </span>
                </div>
              </div>
            ))}
            {pending.length === 0 && past.length === 0 && (
              <div className="adm-empty">Nothing scheduled.</div>
            )}
          </div>
        </div>
      )}

      <div className="adm-panel">
        <div className="adm-panel-head"><h2>Saved messages</h2></div>
        <div className="sms-lib-list">
          {library.rows.map(item => (
            <div key={item.id} className="sms-lib-row">
              <div className="sms-lib-icon"><Icon d={P.sms} size={17} /></div>
              <div className="sms-lib-main">
                {item.title && <span className="sms-lib-title">{item.title}</span>}
                <span className="sms-lib-body">{item.body}</span>
                <span className="sms-lib-meta">
                  {item.last_sent_at
                    ? `Last sent ${fmtWhen(item.last_sent_at)} · ${item.recipient_count || 0} recipients`
                    : 'Not sent yet'}
                  {item.target_label ? ` · ${item.target_label}` : ''}
                </span>
              </div>
              <div className="sms-lib-actions">
                <button className="btn-primary sm" onClick={() => onUse(item.body)}><Icon d={P.send} size={13} />Use</button>
                <button className="adm-menu-btn" title="Delete" onClick={() => removeItem(item)} style={{ fontSize: 15 }}>×</button>
              </div>
            </div>
          ))}
          {library.rows.length === 0 && (
            <div className="adm-empty">No saved messages yet. Every broadcast you send lands here automatically — or check "Save to Library" when scheduling.</div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ═══════════ Contacts ═══════════ */
function Contacts({ owner, contacts, groups, members, reload }) {
  const [search, setSearch] = useState('');
  const [edit, setEdit] = useState(null);   // contact being edited, or {} for new
  const [importing, setImporting] = useState(false);
  const [importMenu, setImportMenu] = useState(false);
  const [picker, setPicker] = useState(null);   // 'prospects' | 'members' — whose list to pick from

  const groupsFor = id => members.filter(m => m.contact_id === id).map(m => groups.find(g => g.id === m.group_id)?.name).filter(Boolean);
  const rows = contacts.filter(c => !search.trim() || [c.name, c.phone].filter(Boolean).some(v => v.toLowerCase().includes(search.toLowerCase())));

  async function doImport() {
    setImporting(true);
    const n = await importFromPillar(owner, contacts.map(c => c.phone));
    setImporting(false);
    reload();
    toast(n ? `Imported ${n} contact${n === 1 ? '' : 's'} from Pillar.` : 'No new phone numbers found.');
  }
  async function remove(c) {
    if (!(await confirmDialog({ message: `Remove ${c.name || c.phone}?` }))) return;
    await deleteContact(c.id); reload();
  }

  return (
    <div className="adm-panel">
      <div className="adm-panel-head">
        <h2>Contacts</h2>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <div className="adm-search"><Icon d={P.search} size={16} /><input placeholder="Search…" value={search} onChange={e => setSearch(e.target.value)} /></div>
          {/* One Import, three ways in (user, 2026-10-22): pick from the prospects,
              pick from the Members page, or bring in everyone at once. */}
          <div className="sms-import">
            <button className="btn-ghost sm" onClick={() => setImportMenu(o => !o)} disabled={importing}
              aria-haspopup="menu" aria-expanded={importMenu}>
              <Icon d={P.folder} size={14} />{importing ? 'Importing…' : 'Import'}<Icon d={P.chevron} size={14} />
            </button>
            {importMenu && (<>
              <div className="adm-menu-backdrop" onClick={() => setImportMenu(false)} />
              <div className="adm-menu" role="menu">
                <button role="menuitem" onClick={() => { setImportMenu(false); setPicker('prospects'); }}><Icon d={P.personAdd} size={16} />From Prospects</button>
                <button role="menuitem" onClick={() => { setImportMenu(false); setPicker('members'); }}><Icon d={P.users} size={16} />From Members</button>
                <button role="menuitem" onClick={() => { setImportMenu(false); doImport(); }}>
                  <Icon d={P.download} size={16} />
                  <span className="sms-import-text">Bulk Import<small>Everyone in Pillar with a phone number</small></span>
                </button>
              </div>
            </>)}
          </div>
          <button className="btn-primary sm" onClick={() => setEdit({})}><Icon d={P.plus} size={14} />Add Contact</button>
        </div>
      </div>
      <div className="adm-table-wrap">
        <table className="adm-table sms-ctable">
          <thead><tr><th>Name</th><th>Phone</th><th>Groups</th><th></th></tr></thead>
          <tbody>
            {rows.map(c => (
              <tr key={c.id}>
                <td className="adm-user-name">{c.name || '—'}</td>
                <td className="sms-ctable-phone">{c.phone}</td>
                <td>{groupsFor(c.id).map(g => <span key={g} className="sms-chip">{g}</span>)}</td>
                <td className="adm-actions-cell">
                  <button className="adm-menu-btn" title="Edit" onClick={() => setEdit(c)}><Icon d={P.edit} size={14} /></button>
                  <button className="adm-menu-btn" title="Remove" onClick={() => remove(c)}><Icon d={P.close} size={14} /></button>
                </td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={4} className="adm-empty">No contacts yet. Add one or import from Pillar.</td></tr>}
          </tbody>
        </table>
      </div>

      {edit && <ContactModal owner={owner} contact={edit} groups={groups} members={members} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
      {picker && (
        <MemberPickerModal owner={owner} contacts={contacts} source={picker} onClose={() => setPicker(null)}
          onAdded={n => { const from = PICK_FROM[picker].label; setPicker(null); reload(); toast(`Added ${n} contact${n === 1 ? '' : 's'} from ${from}.`); }} />
      )}
    </div>
  );
}

/* ── Pull contacts straight from the member directory, or the prospects ──
   Left: everyone on the Members page (or every prospect on the Guests page)
   with a phone number. Click a name to stage it on the right; "Add" copies
   the staged people into SMS Contacts. */
const PICK_FROM = {
  members: {
    label: 'Members',
    load: () => fetchChurchMembers().then(d => d.rows || []),
  },
  prospects: {
    label: 'Prospects',
    load: () => fetchGuests().then(gs => gs.filter(isProspect).map(g => ({ id: g.id, name: g.full_name || g.phone, phone: g.phone, photo_url: g.photo_url || null }))),
  },
};

function MemberPickerModal({ owner, contacts, source = 'members', onClose, onAdded }) {
  const from = PICK_FROM[source] || PICK_FROM.members;
  const [directory, setDirectory] = useState(null);   // null = loading
  const [search, setSearch] = useState('');
  const [staged, setStaged] = useState([]);           // member ids, in click order
  const [saving, setSaving] = useState(false);

  useEffect(() => { from.load().then(setDirectory); }, [from]);

  const norm = p => String(p || '').replace(/\D/g, '').slice(-10);
  const inContacts = useMemo(() => new Set(contacts.map(c => norm(c.phone)).filter(Boolean)), [contacts]);

  const withPhones = useMemo(() => (directory || []).filter(m => m.phone?.trim()), [directory]);
  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return withPhones;
    return withPhones.filter(m => [m.name, m.phone].filter(Boolean).some(v => v.toLowerCase().includes(q)));
  }, [withPhones, search]);

  const stagedRows = useMemo(
    () => staged.map(id => withPhones.find(m => m.id === id)).filter(Boolean),
    [staged, withPhones],
  );

  const toggle = m => {
    if (inContacts.has(norm(m.phone))) return;   // already a contact
    setStaged(s => (s.includes(m.id) ? s.filter(x => x !== m.id) : [...s, m.id]));
  };

  async function save() {
    if (!stagedRows.length || saving) return;
    setSaving(true);
    // Dedupe by phone within the staged batch too (e.g. spouses sharing a line).
    const seen = new Set();
    const toAdd = [];
    for (const m of stagedRows) {
      const key = norm(m.phone);
      if (seen.has(key)) continue;
      seen.add(key);
      toAdd.push({ owner, name: m.name, phone: m.phone.trim() });
    }
    const { error } = await addContacts(toAdd);
    setSaving(false);
    if (error) return toast(`Could not add contacts: ${error.message}`);
    onAdded(toAdd.length);
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal mp-modal" onClick={e => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h2>Add from {from.label}</h2>
            <p className="tp-sub">Click a name to copy it into SMS Contacts.</p>
          </div>
          <button className="modal-x" onClick={onClose}><Icon d={P.close} size={20} /></button>
        </div>

        <div className="mp-body">
          {/* Left — the member directory */}
          <div className="mp-left">
            <div className="adm-search mp-search"><Icon d={P.search} size={16} /><input placeholder={`Search ${from.label.toLowerCase()}…`} value={search} onChange={e => setSearch(e.target.value)} autoFocus /></div>
            <div className="mp-list">
              {directory === null && <p className="mp-note">Loading {from.label.toLowerCase()}…</p>}
              {directory !== null && rows.length === 0 && <p className="mp-note">{withPhones.length ? 'No matches.' : `No ${from.label.toLowerCase()} with phone numbers yet.`}</p>}
              {rows.map(m => {
                const already = inContacts.has(norm(m.phone));
                const picked = staged.includes(m.id);
                return (
                  <button key={m.id} type="button"
                    className={`mp-row ${picked ? 'picked' : ''} ${already ? 'have' : ''}`}
                    onClick={() => toggle(m)} disabled={already}>
                    <span className="mp-avatar">{m.photo_url ? <img src={m.photo_url} alt="" /> : <span>{initials(m.name)}</span>}</span>
                    <span className="mp-row-text">
                      <span className="mp-row-name">{m.name}</span>
                      <span className="mp-row-phone">{m.phone}</span>
                    </span>
                    <span className="mp-row-state">{already ? 'In contacts' : picked ? <Icon d={P.check} size={15} /> : <Icon d={P.plus} size={15} />}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right — staged for copying */}
          <div className="mp-right">
            <p className="mp-right-title">Adding to Contacts <span>{stagedRows.length}</span></p>
            <div className="mp-list">
              {stagedRows.length === 0 && <p className="mp-note">Nothing selected yet — click names on the left.</p>}
              {stagedRows.map(m => (
                <button key={m.id} type="button" className="mp-row picked" onClick={() => toggle(m)}>
                  <span className="mp-row-text">
                    <span className="mp-row-name">{m.name}</span>
                    <span className="mp-row-phone">{m.phone}</span>
                  </span>
                  <span className="mp-row-state"><Icon d={P.close} size={14} /></span>
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="modal-foot">
          <button className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" onClick={save} disabled={saving || !stagedRows.length}>
            {saving ? 'Adding…' : `Add ${stagedRows.length || ''} to Contacts`}
          </button>
        </div>
      </div>
    </div>
  );
}

function ContactModal({ owner, contact, groups, members, onClose, onSaved }) {
  const editing = !!contact.id;
  const [name, setName] = useState(contact.name || '');
  const [phone, setPhone] = useState(contact.phone || '');
  const [groupIds, setGroupIds] = useState(editing ? members.filter(m => m.contact_id === contact.id).map(m => m.group_id) : []);
  const [saving, setSaving] = useState(false);

  const toggle = id => setGroupIds(g => g.includes(id) ? g.filter(x => x !== id) : [...g, id]);
  const assignable = groups.filter(g => g.name !== NEW_GROUP);

  async function save() {
    if (!phone.trim()) return;
    setSaving(true);
    let id = contact.id;
    if (editing) await updateContact(id, { name, phone });
    else { const { data } = await addContact({ owner, name, phone }); id = data?.id; }
    if (id) await setContactGroups(id, groupIds);
    setSaving(false); onSaved();
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal sheet" style={{ width: 440 }} onClick={e => e.stopPropagation()}>
        <div className="modal-head"><h2>{editing ? 'Edit Contact' : 'Add Contact'}</h2>
          <button className="modal-x" onClick={onClose}><Icon d={P.close} size={20} /></button>
        </div>
        <div className="modal-body">
          <label className="field-group"><span>Name</span>
            <input value={name} onChange={e => setName(e.target.value)} placeholder="Jane Doe" />
          </label>
          <label className="field-group"><span>Phone</span>
            <input value={phone} onChange={e => setPhone(e.target.value)} placeholder="(555) 123-4567" />
          </label>
          {/* New is not offered as a checkbox: it is a consent state, and the
              only way out of it is sending the approval. */}
          {assignable.length > 0 && (
            <div className="field-group"><span>Groups</span>
              <div className="sms-group-checks">
                {assignable.map(g => (
                  <label key={g.id} className={`sms-group-check ${groupIds.includes(g.id) ? 'on' : ''}`}>
                    <input type="checkbox" checked={groupIds.includes(g.id)} onChange={() => toggle(g.id)} />
                    {g.name}
                  </label>
                ))}
              </div>
            </div>
          )}
          {!editing && (
            <p className="sms-new-note">
              <Icon d={P.lock} size={13} />
              {/* One span, not loose text: the parent is a flex row, and each
                  bare text node would otherwise become its own column. */}
              <span>
                They go into <strong>{NEW_GROUP}</strong> until you send the approval
                text — congregation-wide messages skip them until then.
              </span>
            </p>
          )}
        </div>
        <div className="modal-foot">
          <button className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" onClick={save} disabled={saving || !phone.trim()}>{saving ? 'Saving…' : editing ? 'Save' : 'Add Contact'}</button>
        </div>
      </div>
    </div>
  );
}

/* ═══════════ Reminding who hasn't answered a dinner ═══════════ */
/*
 * Chasing the people who never answered. Nothing is sent by the control that
 * starts it — that opens the list and the wording first, and only the Send in
 * the sheet actually texts anybody. One hook and one sheet, used by the
 * composer's Remind row and the Responses tab alike, so the two can never
 * disagree about who gets a reminder: the same family check, the same texting
 * hours, the same confirmation.
 */
function useDinnerReminder({ threads = [], paused, reload }) {
  const [remind, setRemind] = useState(null);
  const [reminding, setReminding] = useState(false);
  const [checking, setChecking] = useState(false);   // reading the directory before the sheet opens

  /*
   * Whether it is a decent hour to text anyone. Re-read every minute so the
   * button closes itself at five rather than staying live on a page that has
   * been open all afternoon.
   */
  const [canRemind, setCanRemind] = useState(() => windowOpen());
  useEffect(() => {
    const t = setInterval(() => setCanRemind(windowOpen()), 60_000);
    return () => clearInterval(t);
  }, []);

  /*
   * The member directory, read once and only when somebody actually reminds —
   * it is over a thousand rows and nothing else here needs it.
   */
  const familyRef = useRef(null);
  async function familyMap() {
    if (familyRef.current) return familyRef.current;
    const { rows } = await fetchChurchMembers();
    const map = new Map();
    for (const r of rows || []) {
      const phone = normPhone(r.phone);
      const fam = r.family_id || r.family_name;
      if (phone && fam) map.set(phone, String(fam));
    }
    familyRef.current = map;
    return map;
  }

  /* Who a reminder about this message would reach right now. */
  async function prepare(c) {
    setChecking(true);
    /*
     * A directory that will not load means no family filtering — never a button
     * stuck on "Checking…" and a reminder nobody can send. A failed read throws
     * and a dead connection simply never answers, so both are handled: the read
     * is raced against a deadline.
     */
    let fam = null;
    try {
      fam = await Promise.race([
        familyMap(),
        new Promise(res => setTimeout(() => res(null), 6000)),
      ]);
    } catch (e) { console.error('member directory unavailable:', e); }

    const everyone = silentRecipients(c.prompt, threads);
    const silent = fam ? silentRecipients(c.prompt, threads, fam) : everyone;
    const { ok, held } = splitByHours(silent);
    setChecking(false);
    return { title: c.label, prompt: c.prompt, who: ok, held, covered: everyone.length - silent.length };
  }

  async function openRemind(c) {
    if (checking) return;
    const plan = await prepare(c);
    setRemind({ ...plan, text: REMINDER_TEXT, sent: null, error: '' });
  }

  /*
   * Send a reminder to the people a plan found. Hours are re-checked at the
   * moment of sending, not just when the plan was made — it only takes leaving
   * this on screen over the evening line to turn a legal send into an illegal
   * one. Filed as a reminder of the original message, so a late headcount
   * still counts toward that dinner.
   */
  async function deliver(plan, text) {
    const { ok, held } = splitByHours(plan.who);
    if (!ok.length) return { res: { sent: 0, failed: [] }, ok, held };
    const res = await sendBroadcast(ok, text, REMIND_STATUS, plan.prompt);
    return { res, ok, held };
  }

  async function sendReminder() {
    const text = String(remind?.text ?? '').trim();
    if (paused || reminding || !remind?.who?.length || !text) return;

    const { ok, held } = splitByHours(remind.who);
    if (!ok.length) {
      setRemind(r => ({ ...r, who: [], held: [...r.held, ...held] }));
      return;
    }

    if (!(await confirmDialog({
      title: `Text ${ok.length} ${ok.length === 1 ? 'person' : 'people'}?`,
      message: `"${text}"`,
      confirmLabel: `Send to ${ok.length}`,
    }))) return;

    setReminding(true);
    const { res } = await deliver(remind, text);
    setReminding(false);
    const sum = sendSummary(res);
    setRemind(r => ({ ...r, sent: sum.sent, notSent: sum.notSent + sum.skipped, error: sum.reason }));
    reload?.();
  }

  return { remind, setRemind, reminding, checking, canRemind, openRemind, sendReminder, prepare, deliver };
}

function RemindSheet({ reminder, paused }) {
  const { remind, setRemind, reminding, sendReminder } = reminder;
  if (!remind) return null;
  return (
    <div className="modal-overlay" onClick={() => setRemind(null)}>
      {/*
        * A review screen, read top to bottom: how many, what they will get,
        * who is being left out, then the action. The message is shown as a
        * message; the exclusions are a list, not three coloured notices of
        * the same weight.
        */}
      <div className="modal sheet rsp-remind" onClick={e => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Remind who hasn&rsquo;t answered</h2>
          <button className="modal-x" onClick={() => setRemind(null)}><Icon d={P.close} size={20} /></button>
        </div>

        {remind.sent !== null ? (
          <div className="modal-body">
            {/* The tick only for a send that reached someone. It used to show
                for "0 reminders sent" as well, which read as success. */}
            <div className="rsp-remind-done">
              <span className={`rsp-remind-tick ${remind.sent ? '' : 'none'}`}>
                <Icon d={remind.sent ? P.check : P.shield} size={26} />
              </span>
              <p className="rsp-remind-num">{remind.sent}</p>
              <p className="rsp-remind-cap">
                {!remind.sent ? 'Nothing was sent' : remind.sent === 1 ? 'reminder sent' : 'reminders sent'}
                {remind.sent > 0 && remind.notSent > 0 && ` · ${remind.notSent} not sent`}
              </p>
              {remind.error && <p className="rsp-remind-err">{remind.error}</p>}
            </div>
          </div>
        ) : remind.who.length === 0 ? (
          <div className="modal-body">
            <p className="rsp-remind-none">
              {remind.held.length
                ? `It is outside ${WINDOW_LABEL} where all ${remind.held.length} of them live, so nobody can be texted right now.`
                : 'Everyone who got this has already answered.'}
            </p>
          </div>
        ) : (<>
          <div className="modal-body">
            <p className="rsp-remind-num">{remind.who.length}</p>
            <p className="rsp-remind-cap">
              {remind.who.length === 1 ? 'person will be texted' : 'people will be texted'}
            </p>

            {/* The bubble is the field — tap it and type, no edit mode. */}
            <textarea
              className="rsp-remind-msg"
              value={remind.text}
              onChange={e => setRemind(r => ({ ...r, text: e.target.value }))}
              ref={el => { if (el) { el.style.height = 'auto'; el.style.height = `${el.scrollHeight}px`; } }}
              aria-label="Reminder message"
            />
            <div className="rsp-remind-msg-meta">
              {remind.text.trim() !== REMINDER_TEXT && (
                <button type="button" className="rsp-remind-reset"
                  onClick={() => setRemind(r => ({ ...r, text: REMINDER_TEXT }))}>
                  Reset
                </button>
              )}
              <span className={smsSegments(remind.text).segments > 1 ? 'warn' : ''}>
                {smsSegments(remind.text).len} characters ·{' '}
                {smsSegments(remind.text).segments} segment{smsSegments(remind.text).segments === 1 ? '' : 's'}
              </span>
            </div>

            {(remind.covered > 0 || remind.held.length > 0) && (
              <ul className="rsp-remind-skip">
                {remind.covered > 0 && (
                  <li><b>{remind.covered}</b> already covered by someone in their family</li>
                )}
                {remind.held.length > 0 && (
                  <li><b>{remind.held.length}</b> outside {WINDOW_LABEL} where they live</li>
                )}
              </ul>
            )}

            <p className="rsp-remind-note">
              Anyone who replied &mdash; including a no &mdash; and anyone who has texted STOP
              is never included.
            </p>
          </div>

          <div className="rsp-remind-foot">
            {paused && <p className="maintenance-note" role="status">{maintenanceLabel(paused)}</p>}
            <button className="rsp-act" onClick={() => setRemind(null)}>Cancel</button>
            <button className="btn-primary" onClick={sendReminder}
              disabled={!!paused || reminding || !remind.text.trim()}>
              {reminding ? 'Sending…' : `Send to ${remind.who.length}`}
            </button>
          </div>
        </>)}
      </div>
    </div>
  );
}

/* ═══════════ Responses ═══════════ */
/*
 * Replies grouped by the message they answer, not by phone number. A number
 * on its own ("2") means nothing without knowing what was asked, so each
 * inbound reply is attributed to the last thing we sent that person.
 */

function Responses({ threads, contacts, library = [], pollAnswers = [], reload }) {
  /*
   * Which message is open, and which person inside it.
   *
   * The person is keyed by phone, not by reply id: one person can send two
   * replies to the same message (tallyReplies keeps one row per number, latest
   * wins), and the conversation belongs to the person rather than to either
   * row — so both of their rows highlight together, which is correct.
   */
  const [pickedKey, setPickedKey] = useState(null);      // campaign c.key
  const [pickedPhone, setPickedPhone] = useState(null);  // r.thread.key
  const [onlyUnclear, setOnlyUnclear] = useState(false);
  const [q, setQ] = useState('');
  /*
   * Drafts and send errors are keyed by person. One shared draft had to be
   * force-cleared on every selection change to stop a message written for one
   * person reaching the next; keyed, that cannot happen at all, and a
   * half-written text now survives clicking away and back.
   */
  const [drafts, setDrafts] = useState({});
  const [sendErrs, setSendErrs] = useState({});
  const { user, profile } = useAuth();
  const me = useMemo(() => ({ id: user?.id, name: firstNameOf(profile?.name) }), [user?.id, profile?.name]);
  const { names: typists, typing, stopped } = useTyping(pickedPhone ? `person:${pickedPhone}` : null, me);
  const [sending, setSending] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [checkedAt, setCheckedAt] = useState(null);
  const [fixing, setFixing] = useState(null);     // reply id whose options are open
  const [saving, setSaving] = useState(false);
  /*
   * The in-flight guards are refs rather than the state flags. Enter-without-
   * shift calls send() directly, so two presses inside one render tick both
   * read `sending === false` and both send.
   */
  const sendingRef = useRef(false);
  const savingRef = useRef(false);
  const railRef = useRef(null);      // column 1 list
  const listRef = useRef(null);      // column 2 list
  const scrollRef = useRef(null);    // column 3 thread
  const keepScroll = useRef(null);   // scroll positions held across a reload
  /* Scheduled texting maintenance greys out the reply box and Remind. */
  const paused = useMaintenance();
  /* Replies that were still unread when this list was opened. They come up
     green and fade out, so what arrived since the last look is obvious without
     leaving a highlight sitting there afterwards. */
  const [justSeen, setJustSeen] = useState(() => new Set());
  const [linking, setLinking] = useState(null);  // campaign key while its menu loads
  const [linkFor, setLinkFor] = useState(null);  // the dinner whose link dialog is open
  const [linkMenu, setLinkMenu] = useState(['']);
  const [saving2, setSaving2] = useState(false);

  /* Chasing the people who never answered — shared with the composer's
     Remind row, so the two can never disagree about who gets a reminder. */
  const reminder = useDinnerReminder({ threads: threads.rows, paused, reload });
  const { checking, canRemind, openRemind } = reminder;

  /*
   * The link carries the menu, so the menu is asked for first — the same
   * question the composer asks. An existing menu is loaded in to be edited
   * rather than quietly replaced.
   */
  async function openLink(c) {
    if (linking) return;
    /*
     * Marking something a dinner is irreversible from the UI: createRsvpLink
     * forces message_type 'Dinner' on the matching library row and there is no
     * control anywhere that undoes it. On a poll, every "1" and "2" then stops
     * being an option choice and starts being a plate count.
     */
    if (!c.showTally && !(await confirmDialog({
      title: 'Count this as a dinner?',
      message: 'Every number people texted back will be read as plates. If this was a poll, those answers stop being poll choices.',
      confirmLabel: 'Count as dinner',
    }))) return;
    setLinking(c.key);
    const info = await fetchRsvpInfo(c.prompt);
    setLinking(null);
    setLinkMenu(info.menu.length ? info.menu : ['']);
    setLinkFor({ title: c.label, prompt: c.prompt, url: null, wasDinner: c.showTally });
  }

  async function saveLink() {
    if (saving2) return;
    setSaving2(true);
    const res = await createRsvpLink(null, linkFor.prompt, linkMenu);
    setSaving2(false);
    setLinkFor(f => ({ ...f, ...res }));
    /* The only mutation on this tab that did not re-read. showTally is what
       decides whether a rail row carries the green count, so without this it
       stayed stale until somebody hit Refresh. */
    if (!res?.error) await reload();
  }

  /* Record a person's decision about one reply, then re-read from the server so
     every tally on the page moves together. */
  async function decide(reply, patch) {
    if (savingRef.current) return;
    savingRef.current = true; setSaving(true);
    /* Three independently scrolled columns now. Nothing unmounts on a reload
       and both lists key stably, but holding the offsets makes that explicit
       rather than an untested assumption. */
    keepScroll.current = { rail: railRef.current?.scrollTop ?? 0, list: listRef.current?.scrollTop ?? 0 };
    try { await setRsvp(reply.id, patch); setFixing(null); await reload(); }
    finally { savingRef.current = false; setSaving(false); }
  }

  async function refresh() {
    if (refreshing) return;
    setRefreshing(true);
    try { await reload(); setCheckedAt(new Date()); }
    finally { setRefreshing(false); }
  }

  const nameFor = useMemo(() => {
    const byPhone = new Map(contacts.map(c => [normPhone(c.phone), c.name]));
    return t => byPhone.get(t.key) || t.name || '';
  }, [contacts]);

  /*
   * Walk each thread in time order: whatever we last sent that person is what
   * their next reply is answering.
   */
  const campaigns = useMemo(
    () => groupCampaigns(threads.rows, library, t => nameFor(t) || formatPhone(t.number)),
    [threads.rows, library, nameFor]);

  /*
   * The search decides which messages are LISTED. It never rewrites a campaign.
   *
   * Filtering c.replies down to the matches (which is what this did) left the
   * tally, the unread count and replies.length describing different sets, so a
   * row could read "3 new · 1 reply" beside a headcount covering all of them.
   * The open message is pinned in regardless, so typing can never empty the
   * drill-down out from under you.
   */
  const needle = q.trim().toLowerCase();
  const digits = needle.replace(/\D/g, '');
  const shown = useMemo(() => (!needle ? campaigns : campaigns.filter(c =>
       c.key === pickedKey
    || `${c.label || ''} ${c.prompt || ''}`.toLowerCase().includes(needle)
    || (c.prompt || '').toLowerCase().includes(needle)
    || c.replies.some(r =>
         (r.who || '').toLowerCase().includes(needle) ||
         (r.body || '').toLowerCase().includes(needle) ||
         /* Guarded: normPhone(x).includes('') is true for every row. */
         (digits.length >= 3 && normPhone(r.thread.number).includes(digits))))),
    [campaigns, needle, digits, pickedKey]);

  /* Derived from the UNFILTERED campaigns, never stored and never taken from
     `shown` — that is what keeps a searched pane from contradicting itself and
     what makes the count picker correct after decide()'s full re-read. */
  const picked = useMemo(() => campaigns.find(c => c.key === pickedKey) || null, [campaigns, pickedKey]);

  /*
   * Poll results. The answers were being recorded all along (sms_poll_answers)
   * but no screen read them, so a poll's outcome was only knowable by counting
   * replies by eye. Matched to the message with spacing ignored, the same way
   * the webhook matches them.
   */
  const pollNorm = t => String(t || '').replace(/\s+/g, ' ').trim();
  const answeredBy = useMemo(() => {
    const m = new Map();
    for (const a of pollAnswers) {
      const k = pollNorm(a.poll_body);
      m.set(k, (m.get(k) || 0) + 1);
    }
    return m;
  }, [pollAnswers]);
  const pollResult = useMemo(() => {
    if (!picked?.isPoll || !picked.prompt) return null;
    const asked = pollNorm(picked.prompt);
    const opts = pollOptions(picked.prompt);
    const answers = pollAnswers.filter(a => pollNorm(a.poll_body) === asked);
    const threadByPhone = new Map(threads.rows.map(t => [t.key, t]));
    const who = a => {
      const t = threadByPhone.get(normPhone(a.to_number));
      return (t && nameFor(t)) || formatPhone(a.to_number);
    };
    const sentTo = threads.rows.filter(t => t.messages.some(m =>
      (m.direction || 'out') !== 'in' && m.status !== 'Failed' && pollNorm(m.body) === asked)).length;
    return {
      sentTo,
      answered: answers.length,
      byPhone: new Map(answers.map(a => [normPhone(a.to_number), a])),
      options: opts.map(o => ({ ...o, names: answers.filter(a => a.choice === o.n).map(who).sort() })),
    };
  }, [picked, pollAnswers, threads.rows, nameFor]);
  const person = useMemo(() => {
    if (!pickedPhone) return null;
    /* The threads fallback matters: after you reply, that person's next message
       can refile under a different campaign, and column 3 would blank mid-
       conversation without it. */
    return picked?.replies.find(r => r.thread.key === pickedPhone)?.thread
        || threads.rows.find(t => t.key === pickedPhone) || null;
  }, [picked, pickedPhone, threads.rows]);

  /*
   * One source of truth for "needs a count". The per-row predicate and the
   * per-phone dedupe in tallyReplies used to disagree, so the card's number and
   * the amber rows could describe different replies.
   */
  const unclearIds = useMemo(() => new Set((picked?.tally.unclear || []).map(u => u.id)), [picked]);
  const countedIds = useMemo(() => {
    const t = picked?.tally;
    if (!t) return new Set();
    return new Set([...t.counted, ...t.declined, ...t.unclear, ...t.excluded].map(x => x.id));
  }, [picked]);

  /* A campaign key can vanish after a refresh — it is a 46-character
     truncation of the message used as a Map key. */
  useEffect(() => {
    if (pickedKey && !campaigns.some(c => c.key === pickedKey)) { setPickedKey(null); setPickedPhone(null); }
  }, [campaigns, pickedKey]);

  useLayoutEffect(() => {
    const k = keepScroll.current;
    if (!k) return;
    if (railRef.current) railRef.current.scrollTop = k.rail;
    if (listRef.current) listRef.current.scrollTop = k.list;
    keepScroll.current = null;
  }, [campaigns]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [pickedPhone, person?.messages?.length, typists.length]);

  /* The picker never had a way out by keyboard, and its old full-screen
     backdrop cannot come back — an in-flow picker underneath one is
     unclickable. Same closer PillMenu already uses in this folder. */
  useEffect(() => {
    if (!fixing) return;
    const onDown = e => { if (!e.target.closest(`[data-reply="${fixing}"]`)) setFixing(null); };
    const onKey = e => { if (e.key === 'Escape') setFixing(null); };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey); };
  }, [fixing]);

  const draft = person ? (drafts[person.key] ?? '') : '';
  const sendErr = person ? (sendErrs[person.key] ?? '') : '';
  useEffect(() => { if (draft.trim()) typing(); else stopped(); }, [draft, typing, stopped]);
  /* A website reservation is given a deliberately impossible number — ten
     digits with a leading zero. Telnyx accepts it and fails. */
  const webOnly = person ? normPhone(person.number).startsWith('0') : false;
  const rows = onlyUnclear ? (picked?.replies || []).filter(r => unclearIds.has(r.id)) : (picked?.replies || []);

  async function send() {
    const body = draft.trim();
    if (paused || !body || !person || webOnly || sendingRef.current) return;
    sendingRef.current = true; setSending(true);
    const key = person.key;
    setSendErrs(s => ({ ...s, [key]: '' }));
    const res = await sendText({
      /* person.number, never from_number — the inbound webhook stores the
         sender in to_number and OUR Telnyx number in from_number. */
      number: person.number,
      /* Never persist a formatted phone as a name: fetchThreads takes the
         thread's name from the first non-empty to_name it sees. */
      name: nameFor(person) || '',
      body,
      status: 'Reply',
      campaign: picked?.prompt || undefined,
    });
    sendingRef.current = false; setSending(false);
    if (!res?.sent) return setSendErrs(s => ({ ...s, [key]: res?.failed?.[0]?.error || 'Could not send that message.' }));
    setDrafts(d => ({ ...d, [key]: '' }));
    reload();
  }

  function pickCampaign(c) {
    /* Idempotent: re-clicking the open message must not collapse two columns
       from under the user, nor replace justSeen and restart the wash. */
    if (c.key === pickedKey) return;
    setPickedKey(c.key); setPickedPhone(null); setOnlyUnclear(false); setFixing(null);
    const ids = c.replies.filter(r => !r.read_at).map(r => r.id);
    // Captured before marking read, which is what erases the evidence.
    setJustSeen(new Set(ids));
    if (ids.length) markRead(ids).then(reload);
  }

  function pickPerson(r) {
    setPickedPhone(r.thread.key); setFixing(null);
    /* Intersected with this campaign. thread.unreadIds spans that number's
       whole log, so marking it wholesale would silently clear the green dots
       on every other message they have replied to. */
    const ids = (picked?.replies || [])
      .filter(x => x.thread.key === r.thread.key && !x.read_at).map(x => x.id);
    if (ids.length) markRead(ids).then(reload);
  }

  function onKeys(e) {
    if (e.key !== 'Escape') return;
    if (fixing) { setFixing(null); e.stopPropagation(); return; }
    if (pickedPhone) { setPickedPhone(null); e.stopPropagation(); return; }
    if (pickedKey) { setPickedKey(null); e.stopPropagation(); }
  }

  function railKeys(e) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const b = [...e.currentTarget.querySelectorAll('.rsp-camp, .rsp-item-open')];
    const i = b.indexOf(document.activeElement);
    b[Math.min(b.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus();
  }

  const when = s => new Date(s).toLocaleString('en-US',
    { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

  /* A column row has room for a time or a date, not both. */
  const shortWhen = s => {
    const d = new Date(s), n = new Date();
    return d.toDateString() === n.toDateString()
      ? d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
      : d.toLocaleDateString('en-US', { month: 'numeric', day: 'numeric' });
  };

  if (threads.missing) {
    return (
      <div className="adm-placeholder">
        <div className="adm-placeholder-icon"><Icon d={P.reply} size={28} /></div>
        <h2>Set up replies</h2>
        <p>Run <strong>supabase/sms-inbound-schema.sql</strong> to record incoming texts.</p>
      </div>
    );
  }

  return (
    <div className="sms-library rsp-shell">
      <div className="rsp-head-row">
        <div>
          <p className="rsp-head-lbl">Responses</p>
          <p className="rsp-sub">
            {campaigns.length
              ? `${campaigns.length} ${campaigns.length === 1 ? 'message' : 'messages'} with replies`
              : 'Replies to your texts appear here, grouped by the message they answer.'}
          </p>
        </div>
        <div className="rsp-refresh">
          {checkedAt && !refreshing && (
            <span className="rsp-checked">
              Checked {checkedAt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
            </span>
          )}
          <button className="btn-ghost sm" onClick={refresh} disabled={refreshing}>
            <Icon d={P.repeat} size={15} />{refreshing ? 'Checking…' : 'Refresh'}
          </button>
        </div>
      </div>

      {campaigns.length > 0 && (
        <div className="adm-search rsp-search">
          <Icon d={P.search} size={16} />
          <input value={q} onChange={e => setQ(e.target.value)}
            placeholder="Search a name, number, or what they said" />
        </div>
      )}

      {campaigns.length === 0 ? (
        <div className="rsp-empty">
          No responses yet. Replies land here once the Telnyx inbound webhook is pointed at Pillar.
        </div>
      ) : (
        <div className={`rsp-cols ${picked ? 'deep' : ''} ${person ? 'person' : ''}`} onKeyDown={onKeys}>

          {/* ── 1 · The messages. For a dinner, this row is where the green count lives. ── */}
          <section className="rsp-col rsp-col-camps" aria-label="Messages with replies">
            <div className="rsp-col-list" ref={railRef} onKeyDown={railKeys}>
              {shown.length === 0 && <p className="rsp-col-note">No messages match that search.</p>}
              {shown.map(c => (
                <button key={c.key}
                  className={`rsp-camp ${c.key === pickedKey ? 'on' : ''} ${c.unread ? 'fresh' : ''}`}
                  onClick={() => pickCampaign(c)}
                  aria-current={c.key === pickedKey || undefined}
                  aria-controls="rsp-replies">
                  <span className="rsp-camp-main">
                    <span className="rsp-camp-title">
                      {c.unread > 0 && <span className="ov-dot" />}{c.label}
                    </span>
                    <span className="rsp-camp-sub">
                      {[c.unread ? `${c.unread} new` : null,
                        `${c.replies.length} ${c.replies.length === 1 ? 'reply' : 'replies'}`,
                        shortWhen(c.lastAt)].filter(Boolean).join('  ·  ')}
                    </span>
                  </span>
                  {c.showTally
                    ? <span className="rsp-camp-tally">{c.tally.total}<em>coming</em></span>
                    : c.isPoll
                      ? <span className="rsp-camp-tally poll">{answeredBy.get(pollNorm(c.prompt)) || 0}<em>answered</em></span>
                      : <span className="rsp-camp-n">{c.replies.length}</span>}
                </button>
              ))}
            </div>
          </section>

          {/* ── 2 · The replies to that message. Slides in; renders nothing while closed. ── */}
          <section className="rsp-col rsp-col-replies" id="rsp-replies"
            aria-label={picked ? `Replies to ${picked.label}` : 'Replies'}>
            {picked && (
              <div className="rsp-col-inner">
                <div className="rsp-col-head">
                  <p className="rsp-col-title">
                    {picked.replies.length} {picked.replies.length === 1 ? 'reply' : 'replies'}
                  </p>
                  {picked.showTally && unclearIds.size > 0 && (
                    <button className={`rsp-filter ${onlyUnclear ? 'on' : ''}`} aria-pressed={onlyUnclear}
                      onClick={() => setOnlyUnclear(v => !v)}>Needs a count ({unclearIds.size})</button>
                  )}
                </div>

                <div className="rsp-col-list" ref={listRef} onKeyDown={railKeys}>
                  {rows.length === 0 && <p className="rsp-col-note">Nothing here needs a count.</p>}
                  {rows.map(r => {
                    const manual = Number.isInteger(r.rsvp_count);
                    const off = !!r.rsvp_excluded;
                    const guess = parseHeadcount(r.body);
                    const n = off ? null : manual ? r.rsvp_count : (guess ? guess.count : null);
                    const unclear = unclearIds.has(r.id);
                    /* A later reply from the same number is the one being counted. */
                    const stale = picked.showTally && !off && !countedIds.has(r.id);
                    const on = r.thread.key === pickedPhone;
                    const picking = fixing === r.id;
                    return (
                      /* A div, not a button: it holds the count control and the
                         in-flow picker, and nesting those inside a button is
                         invalid. .rsp-item-open is the single control. */
                      <div key={r.id} data-reply={r.id}
                        className={`rsp-item ${on ? 'on' : ''} ${unclear ? 'unclear' : ''} ${off ? 'off' : ''} ${justSeen.has(r.id) ? 'fresh' : ''}`}>
                        <button className="rsp-item-open" onClick={() => pickPerson(r)}
                          aria-current={on || undefined} aria-controls="rsp-person">
                          <span className="rsp-item-top">
                            <span className="rsp-item-who">{r.who}</span>
                            <span className="rsp-item-when">{shortWhen(r.created_at)}</span>
                          </span>
                          <p className="rsp-item-body">{r.body}</p>
                        </button>

                        {pollResult && (() => {
                          const a = pollResult.byPhone.get(r.thread.key);
                          const opts = pollResult.options;
                          /* Only on the reply that made the choice — not on "which one was that again?" */
                          if (!a || pollChoice(r.body, opts) !== a.choice) return null;
                          return <span className="rsp-poll-pick" title={opts.find(o => o.n === a.choice)?.label || ''}>{a.choice}</span>;
                        })()}

                        {picked.showTally && (
                          <div className="rsp-count-wrap">
                            <button
                              className={`rsp-count ${unclear ? 'unsure' : ''} ${off ? 'off' : ''} ${manual ? 'manual' : ''} ${stale ? 'quiet' : ''}`}
                              onClick={() => setFixing(picking ? null : r.id)}
                              aria-haspopup="true" aria-expanded={picking}
                              aria-label={`Change the count for ${r.who}`}
                              title={off ? 'Not counted'
                                   : stale ? 'A later reply from this number is the one counted'
                                   : manual ? 'Counted by hand'
                                   : unclear ? 'Set a count' : 'Counted automatically'}>
                              {off || stale ? '–' : unclear ? '?' : n}
                            </button>
                          </div>
                        )}

                        {picking && (
                          <div className="rsp-picker" role="group" aria-label="Headcount">
                            {[0, 1, 2, 3, 4, 5, 6].map(v => (
                              <button key={v} disabled={saving}
                                className={`rsp-pick ${!off && n === v ? 'on' : ''}`}
                                onClick={() => decide(r, { count: v })}>{v}</button>
                            ))}
                            <span className="rsp-pick-div" />
                            <button className="rsp-pick icon" disabled={saving} title="Don't count this reply"
                              onClick={() => decide(r, { count: null, excluded: true })}>
                              <Icon d={P.close} size={15} />
                            </button>
                            <button className="rsp-pick icon" disabled={saving} title="Read it automatically again"
                              onClick={() => decide(r, { count: null, excluded: false })}>
                              <Icon d={P.repeat} size={15} />
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </section>

          {/* ── 3 · The message, or the person. ── */}
          <section className="rsp-col rsp-col-person" id="rsp-person" aria-label="Conversation">
            {!picked ? (
              <div className="cv-placeholder">
                <div className="cv-placeholder-ic"><Icon d={P.chat} size={28} /></div>
                <p>Pick a message</p>
                <span>Its replies open beside it, and the headcount with them.</span>
              </div>
            ) : !person ? (
              <div className="rsp-brief">
                <div className="rsp-brief-head">
                  <div className="rsp-brief-main">
                    <span className="rsp-brief-when">Last reply {when(picked.lastAt)}</span>
                    <h2 className="rsp-brief-title">{picked.label}</h2>
                  </div>
                  {picked.showTally && (
                    <span className="rsp-box-tally" aria-live="polite">
                      <span className="rsp-box-tally-num">{picked.tally.total}</span>
                      <span className="rsp-box-tally-lbl">coming</span>
                    </span>
                  )}
                </div>

                {picked.prompt ? (
                  <div className="rsp-brief-msg">
                    <div className="cv-msg out"><div className="cv-bubble">{picked.prompt}</div></div>
                  </div>
                ) : (
                  <p className="rsp-brief-orphan">
                    These replies did not follow anything we sent, so there is no message to show,
                    no one to remind, and no link to attach.
                  </p>
                )}

                {pollResult && (
                  <section className="rsp-poll" aria-label="Poll results">
                    <p className="rsp-poll-h">Results</p>
                    {pollResult.options.length === 0 && (
                      <p className="rsp-poll-none">No numbered options could be read from this message.</p>
                    )}
                    {pollResult.options.map(o => {
                      const pct = pollResult.answered ? Math.round((100 * o.names.length) / pollResult.answered) : 0;
                      return (
                        <div key={o.n} className="rsp-poll-row">
                          <div className="rsp-poll-top">
                            <b>{o.n}</b>
                            <span className="rsp-poll-label">{o.label}</span>
                            <span className="rsp-poll-n">{o.names.length}</span>
                          </div>
                          <div className="rsp-poll-bar" aria-hidden="true"><span style={{ width: `${pct}%` }} /></div>
                          {o.names.length > 0 && <p className="rsp-poll-who">{o.names.join(', ')}</p>}
                        </div>
                      );
                    })}
                  </section>
                )}

                <div className="rsp-brief-stats">
                  <span className="rsp-stat"><b>{picked.replies.length}</b><span>replies</span></span>
                  {pollResult && (<>
                    <span className="rsp-stat"><b>{pollResult.answered}</b><span>answered</span></span>
                    <span className="rsp-stat"><b>{Math.max(0, pollResult.sentTo - pollResult.answered)}</b><span>no answer yet</span></span>
                  </>)}
                  {picked.showTally && (<>
                    <span className="rsp-stat"><b>{picked.tally.counted.length}</b><span>coming</span></span>
                    <span className="rsp-stat"><b>{picked.tally.declined.length}</b><span>not coming</span></span>
                    {unclearIds.size > 0 && (
                      <span className="rsp-stat warn"><b>{unclearIds.size}</b><span>need a count</span></span>
                    )}
                  </>)}
                </div>

                <div className="rsp-brief-foot">
                  <button className="rsp-act lead" onClick={() => openLink(picked)}
                    disabled={!!linking || !picked.prompt}>
                    {linking ? 'Opening…' : picked.showTally ? 'Reservation link' : 'Count as dinner'}
                  </button>
                  <button className="rsp-act" onClick={() => openRemind(picked)}
                    disabled={!!paused || !canRemind || !!linking || checking || !picked.prompt}
                    title={paused ? maintenanceLabel(paused)
                         : !picked.prompt ? 'There is no original message to chase'
                         : canRemind ? '' : `Texts can only go out between ${WINDOW_LABEL}`}>
                    {checking ? 'Checking…' : 'Remind'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="rsp-person">
                <header className="rsp-person-head">
                  <button className="rsp-back" onClick={() => setPickedPhone(null)}>
                    <Icon d={P.chevL} size={16} />Replies
                  </button>
                  <span className="cv-ava sm">{initials(nameFor(person) || '')}</span>
                  <span className="rsp-person-info">
                    <span className="rsp-person-name">{nameFor(person) || formatPhone(person.number)}</span>
                    <span className="rsp-person-num">
                      {webOnly ? 'Reserved on the website' : formatPhone(person.number)}
                    </span>
                  </span>
                </header>

                {/* Every reply already carries its whole conversation, so this
                    pane needs no fetch of its own. */}
                <div className="cv-scroll" ref={scrollRef}>
                  {person.messages.map((m, i) => {
                    const prev = person.messages[i - 1];
                    const dir = m.direction || 'out';
                    const gap = !prev || (new Date(m.created_at) - new Date(prev.created_at)) > 30 * 60 * 1000;
                    const bad = dir === 'out' && m.status === 'Failed';
                    return (
                      <div key={m.id || i}>
                        {gap && <div className="cv-sep">{sepLabel(m.created_at)}</div>}
                        <div className={`cv-msg ${dir}`}>
                          <div className={`cv-bubble ${bad ? 'failed' : ''}`}>{m.body}</div>
                        </div>
                        {bad && <div className="cv-failed">Not delivered</div>}
                      </div>
                    );
                  })}
                  {typists.length > 0 && <CvTypingBubble names={typists} />}
                </div>

                {webOnly ? (
                  <p className="rsp-th-note">
                    This reservation came in through the website, so there is no number to text back.
                  </p>
                ) : (<>
                  <div className={`cv-compose ${paused ? 'paused' : ''}`}>
                    {paused ? (
                      <div className="cv-paused-field" role="status">{maintenanceLabel(paused)}</div>
                    ) : (
                      <textarea rows={1} placeholder={`Text ${nameFor(person) || 'them'}`} value={draft}
                        onChange={e => {
                          const v = e.target.value, k = person.key;
                          setDrafts(d => ({ ...d, [k]: v }));
                          setSendErrs(s => ({ ...s, [k]: '' }));
                        }}
                        onKeyDown={e => {
                          if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
                        }} />
                    )}
                    <button className="cv-send" onClick={send} disabled={!!paused || sending || !draft.trim()} title="Send">
                      <Icon d={P.arrowUp} size={18} />
                    </button>
                  </div>
                  <div className="rsp-compose-meta">
                    {sendErr && <p className="rsp-err">{sendErr}</p>}
                    {draft.trim() && (() => {
                      const s = smsSegments(draft);
                      return <span className="rsp-segs">{s.len} characters · {s.segments} segment{s.segments === 1 ? '' : 's'}</span>;
                    })()}
                  </div>
                </>)}
              </div>
            )}
          </section>
        </div>
      )}

      <RemindSheet reminder={reminder} paused={paused} />

      {linkFor && (
        <div className="modal-overlay" onClick={() => setLinkFor(null)}>
          <div className="modal sheet rsp-link-modal" onClick={e => e.stopPropagation()}>
            <div className="modal-head">
              <h2>Reservation link</h2>
              <button className="modal-x" onClick={() => setLinkFor(null)}><Icon d={P.close} size={20} /></button>
            </div>
            <div className="modal-body">
              {linkFor.error && <p className="rsp-link-err">{linkFor.error}</p>}

              {linkFor.url ? (<>
                <p className="rsp-link-lead">
                  The website is updated. Post this anywhere — it is the same link every
                  week and always shows the current dinner.
                </p>
                <RsvpLink url={linkFor.url} />
                {linkFor.direct && (
                  <p className="rsp-link-note">This dinner on its own: {linkFor.direct}</p>
                )}
              </>) : (<>
                <p className="rsp-link-lead">
                  {linkFor.wasDinner
                    ? 'What is being served? This is what people see on the reservation page.'
                    : 'This will be counted as a dinner, and its replies tallied into a headcount. What is being served?'}
                </p>
                <MenuEditor items={linkMenu} onChange={setLinkMenu} />
                <button type="button" className="sms-link-btn" onClick={saveLink} disabled={saving2}>
                  {saving2 ? 'Saving…' : 'Save'}
                </button>
                <p className="rsp-link-note">{linkFor.title}</p>
              </>)}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}


/* ═══════════ Groups ═══════════ */
/*
 * Texting's groups: who is in each, the approval for New, and the deacon check.
 * Groups are made in one place, the Groups page (user, 2026-10-26: "How can we
 * minimize the different routes of creating groups"), so there is no New group
 * here; a group made there for texting shows up here.
 */
function Groups({ groups, members, contacts = [], deacons = null, reload }) {

  /*
   * Approval for everyone still in New. Nothing is sent from the row itself —
   * the wording is shown first, and only Send in that dialog texts anybody.
   */
  const [approve, setApprove] = useState(null);
  const [sending, setSending] = useState(false);
  const [canSend, setCanSend] = useState(() => windowOpen());
  useEffect(() => {
    const t = setInterval(() => setCanSend(windowOpen()), 60_000);
    return () => clearInterval(t);
  }, []);
  /* Scheduled texting maintenance greys out Send Approval. */
  const paused = useMaintenance();

  const waiting = g => {
    const ids = new Set(members.filter(m => m.group_id === g.id).map(m => m.contact_id));
    return contacts.filter(c => ids.has(c.id) && String(c.phone || '').trim() && !c.opted_out);
  };

  /*
   * The Deacons texting group against the member directory. Deacon texts only
   * reach numbers that belong to a deacon in the directory, so anyone who does
   * not line up is shown here, by name, where it can be fixed — rather than
   * being quietly left out of every deacon message.
   */
  const deaconCheck = useMemo(() => {
    const g = groups.find(isDeaconsGroup);
    if (!g || !deacons) return null;
    const ids = new Set(members.filter(m => m.group_id === g.id).map(m => m.contact_id));
    const inGroup = contacts.filter(c => ids.has(c.id));
    const dirPhones = new Set(deacons.map(d => d.phone10).filter(p => p.length === 10));
    const groupPhones = new Set(inGroup.filter(c => !c.opted_out).map(c => normPhone(c.phone)));
    return {
      groupId: g.id,
      notDeacons: inGroup.filter(c => !dirPhones.has(normPhone(c.phone))).map(c => c.name || formatPhone(c.phone)),
      unreachable: deacons.filter(d => d.phone10.length !== 10 || !groupPhones.has(d.phone10)).map(d => d.name),
    };
  }, [groups, members, contacts, deacons]);

  function openApprove(g) {
    const who = waiting(g);
    const { ok, held } = splitByHours(who.map(c => ({ ...c, phone: c.phone })));
    setApprove({ group: g, who: ok, held, body: DISCLOSURE_DEFAULT, sent: null, error: '' });
  }

  async function sendApproval() {
    const body = String(approve?.body ?? '').trim();
    if (paused || sending || !approve?.who?.length || !body) return;

    /* Re-checked at the moment of sending: leaving this dialog open across five
       o'clock would otherwise turn a legal send into an illegal one. */
    const { ok, held } = splitByHours(approve.who);
    if (!ok.length) { setApprove(a => ({ ...a, who: [], held: [...a.held, ...held] })); return; }

    if (!(await confirmDialog({
      title: `Send approval to ${ok.length} ${ok.length === 1 ? 'person' : 'people'}?`,
      message: `"${withStopLine(body)}"`,
      confirmLabel: `Send to ${ok.length}`,
    }))) return;

    setSending(true);
    const res = await sendBroadcast(ok, withStopLine(body), 'Approval', undefined, targetSpec(approve.group.id));
    /*
     * Only the people whose approval actually went out leave New. This cleared
     * everyone in the batch whenever at least one text succeeded, so a landline
     * or a refused number joined the regular list without ever being told.
     * Anyone held back by the hour, or not reached, stays for next time.
     */
    const reached = reachedPhones(ok, res);
    const told = ok.filter(c => reached.has(normPhone(c.phone)));
    if (told.length) await clearApproved(approve.group.id, told.map(c => c.id));
    setSending(false);
    const sum = sendSummary(res);
    setApprove(a => ({ ...a, sent: told.length, notSent: ok.length - told.length, error: sum.reason }));
    reload();
  }

  async function remove(g) {
    if (!(await confirmDialog({ message: `Delete group "${g.name}"? Contacts are kept.` }))) return;
    await deleteGroup(g.id); reload();
  }
  return (
    <div className="adm-panel">
      <div className="adm-panel-head"><h2>Groups</h2></div>
      <p className="sms-group-where">
        New groups are made on the <Link to="/groups">Groups</Link> page. Choose Texting there, and the group shows up here.
      </p>
      <div className="sms-group-list">
        {groups.map(g => (
          <div key={g.id} className="sms-group-row">
            <div className="sms-group-info">
              <div className="sms-group-icon"><Icon d={P.layers} size={18} /></div>
              <div>
                <span className="adm-user-name">{g.name}</span>
                <span className="adm-user-email">
                  {members.filter(m => m.group_id === g.id).length} contacts
                  {g.name === NEW_GROUP && ' · waiting to be told they are on the list'}
                </span>
                {deaconCheck?.groupId === g.id && (deaconCheck.notDeacons.length > 0 || deaconCheck.unreachable.length > 0) && (
                  <span className="sms-group-check">
                    {deaconCheck.notDeacons.length > 0 && (
                      <span>
                        <b>Not getting deacon texts:</b> {deaconCheck.notDeacons.join(', ')} — this number
                        isn&rsquo;t a deacon&rsquo;s in the member directory.
                      </span>
                    )}
                    {deaconCheck.unreachable.length > 0 && (
                      <span>
                        <b>Deacons who can&rsquo;t be texted:</b> {deaconCheck.unreachable.join(', ')} — no matching
                        number in this group, so their families get no alerts.
                      </span>
                    )}
                  </span>
                )}
              </div>
            </div>
            {g.name === NEW_GROUP && waiting(g).length > 0 && (
              <button className="sms-approve-btn" onClick={() => openApprove(g)} disabled={!!paused || !canSend}
                title={paused ? maintenanceLabel(paused) : canSend ? '' : `Texts can only go out between ${WINDOW_LABEL}`}>
                <Icon d={P.send} size={15} />Send Approval
              </button>
            )}
            <button className="adm-menu-btn" onClick={() => remove(g)} style={{ fontSize: 15 }}>×</button>
          </div>
        ))}
        {groups.length === 0 && <div className="adm-empty">No groups yet. Make one on the Groups page, then put contacts in it.</div>}
      </div>
      <p className="sms-group-note">Assign contacts to groups from the <strong>Contacts</strong> tab (edit a contact).</p>

      {approve && (
        <div className="modal-overlay" onClick={() => setApprove(null)}>
          <div className="modal sheet rsp-remind" onClick={e => e.stopPropagation()}>
            <div className="modal-head">
              <h2>Send approval</h2>
              <button className="modal-x" onClick={() => setApprove(null)}><Icon d={P.close} size={20} /></button>
            </div>

            {approve.sent !== null ? (
              <div className="modal-body">
                <div className="rsp-remind-done">
                  <span className={`rsp-remind-tick ${approve.sent ? '' : 'none'}`}>
                    <Icon d={approve.sent ? P.check : P.shield} size={26} />
                  </span>
                  <p className="rsp-remind-num">{approve.sent}</p>
                  <p className="rsp-remind-cap">
                    {!approve.sent
                      ? 'Nobody was told — they stay in New'
                      : `${approve.sent === 1 ? 'person told' : 'people told'} — on the regular list now`}
                    {approve.sent > 0 && approve.notSent > 0 && ` · ${approve.notSent} still in New`}
                  </p>
                  {approve.error && <p className="rsp-remind-err">{approve.error}</p>}
                </div>
              </div>
            ) : approve.who.length === 0 ? (
              <div className="modal-body">
                <p className="rsp-remind-none">
                  {approve.held.length
                    ? `It is outside ${WINDOW_LABEL} where all ${approve.held.length} of them live, so nobody can be texted right now.`
                    : 'Everyone in New has already been told.'}
                </p>
              </div>
            ) : (<>
              <div className="modal-body">
                <p className="rsp-remind-num">{approve.who.length}</p>
                <p className="rsp-remind-cap">
                  {approve.who.length === 1 ? 'person will be told' : 'people will be told'} they are on the text list
                </p>

                <textarea className="rsp-remind-msg" value={approve.body}
                  onChange={e => setApprove(a => ({ ...a, body: e.target.value }))}
                  ref={el => { if (el) { el.style.height = 'auto'; el.style.height = `${el.scrollHeight}px`; } }}
                  aria-label="Approval message" />

                {/* Appended by the sender, not typed into the box — carriers
                    require it and it must not be edited away by accident. */}
                <p className="sms-stop-line"><Icon d={P.lock} size={13} />{STOP_LINE}</p>

                <div className="rsp-remind-msg-meta">
                  {approve.body.trim() !== DISCLOSURE_DEFAULT && (
                    <button type="button" className="rsp-remind-reset"
                      onClick={() => setApprove(a => ({ ...a, body: DISCLOSURE_DEFAULT }))}>Reset</button>
                  )}
                  <span className={smsSegments(withStopLine(approve.body)).segments > 1 ? 'warn' : ''}>
                    {smsSegments(withStopLine(approve.body)).len} characters ·{' '}
                    {smsSegments(withStopLine(approve.body)).segments} segment{smsSegments(withStopLine(approve.body)).segments === 1 ? '' : 's'}
                  </span>
                </div>

                {approve.held.length > 0 && (
                  <ul className="rsp-remind-skip">
                    <li><b>{approve.held.length}</b> outside {WINDOW_LABEL} where they live — they stay in New</li>
                  </ul>
                )}
                <p className="rsp-remind-note">
                  Sending this is what moves them onto the regular contact list.
                </p>
              </div>

              <div className="rsp-remind-foot">
                {paused && <p className="maintenance-note" role="status">{maintenanceLabel(paused)}</p>}
                <button className="rsp-act" onClick={() => setApprove(null)}>Cancel</button>
                <button className="btn-primary" onClick={sendApproval}
                        disabled={!!paused || sending || !approve.body.trim()}>
                  {sending ? 'Sending…' : `Send to ${approve.who.length}`}
                </button>
              </div>
            </>)}
          </div>
        </div>
      )}
    </div>
  );
}

function toast(msg) {
  const el = document.createElement('div');
  el.className = 'adm-toast';
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; setTimeout(() => el.remove(), 300); }, 2400);
}

/*
 * What a poll will accept, read back from the message as written.
 *
 * The options are parsed out of the text, so a numbered list that does not
 * parse — a stray line break, "Reply 1 for yes" written as a sentence — records
 * nobody's answer. Better to see that while composing than to discover it from
 * a week of replies that went nowhere.
 */
function PollPreview({ body }) {
  const opts = pollOptions(body || '');
  if (!String(body || '').trim()) return null;
  return (
    <div className="sms-poll">
      {opts.length >= 2 ? (
        <>
          <p className="sms-poll-h">Replies will be recorded as:</p>
          <ul className="sms-poll-list">
            {opts.map(o => <li key={o.n}><b>{o.n}</b>{o.label}</li>)}
          </ul>
        </>
      ) : (
        <p className="sms-poll-warn">
          No numbered options found. Put each choice on its own line, like
          {' '}<code>[1] Immediately</code>. Until then replies are recorded as ordinary messages.
        </p>
      )}
    </div>
  );
}
