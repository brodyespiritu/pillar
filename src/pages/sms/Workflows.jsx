import { useEffect, useMemo, useRef, useState } from 'react';
import { P, Icon } from '../../lib/icons';
import { confirmDialog, alertDialog } from '../../lib/dialog';
import { fetchMembers } from '../../lib/care';
import { fetchChurchMembers } from '../../lib/members';
import { formatPhone } from '../../lib/conversations';
import { fetchContacts, fetchGroups, fetchMemberships, sendSummary } from '../../lib/broadcast';
import { sendProspectSms } from '../../lib/sms';
import {
  STARTS, WHO, EVENTS, SOURCES, REPLIES, TOKENS, REPLY_TOKEN, newWorkflow, newReplyStep, fillTemplate,
  describe, groupPeople, waitingDrafts, last10,
  fetchWorkflows, fetchWorkflowRuns, fetchWorkflowReplies, saveWorkflow, deleteWorkflow, recordRun,
} from '../../lib/workflows';
import PillMenu from './PillMenu';

/* Who a workflow watches, worded to start its "When" sentence. */
const WHO_SAID = WHO.map(o => ({
  ...o,
  label: { anyone: 'Anyone on the Care List', directory: 'Anyone in the Directory', people: 'One of these people', groups: 'Someone in these groups' }[o.key] || o.label,
}));
import './Workflows.css';

/*
 * The Workflow section of the texting page (user, 2026-10-20). A blank page
 * with a + until the first one exists; + offers the starting points. Each
 * workflow is a "When" — who it watches and what happens to them — and its
 * texts: a first text, and follow-ups for when somebody replies. Who each text
 * goes to is picked from the Directory and the texting groups, several at a
 * time. Everything changeable at any time, saved as it changes.
 *
 * Nothing sends by itself. "Waiting for you" lists each text a workflow has
 * drafted; each is sent (edited or not) or skipped by hand.
 */
