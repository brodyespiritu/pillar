import { supabase } from './supabase';

/*
 * Texting workflows (user, 2026-10-20): an if/then built on the texting page —
 * "If [a person in the Directory] [is added to] [the Care List], then [text]
 * [that person]: …" — with every blank changeable at any time.
 *
 * A workflow never sends by itself (the user's choice: "ask staff first").
 * When its "if" happens, the text is drafted from the template and waits on
 * the Workflow page; a staff member sends it, edited or not, or skips it. What
 * is waiting is worked out here from the Care List each time — the only thing
 * stored is the workflow and each decision made (supabase/sms-workflows.sql).
 */

/* The starting points offered when + is clicked. */
export const STARTS = [
  {
    key: 'cares-added',
    title: 'Someone is added to the Care List',
    sub: 'When a person in the Directory is put on the Care List',
    trigger: { source: 'cares', event: 'added', who: 'directory' },
  },
  {
    key: 'cares-note',
    title: 'Someone gets a new care note',
    sub: 'When a visit, call or update is logged for them',
    trigger: { source: 'cares', event: 'note', who: 'directory' },
  },
];

/* The blanks in the sentence, and what each can be. */
export const WHO = [
  { key: 'directory', label: 'a person in the Directory' },
  { key: 'anyone', label: 'anyone' },
];
export const EVENTS = [
  { key: 'added', label: 'is added to' },
  { key: 'note', label: 'gets a new note in' },
];
export const SOURCES = [
  { key: 'cares', label: 'the Care List' },
];
export const ACTIONS = [
  { key: 'text', label: 'text' },
];
export const RECIPIENTS = [
  { key: 'person', label: 'that person' },
];

export const DEFAULT_BODY =
  '{name} has been added to Bethesda Cares for {care reason}. Would you like to share with your group?';

/* What can be dropped into the text, and filled in per person. */
export const TOKENS = [
  { key: '{name}', label: 'Name' },
  { key: '{first name}', label: 'First name' },
  { key: '{care reason}', label: 'Care reason' },
];

/*
 * The care reason is the care category, worded to sit in a sentence — never
 * the notes staff typed (the user's choice: "the care category").
 */
const REASONS = {
  Hospitalized: 'a hospital stay',
  Grieving: 'grief',
  'New Member': 'joining the church',
  Homebound: 'being homebound',
  Crisis: 'a difficult time',
  Pain: 'pain',
  Sick: 'illness',
  Cancer: 'cancer',
  'Prayer Request': 'prayer',
  'Follow Up': 'follow-up care',
  Surgery: 'surgery',
  'Test/Treatment': 'tests and treatment',
  Recovering: 'recovery',
  Other: 'care',
};
export const careReason = category => REASONS[category] || 'care';

export function fillTemplate(body, { name = '', reason = '' } = {}) {
  const first = String(name).trim().split(/\s+/)[0] || '';
  return String(body || '')
    .replace(/\{name\}/gi, name)
    .replace(/\{first name\}/gi, first)
    .replace(/\{care reason\}/gi, reason);
}

/* "If a person in the Directory is added to the Care List, text that person." */
export function describe(w) {
  const t = w?.trigger || {}; const a = w?.action || {};
  const pick = (list, k) => list.find(o => o.key === k)?.label || '…';
  return `If ${pick(WHO, t.who)} ${pick(EVENTS, t.event)} ${pick(SOURCES, t.source)}, ${pick(ACTIONS, a.kind)} ${pick(RECIPIENTS, a.to)}`;
}

export function newWorkflow(start) {
  return {
    name: start.title,
    enabled: false,
    enabled_at: null,
    trigger: { ...start.trigger },
    action: { kind: 'text', to: 'person', body: DEFAULT_BODY },
  };
}

/* ── Matching a care record to the Directory ── */

const last10 = p => String(p || '').replace(/\D/g, '').slice(-10);
const normName = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');

/*
 * The same person in the Directory: by phone first, then by name — but only a
 * name that belongs to one person, so a common name never texts the wrong one.
 */
