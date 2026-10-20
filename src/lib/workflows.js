import { supabase } from './supabase';

/*
 * Texting workflows (user, 2026-10-20). An if/then built on the texting page:
 *
 *   When   who it watches — anyone on the Care List, anyone in the Directory,
 *          chosen people, or people in chosen groups — and what happens to
 *          them (added to the Care List, or a new care note).
 *   Then   a first text, to any mix of that person, chosen people and groups;
 *          and as many follow-ups as wanted for when somebody replies to it
 *          (says yes, says no, or anything), each to its own people.
 *
 * Every part changeable at any time. Nothing sends by itself (the user's
 * choice: "ask staff first"): each step that comes due is drafted and waits on
 * the Workflow page until somebody sends it, edited or not, or skips it.
 * What is waiting is worked out here, from the Care List and the replies, each
 * time; only the workflows and each decision are stored
 * (supabase/sms-workflows.sql).
 */

/* The starting points offered when + is clicked. */
export const STARTS = [
  {
    key: 'cares-added',
    title: 'Someone is added to the Care List',
    sub: 'Then text them, or anyone you choose',
    trigger: { source: 'cares', event: 'added', who: 'directory' },
  },
  {
    key: 'cares-note',
    title: 'Someone gets a new care note',
    sub: 'When a visit, call or update is logged for them',
    trigger: { source: 'cares', event: 'note', who: 'directory' },
  },
];

export const WHO = [
  { key: 'anyone', label: 'Anyone on the Care List' },
  { key: 'directory', label: 'Anyone in the Directory' },
  { key: 'people', label: 'Chosen people' },
  { key: 'groups', label: 'People in groups' },
];
export const EVENTS = [
  { key: 'added', label: 'is added to' },
  { key: 'note', label: 'gets a new note in' },
];
export const SOURCES = [
  { key: 'cares', label: 'the Care List' },
];
export const REPLIES = [
  { key: 'yes', label: 'says yes' },
  { key: 'no', label: 'says no' },
  { key: 'any', label: 'replies at all' },
];

export const DEFAULT_BODY =
  '{name} has been added to Bethesda Cares for {care reason}. Would you like to share with your group?';
export const DEFAULT_CONFIRM = 'Thank you, {first name}. We’ll share with your group and be praying with you.';

/* What can be dropped into a text, filled in for the person it is about. */
export const TOKENS = [
  { key: '{name}', label: 'Name' },
  { key: '{first name}', label: 'First name' },
  { key: '{care reason}', label: 'Care reason' },
];
export const REPLY_TOKEN = { key: '{their reply}', label: 'Their reply' };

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

export function fillTemplate(body, { name = '', reason = '', reply = '' } = {}) {
  const first = String(name).trim().split(/\s+/)[0] || '';
  return String(body || '')
    .replace(/\{name\}/gi, name)
    .replace(/\{first name\}/gi, first)
    .replace(/\{care reason\}/gi, reason)
    .replace(/\{their reply\}/gi, reply);
}