export default function Workflows({ owner, onSent, onWaiting }) {
  const [flows, setFlows] = useState(null);       // null while loading
  const [missing, setMissing] = useState(false);
  const [runs, setRuns] = useState([]);
  const [members, setMembers] = useState([]);
  const [directory, setDirectory] = useState([]);
  const [contacts, setContacts] = useState([]);
  const [groups, setGroups] = useState([]);
  const [memberships, setMemberships] = useState([]);
  const [replies, setReplies] = useState([]);
  const [choosing, setChoosing] = useState(false);
  const [openId, setOpenId] = useState(null);

  async function load() {
    const [w, r, m, d, c, g, gm] = await Promise.all([
      fetchWorkflows(), fetchWorkflowRuns(),
      fetchMembers().catch(() => []), fetchChurchMembers('id, name, phone').catch(() => ({ rows: [] })),
      fetchContacts().catch(() => ({ rows: [] })), fetchGroups().catch(() => ({ rows: [] })), fetchMemberships().catch(() => []),
    ]);
    setFlows(w.rows); setMissing(w.missing); setRuns(r); setMembers(m || []);
    setDirectory(d.rows || []); setContacts(c.rows || []); setGroups(g.rows || []); setMemberships(gm || []);
    setReplies(await fetchWorkflowReplies(r));
  }
  useEffect(() => { load(); }, []);

  const ctx = useMemo(() => ({ directory, contacts, memberships }), [directory, contacts, memberships]);

  /* Names for ids, for sentences and chips. */
  const names = useMemo(() => {
    const people = new Map(directory.map(d => [d.id, d.name]));
    const grp = new Map(groups.map(g => [g.id, g.name]));
    return { person: id => people.get(id) || 'Someone', group: id => grp.get(id) || 'A group' };
  }, [directory, groups]);

  const waiting = useMemo(
    () => waitingDrafts({ workflows: flows || [], runs, members, directory, contacts, memberships, replies }),
    [flows, runs, members, directory, contacts, memberships, replies],
  );
  useEffect(() => { onWaiting?.(waiting.length); }, [waiting.length]);   // eslint-disable-line react-hooks/exhaustive-deps

  async function start(s) {
    setChoosing(false);
    try {
      const saved = await saveWorkflow(newWorkflow(s));
      setFlows(f => [...(f || []), saved]);
      setOpenId(saved.id);
    } catch (e) { alertDialog(`Couldn't make the workflow: ${e.message}`); }
  }

  function changed(updated) {
    setFlows(f => f.map(x => (x.id === updated.id ? updated : x)));
  }

  async function remove(w) {
    if (!(await confirmDialog({ message: `Delete “${w.name || 'this workflow'}”? Anything it has drafted goes with it.`, danger: true }))) return;
    try { await deleteWorkflow(w.id); setFlows(f => f.filter(x => x.id !== w.id)); }
    catch (e) { alertDialog(`Couldn't delete it: ${e.message}`); }
  }

  async function decided(item, status, sentTo = []) {
    const row = await recordRun({ workflowId: item.workflow.id, sourceId: item.sourceId, step: item.stepKey, status, sentTo, userId: owner });
    setRuns(r => [...r, row]);
  }

  if (flows === null) return <p className="wf-loading">Loading…</p>;

  if (missing) {
    return (
      <div className="adm-placeholder">
        <div className="adm-placeholder-icon"><Icon d={P.repeat} size={28} /></div>
        <h2>Set up Workflows</h2>
        <p>Run <strong>supabase/sms-workflows.sql</strong> to turn on texting workflows.</p>
      </div>
    );
  }

  return (
    <div className="wf">
      <header className="wf-head">
        <div>
          <h2 className="wf-title">Workflow</h2>
          <p className="wf-sub">If something happens in Pillar, the texts you set up are drafted for you. Nothing sends until you send it.</p>
        </div>
        {flows.length > 0 && (
          <button type="button" className="wf-add" onClick={() => setChoosing(c => !c)} aria-expanded={choosing}
            aria-label="New workflow">
            <Icon d={P.plus} size={22} />
          </button>
        )}
      </header>

      {waiting.length > 0 && (
        <section className="wf-waiting" aria-labelledby="wf-waiting-h">
          <h3 id="wf-waiting-h" className="wf-h3">Waiting for you <span>{waiting.length}</span></h3>
          {waiting.map(item => (
            <Draft key={item.key} item={item} onDecided={decided} onSent={onSent} />
          ))}
        </section>
      )}

      {flows.length === 0 && !choosing ? (
        <div className="wf-empty">
          <button type="button" className="wf-add big" onClick={() => setChoosing(true)} aria-label="New workflow">
            <Icon d={P.plus} size={34} />
          </button>
          <p>Make a workflow</p>
        </div>
      ) : null}

      {choosing && (
        <section className="wf-choose" aria-labelledby="wf-choose-h">
          <div className="wf-choose-top">
            <h3 id="wf-choose-h" className="wf-h3">Start when…</h3>
            <button type="button" className="wf-icon" onClick={() => setChoosing(false)} aria-label="Close">
              <Icon d={P.close} size={18} />
            </button>
          </div>
          <div className="wf-starts">
            {STARTS.map(s => (
              <button key={s.key} type="button" className="wf-start" onClick={() => start(s)}>
                <span className="wf-start-ic"><Icon d={s.trigger.event === 'note' ? P.edit : P.heart} size={20} /></span>
                <span className="wf-start-t">{s.title}</span>
                <span className="wf-start-s">{s.sub}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      <div className="wf-list">
        {flows.map(w => (
          <Flow key={w.id} flow={w} open={openId === w.id} names={names} directory={directory} groups={groups} ctx={ctx}
            onToggle={() => setOpenId(id => (id === w.id ? null : w.id))}
            onChange={changed} onDelete={() => remove(w)} />
        ))}
      </div>
    </div>
  );
}

/*
 * One workflow, laid out as it runs: When, then the first text, then each
 * follow-up. Every change shows at once and saves itself shortly after.
 */
function Flow({ flow, open, names, directory, groups, ctx, onToggle, onChange, onDelete }) {
  const [draft, setDraft] = useState(flow);
  const [saving, setSaving] = useState('');   // '' | 'saving' | 'saved' | error text
  const [picker, setPicker] = useState(null); // { mode, title, allowPerson, value, apply }
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);

  function edit(next, now = false) {
    setDraft(next);
    onChange(next);
    clearTimeout(timer.current);
    setSaving('saving');
    timer.current = setTimeout(async () => {
      try { await saveWorkflow(next); setSaving('saved'); }
      catch (e) { setSaving(`Not saved: ${e.message}`); }
    }, now ? 0 : 600);
  }
  const setTrigger = patch => edit({ ...draft, trigger: { ...draft.trigger, ...patch } });
  const steps = draft.action.steps;
  const setStep = (id, patch) => edit({ ...draft, action: { steps: steps.map(s => (s.id === id ? { ...s, ...patch } : s)) } });
  const addFollow = () => edit({ ...draft, action: { steps: [...steps, newReplyStep()] } });
  const removeStep = id => edit({ ...draft, action: { steps: steps.filter(s => s.id !== id) } });

  function toggleOn() {
    /* Only what happens after it is switched on is drafted, so turning one on
       never fills the page with everyone already on the Care List. */
    edit(draft.enabled ? { ...draft, enabled: false } : { ...draft, enabled: true, enabled_at: new Date().toISOString() }, true);
  }

  const t = draft.trigger;
  const since = draft.enabled_at ? new Date(draft.enabled_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '';
  const first = steps.find(s => s.when === 'start');
  const follows = steps.filter(s => s.when === 'reply');

  return (
    <article className={`wf-flow${open ? ' open' : ''}${draft.enabled ? ' on' : ''}`}>
      <div className="wf-flow-top">
        {open ? (
          <div className="wf-flow-name">
            <input className="wf-flow-title" value={draft.name || ''} onChange={e => edit({ ...draft, name: e.target.value })}
              placeholder="Untitled workflow" aria-label="Name" />
            <span className="wf-flow-desc">{describe(draft, names)}</span>
          </div>
        ) : (
          <button type="button" className="wf-flow-name" onClick={onToggle} aria-expanded={false}>
            <span className="wf-flow-title">{draft.name || 'Untitled workflow'}</span>
            <span className="wf-flow-desc">{describe(draft, names)}</span>
          </button>
        )}
        <label className="wf-switch">
          <input type="checkbox" checked={!!draft.enabled} onChange={toggleOn} />
          <span className="wf-switch-track" aria-hidden="true"><span /></span>
          <span className="wf-switch-label">{draft.enabled ? 'On' : 'Off'}</span>
        </label>
        <button type="button" className={`wf-icon wf-fold${open ? ' open' : ''}`} onClick={onToggle} aria-expanded={open}
          aria-label={open ? 'Close' : 'Edit'}>
          <Icon d={P.chevron} size={18} />
        </button>
      </div>

      {open && (
        <div className="wf-flow-body">
          {/* ── When ── */}
          <div className="wf-row">
            <span className="wf-row-l">When</span>
            <div className="wf-row-c">
              <p className="wf-sentence">
                <PillMenu ariaLabel="Who" className="wf-pill" value={t.who} onChange={v => setTrigger({ who: v })} options={WHO_SAID} chevron />
                <PillMenu ariaLabel="What happens" className="wf-pill" value={t.event} onChange={v => setTrigger({ event: v })} options={EVENTS} chevron />
                <PillMenu ariaLabel="Where" className="wf-pill" value={t.source} onChange={v => setTrigger({ source: v })} options={SOURCES} chevron />
              </p>
              {t.who === 'people' && (
                <Chips
                  items={t.people.map(id => ({ key: id, label: names.person(id) }))}
                  empty="Nobody chosen yet"
                  onRemove={id => setTrigger({ people: t.people.filter(x => x !== id) })}
                  addLabel="Add people"
                  onAdd={() => setPicker({
                    mode: 'people', title: 'Who should this watch?',
                    value: t.people.map(id => ({ type: 'member', id })),
                    apply: v => setTrigger({ people: v.filter(r => r.type === 'member').map(r => r.id) }),
                  })} />
              )}
              {t.who === 'groups' && (
                <Chips
                  items={t.groups.map(id => ({ key: id, label: names.group(id) }))}
                  empty="No groups chosen yet"
                  onRemove={id => setTrigger({ groups: t.groups.filter(x => x !== id) })}
                  addLabel="Add groups"
                  onAdd={() => setPicker({
                    mode: 'groups', title: 'Watch people in which groups?',
                    value: t.groups.map(id => ({ type: 'group', id })),
                    apply: v => setTrigger({ groups: v.filter(r => r.type === 'group').map(r => r.id) }),
                  })} />
              )}
            </div>
          </div>

          {/* ── The first text ── */}
          {first && (
            <Step label="Then" step={first} names={names} ctx={ctx}
              onChange={patch => setStep(first.id, patch)} onPick={setPicker} />
          )}

          {/* ── Follow-ups ── */}
          {follows.map(s => (
            <Step key={s.id} label="Reply" step={s} names={names} ctx={ctx} reply
              onChange={patch => setStep(s.id, patch)} onPick={setPicker} onRemove={() => removeStep(s.id)} />
          ))}

          <div className="wf-row">
            <span className="wf-row-l" />
            <div className="wf-row-c">
              <button type="button" className="wf-link" onClick={addFollow}>
                <Icon d={P.plus} size={15} />Add a text for when someone replies
              </button>
            </div>
          </div>

          <div className="wf-flow-foot">
            <span className="wf-state">
              {draft.enabled ? `On since ${since}. New matches wait above for you to send.` : 'Off. Nothing is drafted.'}
              {saving === 'saving' ? ' Saving…' : saving === 'saved' ? ' Saved.' : saving ? ` ${saving}` : ''}
            </span>
            <button type="button" className="wf-delete" onClick={onDelete}><Icon d={P.trash} size={15} />Delete</button>
          </div>
        </div>
      )}

      {picker && (
        <Picker {...picker} directory={directory} groups={groups} ctx={ctx}
          onClose={() => setPicker(null)}
          onDone={v => { picker.apply(v); setPicker(null); }} />
      )}
    </article>
  );
}

/*
 * A text in a workflow, as one line of the flow: who it goes to, what it says,
 * and how it reads for an example person. A reply step also says which reply.
 */
function Step({ label, step, names, ctx, reply = false, onChange, onPick, onRemove }) {
  const field = useRef(null);
  const tokens = reply ? [...TOKENS, REPLY_TOKEN] : TOKENS;

  function insertToken(token) {
    const el = field.current;
    const body = step.body || '';
    const at = el ? el.selectionStart : body.length;
    const end = el ? el.selectionEnd : body.length;
    onChange({ body: body.slice(0, at) + token + body.slice(end) });
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(at + token.length, at + token.length); });
  }

  const chips = step.to.map(r => ({
    key: r.type === 'person' ? 'person' : `${r.type}:${r.id}`,
    label: r.type === 'person' ? 'That person'
      : r.type === 'member' ? names.person(r.id)
      : `${names.group(r.id)} · ${groupPeople(r.id, ctx).length}`,
  }));
  const example = fillTemplate(step.body, { name: 'Jane Smith', reason: 'surgery', reply: 'Yes please' });
  const toTitle = reply ? 'Send the reply text to…' : 'Send the first text to…';

  return (
    <div className="wf-row">
      <span className="wf-row-l">{label}</span>
      <div className="wf-row-c">
        {reply && (
          <div className="wf-sentence">
            <span>If someone it went to</span>
            <PillMenu ariaLabel="Which reply" className="wf-pill" value={step.reply} onChange={v => onChange({ reply: v })} options={REPLIES} chevron />
            <button type="button" className="wf-icon wf-remove" onClick={onRemove} aria-label="Remove this reply text"><Icon d={P.trash} size={16} /></button>
          </div>
        )}
        <Chips lead="Text" items={chips} empty="nobody yet"
          onRemove={key => onChange({ to: step.to.filter(r => (r.type === 'person' ? 'person' : `${r.type}:${r.id}`) !== key) })}
          addLabel="Add people or groups"
          onAdd={() => onPick({ mode: 'recipients', allowPerson: true, title: toTitle, value: step.to, apply: v => onChange({ to: v }) })} />
        <textarea ref={field} rows={3} value={step.body || ''} onChange={e => onChange({ body: e.target.value })}
          aria-label={reply ? 'The reply text' : 'The first text'} />
        <div className="wf-tokens">
          <span>Insert</span>
          {tokens.map(t => (
            <button key={t.key} type="button" className="wf-link" onClick={() => insertToken(t.key)}>{t.label}</button>
          ))}
        </div>
        <p className="wf-example"><span>Example:</span> {example}</p>
      </div>
    </div>
  );
}

/* Chosen people and groups as removable chips, with a button to add more. */
function Chips({ lead = '', items, empty, onRemove, addLabel, onAdd }) {
  return (
    <div className="wf-chips">
      {lead && <span className="wf-chips-lead">{lead}</span>}
      {items.length === 0 && <span className="wf-chips-empty">{empty}</span>}
      {items.map(it => (
        <span key={it.key} className="wf-chip">
          {it.label}
          <button type="button" onClick={() => onRemove(it.key)} aria-label={`Remove ${it.label}`}><Icon d={P.close} size={12} /></button>
        </span>
      ))}
      <button type="button" className="wf-link" onClick={onAdd}><Icon d={P.plus} size={15} />{addLabel}</button>
    </div>
  );
}

/*
 * Choosing people and groups — as many as wanted at once: tick them, then Done.
 * `mode` is 'people' (the Directory), 'groups' (texting groups), or
 * 'recipients' (either, plus "That person" when it makes sense).
 */
function Picker({ mode, title, allowPerson = false, value = [], directory, groups, ctx, onClose, onDone }) {
  const [tab, setTab] = useState(mode === 'groups' ? 'groups' : 'people');
  const [q, setQ] = useState('');
  const keyOf = r => (r.type === 'person' ? 'person' : `${r.type}:${r.id}`);
  const [picked, setPicked] = useState(() => new Map(value.map(r => [keyOf(r), r])));
  const searchRef = useRef(null);
  useEffect(() => { searchRef.current?.focus(); }, [tab]);
  useEffect(() => {
    const esc = e => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', esc, true);
    return () => window.removeEventListener('keydown', esc, true);
  }, [onClose]);

  const needle = q.trim().toLowerCase();
  const rows = tab === 'people'
    ? directory.filter(d => !needle || String(d.name || '').toLowerCase().includes(needle) || last10(d.phone).includes(needle.replace(/\D/g, '') || '§'))
      .map(d => ({ r: { type: 'member', id: d.id }, name: d.name, sub: last10(d.phone).length === 10 ? formatPhone(d.phone) : 'No phone number' }))
    : groups.filter(g => !needle || String(g.name || '').toLowerCase().includes(needle))
      .map(g => { const n = groupPeople(g.id, ctx).length; return { r: { type: 'group', id: g.id }, name: g.name, sub: `${n} ${n === 1 ? 'person' : 'people'}` }; });

  const toggle = r => setPicked(m => { const n = new Map(m); const k = keyOf(r); if (n.has(k)) n.delete(k); else n.set(k, r); return n; });
  const allShown = rows.length > 0 && rows.every(x => picked.has(keyOf(x.r)));
  const toggleShown = () => setPicked(m => {
    const n = new Map(m);
    for (const x of rows) { const k = keyOf(x.r); if (allShown) n.delete(k); else n.set(k, x.r); }
    return n;
  });

  return (
    <div className="wf-modal-scrim" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="wf-modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="wf-modal-top">
          <h3 className="wf-h3">{title}</h3>
          <button type="button" className="wf-icon" onClick={onClose} aria-label="Close"><Icon d={P.close} size={18} /></button>
        </div>

        {allowPerson && (
          <label className="wf-pick-row self">
            <input type="checkbox" checked={picked.has('person')} onChange={() => toggle({ type: 'person' })} />
            <span className="wf-pick-name">That person<span>the one this is about</span></span>
          </label>
        )}

        {mode === 'recipients' && (
          <div className="wf-seg small" role="tablist" aria-label="Choose from">
            <button type="button" role="tab" aria-selected={tab === 'people'} className={tab === 'people' ? 'on' : ''} onClick={() => setTab('people')}>People</button>
            <button type="button" role="tab" aria-selected={tab === 'groups'} className={tab === 'groups' ? 'on' : ''} onClick={() => setTab('groups')}>Groups</button>
          </div>
        )}

        <label className="wf-search">
          <Icon d={P.search} size={16} />
          <input ref={searchRef} value={q} onChange={e => setQ(e.target.value)}
            placeholder={tab === 'people' ? 'Search the Directory' : 'Search groups'} aria-label="Search" />
        </label>

        <div className="wf-pick-bar">
          <span>{rows.length} {tab === 'people' ? (rows.length === 1 ? 'person' : 'people') : (rows.length === 1 ? 'group' : 'groups')}</span>
          {rows.length > 0 && <button type="button" onClick={toggleShown}>{allShown ? 'Clear these' : 'Select all shown'}</button>}
        </div>

        <div className="wf-pick-list">
          {rows.length === 0 && <p className="wf-pick-none">{needle ? `Nobody matches “${q.trim()}”.` : 'Nothing here yet.'}</p>}
          {rows.map(x => (
            <label key={keyOf(x.r)} className="wf-pick-row">
              <input type="checkbox" checked={picked.has(keyOf(x.r))} onChange={() => toggle(x.r)} />
              <span className="wf-pick-name">{x.name || 'Unnamed'}<span>{x.sub}</span></span>
            </label>
          ))}
        </div>

        <div className="wf-modal-foot">
          <span>{picked.size} chosen</span>
          <button type="button" className="wf-skip" onClick={onClose}>Cancel</button>
          <button type="button" className="wf-send" onClick={() => onDone([...picked.values()])}>Done</button>
        </div>
      </div>
    </div>
  );
}

/* A drafted text, ready to send to everyone on it — as it is, or after a change. */
function Draft({ item, onDecided, onSent }) {
  const [body, setBody] = useState(item.body);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const when = item.at ? new Date(item.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
  const what = item.stepKey === 'start'
    ? (item.workflow.trigger.event === 'note' ? 'New care note' : 'Added to the Care List')
    : `Replied “${String(item.reply || '').slice(0, 60)}”`;
  const n = item.recipients.length;

  async function send() {
    if (!n || !body.trim()) return;
    const who = n === 1 ? item.recipients[0].name || formatPhone(item.recipients[0].phone) : `${n} people`;
    if (!(await confirmDialog({ message: `Send this text to ${who}?` }))) return;
    setBusy(true); setError('');
    const res = await sendProspectSms(
      item.recipients.map(r => ({ to_number: r.phone, to_name: r.name, body: body.trim() })), 'Workflow');
    const r = sendSummary(res);
    if (r.sent) {
      await onDecided(item, 'sent', item.recipients.map(x => last10(x.phone)));
      if (r.notSent) alertDialog(`Sent to ${r.sent}; ${r.notSent} didn’t go: ${r.reason}`);
      onSent?.();
    } else { setError(r.reason || 'It didn’t send.'); setBusy(false); }
  }

  async function skip() {
    setBusy(true);
    try { await onDecided(item, 'skipped'); } catch (e) { setError(e.message); setBusy(false); }
  }

  return (
    <div className="wf-draft">
      <div className="wf-draft-top">
        <span className="wf-draft-who">{item.name}</span>
        <span className="wf-draft-meta">{what}{when ? ` · ${when}` : ''} · {item.workflow.name || 'Workflow'} · {item.stepKey === 'start' ? 'First text' : 'Reply text'}</span>
      </div>
      <div className="wf-draft-to">
        <span>To</span>
        {n === 0 ? <em>nobody with a number</em> : item.recipients.slice(0, 6).map(r => (
          <span key={r.phone} className="wf-chip small">{r.name || formatPhone(r.phone)}</span>
        ))}
        {n > 6 && <span className="wf-chip small">+{n - 6} more</span>}
      </div>
      {item.missing.length > 0 && <p className="wf-note">No number for {item.missing.join(', ')}.</p>}
      <textarea rows={2} value={body} onChange={e => setBody(e.target.value)} aria-label={`Text about ${item.name}`} />
      <div className="wf-draft-foot">
        <span className="wf-draft-err">{error}</span>
        <button type="button" className="wf-skip" onClick={skip} disabled={busy}>Skip</button>
        <button type="button" className="wf-send" onClick={send} disabled={busy || !n || !body.trim()}>
          <Icon d={P.send} size={15} />{n > 1 ? `Send to ${n}` : 'Send'}
        </button>
      </div>
    </div>
  );
}