export function directoryMatch(care, directory = []) {
  const p = last10(care?.phone);
  if (p.length === 10) {
    const byPhone = directory.find(d => last10(d.phone) === p);
    if (byPhone) return byPhone;
  }
  const n = normName(care?.full_name);
  if (!n) return null;
  const same = directory.filter(d => normName(d.name) === n);
  return same.length === 1 ? same[0] : null;
}

/*
 * What is waiting: for each workflow that is on, everything its "if" has
 * matched since it was switched on that nobody has sent or skipped yet.
 * Newest first.
 */
export function waitingDrafts({ workflows = [], runs = [], members = [], directory = [] }) {
  const done = new Set(runs.map(r => `${r.workflow_id}|${r.source_id}`));
  const out = [];
  for (const w of workflows) {
    if (!w.enabled || !w.enabled_at || w.trigger?.source !== 'cares') continue;
    const since = w.enabled_at;
    const events = [];
    for (const m of members) {
      if (w.trigger.event === 'added' && (m.created_at || '') >= since) events.push({ id: m.id, at: m.created_at, care: m });
      if (w.trigger.event === 'note') {
        for (const l of m.contact_logs || []) if ((l.created_at || '') >= since) events.push({ id: l.id, at: l.created_at, care: m });
      }
    }
    for (const ev of events) {
      if (done.has(`${w.id}|${ev.id}`)) continue;
      const person = directoryMatch(ev.care, directory);
      if (w.trigger.who === 'directory' && !person) continue;
      const name = person?.name || ev.care.full_name || '';
      const phone = last10(person?.phone).length === 10 ? person.phone : ev.care.phone;
      out.push({
        key: `${w.id}|${ev.id}`,
        workflow: w,
        sourceId: ev.id,
        at: ev.at,
        name,
        phone: last10(phone).length === 10 ? phone : null,
        reason: careReason(ev.care.category),
        body: fillTemplate(w.action?.body, { name, reason: careReason(ev.care.category) }),
      });
    }
  }
  return out.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
}

/*
 * How many drafts are waiting — for the badge on the sidebar. Reads nothing
 * else unless a workflow is actually on, so the texting page stays quick.
 */
export async function countWaiting() {
  const w = await fetchWorkflows();
  if (!w.rows.some(x => x.enabled)) return 0;
  const [{ fetchMembers }, { fetchChurchMembers }] = await Promise.all([import('./care'), import('./members')]);
  const [runs, members, dir] = await Promise.all([
    fetchWorkflowRuns(), fetchMembers().catch(() => []), fetchChurchMembers('id, name, phone').catch(() => ({ rows: [] })),
  ]);
  return waitingDrafts({ workflows: w.rows, runs, members: members || [], directory: dir.rows || [] }).length;
}

/* ── Saving ── */

const missingTable = e => /relation|does not exist|schema cache|PGRST205/i.test(e?.message || e?.code || '');

export async function fetchWorkflows() {
  const { data, error } = await supabase.from('sms_workflows').select('*').order('created_at', { ascending: true });
  if (error) return { rows: [], missing: missingTable(error) };
  return { rows: data || [], missing: false };
}

export async function fetchWorkflowRuns() {
  const { data, error } = await supabase.from('sms_workflow_runs').select('workflow_id, source_id, status, created_at');
  return error ? [] : (data || []);
}

export async function saveWorkflow(w) {
  const row = {
    name: w.name, enabled: !!w.enabled, enabled_at: w.enabled_at || null,
    trigger: w.trigger, action: w.action, updated_at: new Date().toISOString(),
  };
  const q = w.id
    ? supabase.from('sms_workflows').update(row).eq('id', w.id).select().single()
    : supabase.from('sms_workflows').insert(row).select().single();
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data;
}

export async function deleteWorkflow(id) {
  const { error } = await supabase.from('sms_workflows').delete().eq('id', id);
  if (error) throw new Error(error.message);
}

export async function recordRun({ workflowId, sourceId, status, userId }) {
  const { error } = await supabase.from('sms_workflow_runs')
    .insert({ workflow_id: workflowId, source_id: sourceId, status, decided_by: userId || null });
  if (error && !/duplicate|unique/i.test(error.message || '')) throw new Error(error.message);
}