const stepId = () => `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/*
 * A workflow in today's shape. The first ones saved had a single
 * { kind, to, body } action; they read as one first text to that person.
 */
export function normalize(w) {
  const t = w?.trigger || {};
  const a = w?.action || {};
  const steps = Array.isArray(a.steps) && a.steps.length
    ? a.steps
    : [{ id: 'start', when: 'start', to: [{ type: 'person' }], body: a.body || DEFAULT_BODY }];
  return {
    ...w,
    trigger: { source: 'cares', event: 'added', who: 'directory', people: [], groups: [], ...t },
    action: { steps: steps.map(s => ({ to: [], body: '', ...s })) },
  };
}

export function newWorkflow(start) {
  return {
    name: start.title,
    enabled: false,
    enabled_at: null,
    trigger: { ...start.trigger, people: [], groups: [] },
    action: { steps: [{ id: 'start', when: 'start', to: [{ type: 'person' }], body: DEFAULT_BODY }] },
  };
}

export const newReplyStep = () => ({ id: stepId(), when: 'reply', reply: 'yes', to: [{ type: 'person' }], body: DEFAULT_CONFIRM });

/* "When anyone in the Directory is added to the Care List: text that person, then 1 reply text." */
export function describe(w, names = {}) {
  const { trigger: t, action } = normalize(w);
  const who = t.who === 'people'
    ? (t.people.length === 1 ? names.person?.(t.people[0]) || 'a chosen person'
      : t.people.length ? `one of ${t.people.length} chosen people` : 'a chosen person')
    : t.who === 'groups'
      ? `someone in ${t.groups.length === 1 ? names.group?.(t.groups[0]) || 'a group' : t.groups.length ? `${t.groups.length} groups` : 'a chosen group'}`
      : t.who === 'anyone' ? 'anyone' : 'anyone in the Directory';
  const ev = EVENTS.find(e => e.key === t.event)?.label || '…';
  const first = action.steps.find(s => s.when === 'start');
  const follow = action.steps.filter(s => s.when === 'reply').length;
  return `When ${who} ${ev} the Care List, text ${recipientSummary(first?.to || [], names)}`
    + (follow ? `, then ${follow} reply text${follow === 1 ? '' : 's'}` : '');
}

export function recipientSummary(to = [], names = {}) {
  if (!to.length) return 'nobody yet';
  const parts = to.map(r => (r.type === 'person' ? 'that person'
    : r.type === 'member' ? names.person?.(r.id) || 'someone'
    : names.group?.(r.id) || 'a group'));
  return parts.length <= 2 ? parts.join(' and ') : `${parts.slice(0, 2).join(', ')} and ${parts.length - 2} more`;
}

/* ── Who is who ── */

export const last10 = p => String(p || '').replace(/\D/g, '').slice(-10);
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

/* Every phone in a texting group, with its name — opted-out contacts left off. */
export function groupPeople(groupId, { contacts = [], memberships = [] }) {
  const ids = new Set(memberships.filter(m => m.group_id === groupId).map(m => m.contact_id));
  return contacts.filter(c => ids.has(c.id) && !c.opted_out && last10(c.phone).length === 10)
    .map(c => ({ name: c.name || '', phone: c.phone }));
}

/*
 * A step's recipients as people with numbers, each number once. `missing` is
 * anyone chosen who has no number to text.
 */
export function resolveRecipients(to = [], subject, ctx) {
  const out = []; const missing = []; const seen = new Set();
  const add = (name, phone) => {
    const p = last10(phone);
    if (p.length !== 10) { missing.push(name || 'Someone'); return; }
    if (seen.has(p)) return;
    seen.add(p); out.push({ name: name || '', phone });
  };
  for (const r of to) {
    if (r.type === 'person') add(subject.name, subject.phone);
    else if (r.type === 'member') {
      const d = ctx.directory.find(x => x.id === r.id);
      if (d) add(d.name, d.phone);
    } else if (r.type === 'group') {
      for (const g of groupPeople(r.id, ctx)) add(g.name, g.phone);
    }
  }
  return { recipients: out, missing };
}

/* Is this care record someone the workflow is watching? */
function watches(t, care, person, ctx) {
  if (t.who === 'anyone') return true;
  if (t.who === 'directory') return !!person;
  if (t.who === 'people') return !!person && t.people.includes(person.id);
  if (t.who === 'groups') {
    const p = last10(person?.phone || care.phone);
    return p.length === 10 && t.groups.some(g => groupPeople(g, ctx).some(x => last10(x.phone) === p));
  }
  return false;
}

/* Yes, no, or neither — a reply read the plain way. */
const YES = /^\s*(y|ya|yes|yeah|yep|yup|sure|ok|okay|please|absolutely|of course|definitely|that'?s fine|go ahead)\b/i;
const NO = /^\s*(n|no|nope|nah|not now|no thanks|please don'?t|don'?t|rather not)\b/i;
export function replyMatches(want, body) {
  if (want === 'any') return true;
  if (want === 'no') return NO.test(body || '');
  return YES.test(body || '') && !NO.test(body || '');
}

/*
 * What is waiting. For each workflow that is on: a first text for everything
 * it matched since it was switched on, and a follow-up for every first text
 * that has had the reply a follow-up asks for. Anything sent or skipped stays
 * done. Newest first.
 */
export function waitingDrafts({ workflows = [], runs = [], members = [], directory = [], contacts = [], memberships = [], replies = [] }) {
  const ctx = { directory, contacts, memberships };
  const done = new Set(runs.map(r => `${r.workflow_id}|${r.source_id}|${r.step || 'start'}`));
  const byLog = new Map();
  for (const m of members) for (const l of m.contact_logs || []) byLog.set(l.id, m);
  const byId = new Map(members.map(m => [m.id, m]));
  const out = [];

  for (const raw of workflows) {
    const w = normalize(raw);
    if (!w.enabled || !w.enabled_at || w.trigger.source !== 'cares') continue;
    const first = w.action.steps.find(s => s.when === 'start');
    const follows = w.action.steps.filter(s => s.when === 'reply');

    const subjectOf = care => {
      const person = directoryMatch(care, directory);
      const phone = last10(person?.phone).length === 10 ? person.phone : care.phone;
      return { person, name: person?.name || care.full_name || '', phone, reason: careReason(care.category) };
    };

    /* First texts. */
    const events = [];
    for (const m of members) {
      if (w.trigger.event === 'added' && (m.created_at || '') >= w.enabled_at) events.push({ id: m.id, at: m.created_at, care: m });
      if (w.trigger.event === 'note') {
        for (const l of m.contact_logs || []) if ((l.created_at || '') >= w.enabled_at) events.push({ id: l.id, at: l.created_at, care: m });
      }
    }
    for (const ev of events) {
      if (!first || done.has(`${w.id}|${ev.id}|start`)) continue;
      const s = subjectOf(ev.care);
      if (!watches(w.trigger, ev.care, s.person, ctx)) continue;
      const { recipients, missing } = resolveRecipients(first.to, s, ctx);
      out.push({
        key: `${w.id}|${ev.id}|start`, workflow: w, step: first, stepKey: 'start', sourceId: ev.id, at: ev.at,
        name: s.name, reason: s.reason, recipients, missing,
        body: fillTemplate(first.body, { name: s.name, reason: s.reason }),
      });
    }

    /* Follow-ups: a reply from someone the first text went to, after it went. */
    if (!follows.length) continue;
    for (const run of runs) {
      if (run.workflow_id !== w.id || (run.step || 'start') !== 'start' || run.status !== 'sent') continue;
      const sentTo = new Set(run.sent_to || []);
      if (!sentTo.size) continue;
      const answer = replies
        .filter(r => sentTo.has(r.to10 || last10(r.to_number)) && (r.created_at || '') > (run.created_at || ''))
        .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))[0];
      if (!answer) continue;
      const care = byId.get(run.source_id) || byLog.get(run.source_id);
      if (!care) continue;
      const s = subjectOf(care);
      for (const step of follows) {
        const key = `reply:${step.id}`;
        if (done.has(`${w.id}|${run.source_id}|${key}`) || !replyMatches(step.reply, answer.body)) continue;
        const { recipients, missing } = resolveRecipients(step.to, s, ctx);
        out.push({
          key: `${w.id}|${run.source_id}|${key}`, workflow: w, step, stepKey: key, sourceId: run.source_id,
          at: answer.created_at, name: s.name, reason: s.reason, reply: answer.body, recipients, missing,
          body: fillTemplate(step.body, { name: s.name, reason: s.reason, reply: answer.body }),
        });
      }
    }
  }
  return out.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
}

/* ── Reading and saving ── */

const missingTable = e => /relation|does not exist|schema cache|PGRST205/i.test(e?.message || e?.code || '');

export async function fetchWorkflows() {
  const { data, error } = await supabase.from('sms_workflows').select('*').order('created_at', { ascending: true });
  if (error) return { rows: [], missing: missingTable(error) };
  return { rows: (data || []).map(normalize), missing: false };
}

export async function fetchWorkflowRuns() {
  const { data, error } = await supabase.from('sms_workflow_runs')
    .select('workflow_id, source_id, step, status, sent_to, created_at');
  return error ? [] : (data || []);
}

/* Replies from the numbers first texts went to, since the earliest of them. */
export async function fetchWorkflowReplies(runs) {
  const sent = runs.filter(r => (r.step || 'start') === 'start' && r.status === 'sent' && (r.sent_to || []).length);
  if (!sent.length) return [];
  const numbers = [...new Set(sent.flatMap(r => r.sent_to))];
  const since = sent.reduce((a, r) => (a < r.created_at ? a : r.created_at), sent[0].created_at);
  const { data, error } = await supabase.from('sms_messages')
    .select('to10, to_number, body, created_at')
    .eq('direction', 'in').in('to10', numbers).gte('created_at', since)
    .order('created_at', { ascending: true }).limit(1000);
  return error ? [] : (data || []);
}

/*
 * How many drafts are waiting — for the badge on the sidebar. Reads nothing
 * else unless a workflow is actually on, so the texting page stays quick.
 */
export async function countWaiting() {
  const w = await fetchWorkflows();
  if (!w.rows.some(x => x.enabled)) return 0;
  const [{ fetchMembers }, { fetchChurchMembers }, { fetchContacts, fetchMemberships }] = await Promise.all([
    import('./care'), import('./members'), import('./broadcast'),
  ]);
  const runs = await fetchWorkflowRuns();
  const [members, dir, contacts, memberships, replies] = await Promise.all([
    fetchMembers().catch(() => []), fetchChurchMembers('id, name, phone').catch(() => ({ rows: [] })),
    fetchContacts().catch(() => ({ rows: [] })), fetchMemberships().catch(() => []), fetchWorkflowReplies(runs),
  ]);
  return waitingDrafts({
    workflows: w.rows, runs, members: members || [], directory: dir.rows || [],
    contacts: contacts.rows || [], memberships, replies,
  }).length;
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
  return normalize(data);
}

export async function deleteWorkflow(id) {
  const { error } = await supabase.from('sms_workflows').delete().eq('id', id);
  if (error) throw new Error(error.message);
}

export async function recordRun({ workflowId, sourceId, step = 'start', status, sentTo = [], userId }) {
  const row = { workflow_id: workflowId, source_id: sourceId, step, status, sent_to: sentTo, decided_by: userId || null };
  const { data, error } = await supabase.from('sms_workflow_runs').insert(row).select().single();
  if (error && !/duplicate|unique/i.test(error.message || '')) throw new Error(error.message);
  return data || { ...row, created_at: new Date().toISOString() };
}
