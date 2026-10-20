import { useEffect, useMemo, useRef, useState } from 'react';
import { P, Icon } from '../../lib/icons';
import { confirmDialog, alertDialog } from '../../lib/dialog';
import { fetchMembers } from '../../lib/care';
import { fetchChurchMembers } from '../../lib/members';
import { sendText, formatPhone } from '../../lib/conversations';
import { sendSummary } from '../../lib/broadcast';
import {
  STARTS, WHO, EVENTS, SOURCES, ACTIONS, RECIPIENTS, TOKENS, newWorkflow, fillTemplate, describe,
  waitingDrafts, fetchWorkflows, fetchWorkflowRuns, saveWorkflow, deleteWorkflow, recordRun,
} from '../../lib/workflows';
import PillMenu from './PillMenu';
import './Workflows.css';

/*
 * The Workflow section of the texting page (user, 2026-10-20). A blank page
 * with a + until the first one exists; + offers the starting points; each
 * workflow reads as a sentence whose blanks are menus, with its text below,
 * all of it changeable at any time and saved as it changes.
 *
 * Nothing sends by itself. Above the workflows, "Waiting for you" lists the
 * texts they have drafted; each is sent (edited or not) or skipped by hand.
 */
export default function Workflows({ owner, onSent, onWaiting }) {
  const [flows, setFlows] = useState(null);       // null while loading
  const [missing, setMissing] = useState(false);
  const [runs, setRuns] = useState([]);
  const [members, setMembers] = useState([]);
  const [directory, setDirectory] = useState([]);
  const [choosing, setChoosing] = useState(false);
  const [openId, setOpenId] = useState(null);

  async function load() {
    const [w, r, m, d] = await Promise.all([
      fetchWorkflows(), fetchWorkflowRuns(),
      fetchMembers().catch(() => []), fetchChurchMembers('id, name, phone').catch(() => ({ rows: [] })),
    ]);
    setFlows(w.rows); setMissing(w.missing); setRuns(r); setMembers(m || []); setDirectory(d.rows || []);
  }
  useEffect(() => { load(); }, []);

  const waiting = useMemo(
    () => waitingDrafts({ workflows: flows || [], runs, members, directory }),
    [flows, runs, members, directory],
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
    if (!(await confirmDialog({ message: `Delete “${w.name || describe(w)}”? Anything it has drafted goes with it.`, danger: true }))) return;
    try { await deleteWorkflow(w.id); setFlows(f => f.filter(x => x.id !== w.id)); }
    catch (e) { alertDialog(`Couldn't delete it: ${e.message}`); }
  }

  async function decided(item, status) {
    await recordRun({ workflowId: item.workflow.id, sourceId: item.sourceId, status, userId: owner });
    setRuns(r => [...r, { workflow_id: item.workflow.id, source_id: item.sourceId, status }]);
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
          <p className="wf-sub">If something happens in Pillar, a text is drafted for you. Nothing sends until you send it.</p>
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
          <Flow key={w.id} flow={w} open={openId === w.id}
            onToggle={() => setOpenId(id => (id === w.id ? null : w.id))}
            onChange={changed} onDelete={() => remove(w)} />
        ))}
      </div>
    </div>
  );
}

/*
 * One workflow: its sentence with menus for blanks, its text, and its switch.
 * Every change shows at once and saves itself shortly after.
 */
function Flow({ flow, open, onToggle, onChange, onDelete }) {
  const [draft, setDraft] = useState(flow);
  const [saving, setSaving] = useState('');   // '' | 'saving' | 'saved' | error text
  const timer = useRef(null);
  const field = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);

  function edit(patch, now = false) {
    const next = { ...draft, ...patch };
    setDraft(next);
    onChange(next);
    clearTimeout(timer.current);
    setSaving('saving');
    timer.current = setTimeout(async () => {
      try { await saveWorkflow(next); setSaving('saved'); }
      catch (e) { setSaving(`Not saved: ${e.message}`); }
    }, now ? 0 : 600);
  }
  const setTrigger = patch => edit({ trigger: { ...draft.trigger, ...patch } });
  const setAction = patch => edit({ action: { ...draft.action, ...patch } });

  function toggleOn() {
    /* Only what happens after it is switched on is drafted, so turning one on
       never fills the page with everyone already on the Care List. */
    edit(draft.enabled ? { enabled: false } : { enabled: true, enabled_at: new Date().toISOString() }, true);
  }

  function insertToken(token) {
    const el = field.current;
    const body = draft.action?.body || '';
    const at = el ? el.selectionStart : body.length;
    const end = el ? el.selectionEnd : body.length;
    setAction({ body: body.slice(0, at) + token + body.slice(end) });
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(at + token.length, at + token.length); });
  }

  const example = fillTemplate(draft.action?.body, { name: 'Jane Smith', reason: 'surgery' });
  const since = draft.enabled_at ? new Date(draft.enabled_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '';

  return (
    <article className={`wf-flow${open ? ' open' : ''}${draft.enabled ? ' on' : ''}`}>
      <div className="wf-flow-top">
        <button type="button" className="wf-flow-name" onClick={onToggle} aria-expanded={open}>
          <span className="wf-flow-title">{draft.name || 'Untitled workflow'}</span>
          <span className="wf-flow-desc">{describe(draft)}</span>
        </button>
        <label className="wf-switch">
          <input type="checkbox" checked={!!draft.enabled} onChange={toggleOn} />
          <span className="wf-switch-track" aria-hidden="true"><span /></span>
          <span className="wf-switch-label">{draft.enabled ? 'On' : 'Off'}</span>
        </label>
      </div>

      {open && (
        <div className="wf-flow-body">
          <label className="wf-field">
            <span className="wf-field-l">Name</span>
            <input value={draft.name || ''} onChange={e => edit({ name: e.target.value })} placeholder="Untitled workflow" />
          </label>

          <div className="wf-sentence">
            <span className="wf-word">If</span>
            <PillMenu ariaLabel="Who" className="wf-pill" value={draft.trigger?.who} onChange={v => setTrigger({ who: v })}
              options={WHO} chevron />
            <PillMenu ariaLabel="What happens" className="wf-pill" value={draft.trigger?.event} onChange={v => setTrigger({ event: v })}
              options={EVENTS} chevron />
            <PillMenu ariaLabel="Where" className="wf-pill" value={draft.trigger?.source} onChange={v => setTrigger({ source: v })}
              options={SOURCES} chevron />
          </div>
          <div className="wf-sentence">
            <span className="wf-word">then</span>
            <PillMenu ariaLabel="Do what" className="wf-pill" value={draft.action?.kind} onChange={v => setAction({ kind: v })}
              options={ACTIONS} chevron />
            <PillMenu ariaLabel="To whom" className="wf-pill" value={draft.action?.to} onChange={v => setAction({ to: v })}
              options={RECIPIENTS} chevron />
          </div>

          <label className="wf-field">
            <span className="wf-field-l">The text</span>
            <textarea ref={field} rows={3} value={draft.action?.body || ''} onChange={e => setAction({ body: e.target.value })} />
          </label>
          <div className="wf-tokens">
            <span>Add</span>
            {TOKENS.map(t => (
              <button key={t.key} type="button" className="wf-token" onClick={() => insertToken(t.key)}>{t.label}</button>
            ))}
          </div>
          <p className="wf-example"><span>For example</span>{example}</p>

          <div className="wf-flow-foot">
            <span className="wf-state">
              {draft.enabled ? `On since ${since}. New matches wait above for you to send.` : 'Off. Nothing is drafted.'}
              {saving === 'saving' ? ' Saving…' : saving === 'saved' ? ' Saved.' : saving ? ` ${saving}` : ''}
            </span>
            <button type="button" className="wf-delete" onClick={onDelete}><Icon d={P.trash} size={15} />Delete</button>
          </div>
        </div>
      )}
    </article>
  );
}

/* A drafted text, ready to send as it is or after a change. */
function Draft({ item, onDecided, onSent }) {
  const [body, setBody] = useState(item.body);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const when = item.at ? new Date(item.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
  const what = item.workflow.trigger?.event === 'note' ? 'New care note' : 'Added to the Care List';

  async function send() {
    if (!item.phone || !body.trim()) return;
    if (!(await confirmDialog({ message: `Send this text to ${item.name}?` }))) return;
    setBusy(true); setError('');
    const res = await sendText({ number: item.phone, name: item.name, body: body.trim(), status: 'Workflow' });
    const r = sendSummary(res);
    if (r.sent) { await onDecided(item, 'sent'); onSent?.(); }
    else { setError(r.reason || 'It didn’t send.'); setBusy(false); }
  }

  async function skip() {
    setBusy(true);
    try { await onDecided(item, 'skipped'); } catch (e) { setError(e.message); setBusy(false); }
  }

  return (
    <div className="wf-draft">
      <div className="wf-draft-top">
        <span className="wf-draft-who">{item.name}</span>
        <span className="wf-draft-meta">{what}{when ? ` · ${when}` : ''} · {item.workflow.name || 'Workflow'}</span>
      </div>
      <textarea rows={2} value={body} onChange={e => setBody(e.target.value)} aria-label={`Text to ${item.name}`} />
      <div className="wf-draft-foot">
        <span className="wf-draft-to">
          {item.phone ? `To ${formatPhone(item.phone)}` : 'No mobile number on file'}
          {error && <span className="wf-draft-err"> · {error}</span>}
        </span>
        <button type="button" className="wf-skip" onClick={skip} disabled={busy}>Skip</button>
        <button type="button" className="wf-send" onClick={send} disabled={busy || !item.phone || !body.trim()}>
          <Icon d={P.send} size={15} />Send
        </button>
      </div>
    </div>
  );
}
