// DEV ONLY. An in-memory stand-in for src/lib/supabase.js, swapped in by the `pillar-fixtures` plugin in
// vite.config.js — and only by `vite --mode fixtures` (npm run dev:fixtures). Real code keeps importing
// '../lib/supabase'; under the harness that import lands here, so no request ever reaches the church's
// Supabase project and nothing a tester does here reaches members' phones.
//
// It speaks the parts of supabase-js that Pillar uses (tests/fixtures.test.mjs keeps the list honest):
//   from(table) — select / insert / update / upsert(onConflict) / delete, the filters, order / limit /
//     range, single / maybeSingle; every step chainable AND awaitable; rows come back after .select()
//   rpc — verify_pin and set_pin say yes (any 4 digits unlock), app_touch is a quiet no-op, the update
//     popup's four (post / edit / take down / put back) work on its table
//   auth — already signed in as "Preview Admin" (an Admin, onboarded); sign out works, and a reload
//     signs back in
//   storage — uploads go to the dev server's memory (/__fixtures/media/…) so a dropped picture shows
//   channel / removeChannel — silent no-ops (Pillar's remote-control channel)
//   functions.invoke — refuses: edge functions are off here
//
// Everything lives in memory: a reload starts again from src/dev/fixtures/data.js.
import { FX, FIXTURE_USER, PILLAR_FIXTURES, clone, pic, tableSeed, wait } from './data.js';
import { cleanValues, diff, labelOf } from '../../../supabase/functions/_shared/infoUpdate.ts';
import {
  answersMatch, fakeNameQuestions, fakeQuestions, forPage, nameChoices, nameKey, nameLabels, nameQuestionsFor, questionsFor, sameName,
} from '../../../supabase/functions/_shared/infoQuestions.ts';

export { PILLAR_FIXTURES };

const db = tableSeed();
const rowsOf = (t) => (db[t] ||= []);

// the tables whose SQL a church may not have run yet — ?fx=nosetup makes them answer the way PostgREST does
const OPTIONAL = new Set(['app_media_series', 'app_media_featured', 'app_bulletin_slides', 'app_sermon_notes', 'app_page_headers', 'app_update_notice', 'app_refresh', 'app_test_popups']);
// what each table is unique on, beside its id (the constraints the libs turn into plain words)
const UNIQUE = {
  app_home_tiles: ['slot'],
  app_media_featured: ['item_id'],
  app_update_notice: ['platform'],
  app_page_headers: ['page'],
  app_sermon_notes: ['sermon_id'],
};
// tables keyed by something other than a generated id
const KEYED = { app_home_tiles: 'slot', app_media_featured: 'item_id', app_update_notice: 'platform', app_page_headers: 'page', app_refresh: 'part' };
// tables with `sort integer not null default 0`
const SORTED = new Set(['app_home_cards', 'app_media_series', 'app_media_featured', 'app_sermon_notes', 'app_bulletin_slides', 'church_groups', 'group_posts']);
// ON DELETE CASCADE, as the SQL has it
const CASCADE = { church_groups: [['group_posts', 'group_id']] };

const newId = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID()
  : `00000000-0000-4000-8000-${Math.random().toString(16).slice(2, 14).padEnd(12, '0')}`);
const nowIso = () => new Date().toISOString();
const pgError = (code, message, extra = {}) => ({ code, message, details: null, hint: null, ...extra });

/* ── filters ── */

const likeToRegex = (pattern, flags) => new RegExp(
  `^${String(pattern).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.')}$`, flags);
const same = (a, b) => (a == null && b == null) || String(a) === String(b);
const compare = (a, b) => {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true });
};

function test(op, value, arg) {
  switch (op) {
    case 'eq': return same(value, arg);
    case 'neq': return !same(value, arg);
    case 'gt': return value != null && compare(value, arg) > 0;
    case 'gte': return value != null && compare(value, arg) >= 0;
    case 'lt': return value != null && compare(value, arg) < 0;
    case 'lte': return value != null && compare(value, arg) <= 0;
    case 'like': return value != null && likeToRegex(arg).test(String(value));
    case 'ilike': return value != null && likeToRegex(arg, 'i').test(String(value));
    case 'is': return arg === null ? value == null : value === arg;
    case 'in': return (Array.isArray(arg) ? arg : []).some((x) => same(value, x));
    case 'contains':
      if (Array.isArray(value)) return (Array.isArray(arg) ? arg : [arg]).every((x) => value.some((v) => same(v, x)));
      if (value && typeof value === 'object') return Object.entries(arg || {}).every(([k, v]) => same(value[k], v));
      return value != null && String(value).includes(String(arg));
    case 'containedBy': return Array.isArray(value) && value.every((v) => (arg || []).some((x) => same(v, x)));
    case 'overlaps': return Array.isArray(value) && value.some((v) => (arg || []).some((x) => same(v, x)));
    default: return true;   // anything more exotic keeps the row, rather than hiding data
  }
}

// PostgREST's text form, for .filter() / .not() / .or(): 'is.null', 'eq.5', 'in.(a,b)'
function parseText(op, raw) {
  const s = String(raw);
  if (op === 'is') return s === 'null' ? null : s === 'true' ? true : s === 'false' ? false : raw;
  if (op === 'in') return typeof raw === 'string' ? s.replace(/^\(|\)$/g, '').split(',').map((x) => x.trim().replace(/^"|"$/g, '')) : raw;
  return raw;
}

/* ── the query builder: every step returns the builder, and awaiting it runs it ── */

class Query {
  constructor(table) {
    this.table = table;
    this.op = 'select';
    this.payload = null;
    this.options = {};
    this.filters = [];
    this.orders = [];
    this.lim = null;
    this.rng = null;
    this.returning = false;
    this.one = null;          // 'single' | 'maybe'
    this.countMode = null;
    this.head = false;
  }

  /* what to do */
  select(_columns = '*', { count, head } = {}) {
    if (this.op === 'select') { this.countMode = count || null; this.head = !!head; } else this.returning = true;
    return this;
  }
  insert(rows, options = {}) { this.op = 'insert'; this.payload = rows; this.options = options; return this; }
  update(patch, options = {}) { this.op = 'update'; this.payload = patch; this.options = options; return this; }
  upsert(rows, options = {}) { this.op = 'upsert'; this.payload = rows; this.options = options; return this; }
  delete(options = {}) { this.op = 'delete'; this.options = options; return this; }

  /* which rows */
  filter(column, op, value) { this.filters.push((r) => test(op, r[column], parseText(op, value))); return this; }
  eq(c, v) { return this.filter(c, 'eq', v); }
  neq(c, v) { return this.filter(c, 'neq', v); }
  gt(c, v) { return this.filter(c, 'gt', v); }
  gte(c, v) { return this.filter(c, 'gte', v); }
  lt(c, v) { return this.filter(c, 'lt', v); }
  lte(c, v) { return this.filter(c, 'lte', v); }
  like(c, v) { return this.filter(c, 'like', v); }
  ilike(c, v) { return this.filter(c, 'ilike', v); }
  is(c, v) { return this.filter(c, 'is', v); }
  in(c, v) { return this.filter(c, 'in', v); }
  contains(c, v) { return this.filter(c, 'contains', v); }
  containedBy(c, v) { return this.filter(c, 'containedBy', v); }
  overlaps(c, v) { return this.filter(c, 'overlaps', v); }
  textSearch(c, q) { return this.filter(c, 'ilike', `%${String(q).replace(/'/g, '')}%`); }
  match(obj) { Object.entries(obj || {}).forEach(([c, v]) => this.eq(c, v)); return this; }
  not(column, op, value) { this.filters.push((r) => !test(op, r[column], parseText(op, value))); return this; }
  or(expr) {
    // 'a.eq.1,b.is.null' — top-level terms only; nested and(...) keeps every row
    const terms = String(expr).split(/,(?![^(]*\))/).map((t) => /^([^.]+)\.(?:(not)\.)?([a-z]+)\.(.*)$/i.exec(t.trim())).filter(Boolean);
    if (!terms.length) return this;
    this.filters.push((r) => terms.some(([, c, neg, op, v]) => {
      const hit = test(op, r[c], parseText(op, v));
      return neg ? !hit : hit;
    }));
    return this;
  }

  /* shape of the answer */
  order(column, { ascending = true, nullsFirst } = {}) { this.orders.push({ column, ascending, nullsFirst }); return this; }
  limit(n) { this.lim = n; return this; }
  range(from, to) { this.rng = [from, to]; return this; }
  single() { this.one = 'single'; return this; }
  maybeSingle() { this.one = 'maybe'; return this; }
  abortSignal() { return this; }
  returns() { return this; }
  throwOnError() { this.throws = true; return this; }
  csv() { return this; }

  then(resolve, reject) { return this.run().then(resolve, reject); }
  catch(reject) { return this.run().catch(reject); }
  finally(f) { return this.run().finally(f); }

  matching() { return rowsOf(this.table).filter((r) => this.filters.every((f) => f(r))); }

  sorted(rows) {
    const out = [...rows];
    out.sort((a, b) => {
      for (const { column, ascending, nullsFirst } of this.orders) {
        const x = a[column]; const y = b[column];
        if (x == null || y == null) {
          if (x == null && y == null) continue;
          const nullFirst = nullsFirst ?? !ascending;   // PostgreSQL: NULLS LAST ascending, FIRST descending
          return (x == null) === nullFirst ? -1 : 1;
        }
        const c = compare(x, y);
        if (c) return ascending ? c : -c;
      }
      return 0;
    });
    return out;
  }

  withDefaults(row) {
    return {
      ...(KEYED[this.table] ? {} : { id: newId() }),
      ...(SORTED.has(this.table) ? { sort: 0 } : {}),   // the SQL's `sort integer not null default 0`
      ...(this.table === 'church_members' ? { dinner_prepaid: 0 } : {}),   // supabase/dinner-checkin.sql
      created_at: nowIso(),
      ...row,
      updated_at: nowIso(),
    };
  }

  /* church_members.dinner_prepaid changes only through the dinner functions
     (the SQL's guard trigger): any other write leaves it as it was. */
  guarded(row) {
    if (this.table !== 'church_members' || !row || typeof row !== 'object') return row;
    const { dinner_prepaid, ...rest } = row;   // eslint-disable-line no-unused-vars
    return rest;
  }

  clash(row, except) {
    const cols = UNIQUE[this.table] || [];
    return cols.find((c) => row[c] != null && rowsOf(this.table).some((r) => r !== except && same(r[c], row[c])));
  }

  write() {
    const table = rowsOf(this.table);
    const list = (Array.isArray(this.payload) ? this.payload : [this.payload]).filter(Boolean);
    if (this.op === 'insert') {
      const made = [];
      for (const row of list) {
        const full = this.withDefaults(this.guarded(clone(row)));
        const c = this.clash(full);
        if (c) return { error: pgError('23505', `duplicate key value violates unique constraint "${this.table}_${c}_key"`) };
        table.push(full);
        made.push(full);
      }
      return { rows: made };
    }
    if (this.op === 'update') {
      const hit = this.matching();
      for (const r of hit) {
        const c = this.clash({ ...r, ...this.payload }, r);
        if (c) return { error: pgError('23505', `duplicate key value violates unique constraint "${this.table}_${c}_key"`) };
      }
      hit.forEach((r) => Object.assign(r, this.guarded(clone(this.payload)), { updated_at: nowIso() }));
      return { rows: hit };
    }
    if (this.op === 'upsert') {
      const keys = String(this.options.onConflict || KEYED[this.table] || 'id').split(',').map((s) => s.trim());
      const out = [];
      for (const row of list) {
        const found = table.find((r) => keys.every((k) => row[k] != null && same(r[k], row[k])));
        if (found) {
          if (!this.options.ignoreDuplicates) Object.assign(found, this.guarded(clone(row)), { updated_at: nowIso() });
          out.push(found);
        } else {
          const full = this.withDefaults(this.guarded(clone(row)));
          table.push(full);
          out.push(full);
        }
      }
      return { rows: out };
    }
    // delete
    const gone = this.matching();
    const owed = this.table === 'church_members' && gone.find((r) => Number(r.dinner_prepaid || 0) > 0);
    if (owed) return { error: pgError('P0001', `${owed.name || 'This person'} still has $${Number(owed.dinner_prepaid).toFixed(2)} prepaid for dinners. Subtract it under Financial first.`) };
    db[this.table] = table.filter((r) => !gone.includes(r));
    (CASCADE[this.table] || []).forEach(([child, col]) => {
      db[child] = rowsOf(child).filter((r) => !gone.some((g) => same(g.id, r[col])));
    });
    return { rows: gone };
  }

  async run() {
    await wait();
    const answer = this.answer();
    if (this.throws && answer.error) throw Object.assign(new Error(answer.error.message), answer.error);
    return answer;
  }

  answer() {
    if (FX.nosetup && OPTIONAL.has(this.table)) {
      return { data: null, error: pgError('PGRST205', `Could not find the table 'public.${this.table}' in the schema cache`), count: null, status: 404, statusText: 'Not Found' };
    }
    let rows;
    if (this.op === 'select') {
      rows = this.sorted(this.matching());
    } else {
      if (FX.fail) return { data: null, error: pgError('42501', 'The database said no (fixtures: ?fx=fail).'), count: null, status: 403, statusText: 'Forbidden' };
      const done = this.write();
      if (done.error) return { data: null, error: done.error, count: null, status: 409, statusText: 'Conflict' };
      if (!this.returning) return { data: null, error: null, count: null, status: this.op === 'insert' ? 201 : 204, statusText: 'OK' };
      rows = this.sorted(done.rows);
    }
    const count = rows.length;
    if (this.rng) rows = rows.slice(this.rng[0], this.rng[1] + 1);
    if (this.lim != null) rows = rows.slice(0, this.lim);
    if (this.head) return { data: null, error: null, count, status: 200, statusText: 'OK' };
    const data = clone(rows);
    if (this.one) {
      if (data.length === 1) return { data: data[0], error: null, count: this.countMode ? 1 : null, status: 200, statusText: 'OK' };
      if (this.one === 'maybe' && data.length === 0) return { data: null, error: null, count: null, status: 200, statusText: 'OK' };
      return { data: null, error: pgError('PGRST116', 'JSON object requested, multiple (or no) rows returned', { details: `The result contains ${data.length} rows` }), count: null, status: 406, statusText: 'Not Acceptable' };
    }
    return { data, error: null, count: this.countMode ? count : null, status: 200, statusText: 'OK' };
  }
}

/* ── auth: signed in from the start ── */

let session = { access_token: 'fixture-token', refresh_token: 'fixture-refresh', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: clone(FIXTURE_USER) };
const listeners = new Set();
const emit = (event) => listeners.forEach((fn) => { try { fn(event, session); } catch (e) { console.error(e); } });

const auth = {
  async getSession() { return { data: { session }, error: null }; },
  async getUser() { return { data: { user: session?.user ?? null }, error: session ? null : { message: 'Auth session missing!' } }; },
  onAuthStateChange(fn) {
    listeners.add(fn);
    setTimeout(() => { if (listeners.has(fn)) fn('INITIAL_SESSION', session); }, 0);
    return { data: { subscription: { id: 'fixtures', unsubscribe: () => listeners.delete(fn) } } };
  },
  async signInWithPassword() {
    await wait();
    session = { ...(session || {}), access_token: 'fixture-token', user: clone(FIXTURE_USER) };
    emit('SIGNED_IN');
    return { data: { session, user: session.user }, error: null };
  },
  async signInWithOAuth() { return { data: null, error: { message: 'Google sign-in is off in fixtures. Reload the page to sign back in.' } }; },
  async signOut() { session = null; emit('SIGNED_OUT'); return { error: null }; },
  async refreshSession() { return { data: { session, user: session?.user ?? null }, error: null }; },
  async updateUser(attrs) { if (session) session.user = { ...session.user, ...attrs }; return { data: { user: session?.user ?? null }, error: null }; },
  async resetPasswordForEmail() { return { data: {}, error: null }; },
};

/* ── rpc ── */

// the update popup's functions (supabase/app-test-popups.sql), in memory: one up at a time
function popupRpc(name, args = {}) {
  const rows = rowsOf('app_test_popups');
  const live = rows.find((r) => r.live);
  const bad = (message) => ({ data: null, error: pgError('P0001', message) });
  if (name === 'app_test_popup_post') {
    if (!String(args.p_title || '').trim()) return bad('Give it a title first.');
    if (live) { live.live = false; live.taken_down_at = nowIso(); }
    const row = { id: newId(), title: String(args.p_title).trim(), body: clone(args.p_body), live: true, created_at: nowIso(), posted_at: nowIso(), taken_down_at: null };
    rows.push(row);
    return { data: row.id, error: null };
  }
  if (name === 'app_test_popup_edit') {
    if (!live || live.id !== args.p_id) return bad('That popup isn’t up any more.');
    live.title = String(args.p_title).trim(); live.body = clone(args.p_body);
    return { data: null, error: null };
  }
  if (name === 'app_test_popup_take_down') {
    if (live) { live.live = false; live.taken_down_at = nowIso(); }
    return { data: null, error: null };
  }
  if (name === 'app_test_popup_restore') {
    if (live && live.id !== args.p_id) return bad('Another popup is up now — take it down first.');
    const row = rows.find((r) => r.id === args.p_id);
    if (!row) return bad('That popup isn’t there any more.');
    row.live = true; row.taken_down_at = null;
    return { data: null, error: null };
  }
  return { data: null, error: null };
}

/* Dinner check-in and prepaid money (supabase/dinner-checkin.sql), on the sample rows. */
function dinnerRpc(name, a) {
  const bad = (message, code = 'P0001') => ({ data: null, error: pgError(code, message) });
  const members = rowsOf('church_members');
  const ins = rowsOf('dinner_checkins');
  const log = rowsOf('dinner_prepaid_log');
  const cents = n => Math.round(Number(n) * 100) / 100;
  if (name === 'dinner_tracked_sends') {
    return { data: [...new Set(ins.map(r => r.dinner_sent_at).filter(Boolean))], error: null };
  }
  if (name === 'dinner_prepaid_change') {
    const m = members.find(r => r.id === a.p_member);
    if (!m) return bad('That person is not in the directory');
    const bal = Number(m.dinner_prepaid || 0);
    if (!Number(a.p_amount)) return bad('Enter an amount');
    if (Number(a.p_amount) !== cents(a.p_amount)) return bad('Enter dollars and cents');
    if (bal + Number(a.p_amount) < 0) return bad(`They only have $${bal.toFixed(2)} prepaid`);
    m.dinner_prepaid = cents(bal + Number(a.p_amount));
    log.push({ id: newId(), member_id: m.id, name: m.name || '', amount: cents(a.p_amount), note: a.p_note || '', checkin_id: null, created_by: session.user.id, created_at: nowIso() });
    return { data: m.dinner_prepaid, error: null };
  }
  if (name === 'dinner_check_in') {
    if (ins.some(r => r.night === a.p_night && r.person_key === a.p_person)) return bad('duplicate key value violates unique constraint "dinner_checkins_night_person_key_key"', '23505');
    if (!(a.p_plates >= 1 && a.p_plates <= 99)) return bad('Check the plates');
    const free = a.p_no_charge || 0;
    if (!(free >= 0 && free <= a.p_plates)) return bad('Check the no-charge plates');
    const pays = a.p_payments || [];
    for (const p of pays) {
      if (!p || typeof p !== 'object' || !['prepaid', 'cash', 'card', 'check'].includes(p.method)) return bad(`Unknown way to pay: ${p?.method}`);
      if (typeof p.amount !== 'number' || p.amount < 0 || p.amount > 1000 || p.amount !== cents(p.amount)) return bad('Check the amount');
    }
    /* $5 a plate charged for, $20 at most a family; paying over it goes on their account. */
    const due = Math.min((a.p_plates - free) * 5, 20);
    const paid = cents(pays.reduce((n, p) => n + Number(p.amount), 0));
    const want = cents(pays.filter(p => p.method === 'prepaid').reduce((n, p) => n + Number(p.amount), 0));
    const extra = cents(Math.max(paid - due, 0));
    if (want > due) return bad(`Prepaid money can only pay what is due ($${due.toFixed(2)})`);
    const m = a.p_member ? members.find(r => r.id === a.p_member) : null;
    if ((want > 0 || extra > 0) && !m) return bad(want > 0 ? 'They have no prepaid money' : `They aren't in the Directory, so there is no account for the $${extra.toFixed(2)} extra`);
    if (want > 0 && want > Number(m.dinner_prepaid || 0)) return bad(`They only have $${Number(m.dinner_prepaid || 0).toFixed(2)} prepaid`);
    const row = { id: newId(), night: a.p_night, dinner_sent_at: a.p_dinner_sent_at, dinner_label: a.p_dinner_label || '', person_key: a.p_person,
      name: a.p_name || '', reserved: a.p_reserved, plates: a.p_plates, to_go: a.p_to_go || 0, payments: clone(pays), member_id: a.p_member || null,
      prepaid_used: want, due, credit: extra, no_charge: free, checked_in_by: session.user.id, created_at: nowIso() };
    ins.push(row);
    const day = new Date(`${a.p_night}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    if (want > 0 || extra > 0) m.dinner_prepaid = cents(Number(m.dinner_prepaid || 0) - want + extra);
    if (want > 0) log.push({ id: newId(), member_id: m.id, name: m.name || '', amount: -want, note: `Dinner ${day}`, checkin_id: row.id, created_by: session.user.id, created_at: nowIso() });
    if (extra > 0) log.push({ id: newId(), member_id: m.id, name: m.name || '', amount: extra, note: `Credit from dinner ${day}`, checkin_id: row.id, created_by: session.user.id, created_at: nowIso() });
    return { data: clone(row), error: null };
  }
  if (name === 'dinner_to_go_done') {
    const r = ins.find(x => x.id === a.p_id && Number(x.to_go) > 0);
    if (!r) return { data: null, error: null };
    r.to_go_done_at = a.p_done ? (r.to_go_done_at || nowIso()) : null;
    return { data: r.to_go_done_at, error: null };
  }
  /* Resolving what someone left unpaid (supabase/dinner-unpaid-resolve.sql), and putting it back. */
  if (name === 'dinner_resolve_unpaid') {
    const said = String(a.p_note ?? '').trim();
    if (said.length < 3) return bad('Say what happened');
    const r = ins.find(x => x.id === a.p_id);
    if (!r) return bad('That check-in is no longer there');
    const paid = (r.payments || []).reduce((n, p) => n + Number(p.amount || 0), 0);
    if (Number(r.due || 0) <= paid) return bad('Nothing is unpaid on this check-in');
    Object.assign(r, { unpaid_resolved_at: nowIso(), unpaid_resolved_by: session.user.id, unpaid_resolved_name: 'Preview Admin', unpaid_resolved_note: said.slice(0, 300) });
    return { data: r.unpaid_resolved_at, error: null };
  }
  if (name === 'dinner_reopen_unpaid') {
    const r = ins.find(x => x.id === a.p_id);
    if (r) Object.assign(r, { unpaid_resolved_at: null, unpaid_resolved_by: null, unpaid_resolved_name: null, unpaid_resolved_note: null });
    return { data: null, error: null };
  }
  /* Fixing a check-in from a computer (supabase/dinner-edit-check-in.sql): what is due, prepaid and credit follow. */
  if (name === 'dinner_edit_check_in') {
    const r = ins.find(x => x.id === a.p_id);
    if (!r) return bad('That check-in is no longer there');
    if (!(a.p_plates >= 1 && a.p_plates <= 99)) return bad('Check the plates');
    if (!(a.p_to_go >= 0 && a.p_to_go <= a.p_plates)) return bad('Check the plates to go');
    const free = a.p_no_charge ?? r.no_charge ?? 0;
    if (!(free >= 0 && free <= a.p_plates)) return bad('Check the no-charge plates');
    const pays = a.p_payments || [];
    for (const p of pays) {
      if (!p || !['prepaid', 'cash', 'card', 'check'].includes(p.method)) return bad(`Unknown way to pay: ${p?.method}`);
      if (typeof p.amount !== 'number' || p.amount < 0 || p.amount > 1000 || p.amount !== cents(p.amount)) return bad('Check the amount');
    }
    const due = Math.min((a.p_plates - free) * 5, 20);
    const paid = cents(pays.reduce((n, p) => n + Number(p.amount), 0));
    const want = cents(pays.filter(p => p.method === 'prepaid').reduce((n, p) => n + Number(p.amount), 0));
    const extra = cents(Math.max(paid - due, 0));
    if (want > due) return bad(`Prepaid money can only pay what is due ($${due.toFixed(2)})`);
    const m = r.member_id ? members.find(x => x.id === r.member_id) : null;
    if ((want > 0 || extra > 0) && !m) return bad(want > 0 ? 'They have no prepaid money' : `They aren't in the Directory, so there is no account for the $${extra.toFixed(2)} extra`);
    if (m) {
      const kept = cents(Number(m.dinner_prepaid || 0) + Number(r.prepaid_used || 0) - Number(r.credit || 0));
      if (kept - want + extra < 0) return bad(kept < 0 ? `They have already used the $${Number(r.credit).toFixed(2)} credit from that night` : `They only have $${(kept + extra).toFixed(2)} prepaid`);
      m.dinner_prepaid = cents(kept - want + extra);
    }
    const stillShort = paid < due;
    Object.assign(r, {
      name: String(a.p_name || '').trim() || r.name, plates: a.p_plates, to_go: a.p_to_go, no_charge: free, payments: clone(pays),
      due, credit: extra, prepaid_used: want, to_go_done_at: a.p_to_go > 0 ? r.to_go_done_at || null : null,
      ...(stillShort ? {} : { unpaid_resolved_at: null, unpaid_resolved_by: null, unpaid_resolved_name: null, unpaid_resolved_note: null }),
      edited_at: nowIso(), edited_by: session.user.id, edited_by_name: 'Preview Admin',
    });
    return { data: clone(r), error: null };
  }
  if (name === 'dinner_undo_check_in') {
    const i = ins.findIndex(r => r.id === a.p_id);
    if (i < 0) return { data: null, error: null };
    const r = ins[i];
    const m = r.member_id ? members.find(x => x.id === r.member_id) : null;
    if (m && (r.prepaid_used > 0 || r.credit > 0)) {
      const next = cents(Number(m.dinner_prepaid || 0) + Number(r.prepaid_used || 0) - Number(r.credit || 0));
      if (next < 0) return bad(`They have already used the $${Number(r.credit).toFixed(2)} credit from that night`);
      m.dinner_prepaid = next;
    }
    ins.splice(i, 1);
    for (let j = log.length - 1; j >= 0; j--) if (log[j].checkin_id === r.id) log.splice(j, 1);
    return { data: null, error: null };
  }
  return { data: null, error: null };
}

async function rpc(name, args) {
  if (name === 'app_touch') return { data: null, error: null };   // polled after every write: stays quiet
  await wait();
  if (String(name).startsWith('app_test_popup_')) return popupRpc(name, args);
  // any PIN unlocks, and setting one always works — there is no real account behind this
  if (name === 'verify_pin' || name === 'set_pin' || name === 'admin_set_pin') return { data: true, error: null };
  if (String(name).startsWith('dinner_')) return dinnerRpc(name, args || {});
  /* Timecards: the database's clock-in and clock-out, played out on the sample rows. */
  if (name === 'timecard_clock_in' || name === 'timecard_clock_out') {
    const rows = rowsOf('time_entries');
    const mine = rows.find(r => r.staff_id === session.user.id && !r.clock_out);
    if (name === 'timecard_clock_in') {
      if (mine) return { data: clone(mine), error: null };
      const row = { id: newId(), staff_id: session.user.id, clock_in: nowIso(), clock_out: null, note: null, created_at: nowIso() };
      rows.push(row);
      return { data: clone(row), error: null };
    }
    if (mine) mine.clock_out = nowIso();
    return { data: mine ? clone(mine) : null, error: null };
  }
  // Info updates on Home (supabase/member-info-update.sql member_update_review): Approve puts the lines and photo on the
  // sample record and in the Change Log; Decline only marks it
  if (name === 'member_update_review') {
    const r = rowsOf('member_update_requests').find((x) => x.id === args?.p_id);
    if (!r) return { data: null, error: pgError('P0002', 'That update is gone.') };
    if (r.status !== 'pending') return { data: null, error: pgError('55000', 'Someone already took care of that update.') };
    if (args?.p_approve) {
      const m = rowsOf('church_members').find((x) => x.id === r.member_id);
      if (m) {
        for (const c of r.changes || []) m[c.field] = c.after;
        if (r.photo) { m.photo_url = r.photo; m.photo_updated_at = nowIso(); }
        m.updated_at = nowIso();
      }
      rowsOf('change_log').push({ id: newId(), member_name: m?.name || null, action: 'Info update approved',
        details: (r.changes || []).map((c) => `${labelOf(c.field)}: ${c.before ?? 'not set'} → ${c.after ?? 'not set'}`).concat(r.photo ? ['a new photo'] : []).join('; '),
        changed_by: 'Preview Admin', created_at: nowIso() });
    }
    r.status = args?.p_approve ? 'approved' : 'declined';
    r.reviewed_by = session?.user?.id || null;
    r.reviewed_at = nowIso();
    return { data: { status: r.status }, error: null };
  }
  return { data: null, error: null };
}

/* ── storage: kept by the dev server so the picture really shows ── */

const stored = new Map();   // bucket/path → address

function bucket(name) {
  return {
    async upload(path, body, { contentType } = {}) {
      if (FX.fail) { await wait(); return { data: null, error: { message: 'The database said no (fixtures: ?fx=fail).' } }; }
      try {
        const res = await fetch(`/__fixtures/upload?name=${encodeURIComponent(`${name}/${path}`)}`, {
          method: 'POST', headers: { 'Content-Type': contentType || body?.type || 'application/octet-stream' }, body,
        });
        const out = await res.json();
        if (!res.ok || !out?.path) throw new Error(out?.error || `Upload failed (${res.status})`);
        stored.set(`${name}/${path}`, `${globalThis.location.origin}${out.path}`);
      } catch {
        stored.set(`${name}/${path}`, pic(`upload-${path}`, 1600, 900));   // no dev server to hold it: a stand-in picture
      }
      return { data: { path, id: newId(), fullPath: `${name}/${path}` }, error: null };
    },
    getPublicUrl(path) {
      return { data: { publicUrl: stored.get(`${name}/${path}`) || pic(`storage-${path}`, 1600, 900) } };
    },
    async remove(paths = []) { paths.forEach((p) => stored.delete(`${name}/${p}`)); return { data: paths.map((p) => ({ name: p })), error: null }; },
    async list() { return { data: [...stored.keys()].filter((k) => k.startsWith(`${name}/`)).map((k) => ({ name: k.slice(name.length + 1) })), error: null }; },
    async createSignedUrl(path) { return { data: { signedUrl: stored.get(`${name}/${path}`) || pic(`storage-${path}`) }, error: null }; },
  };
}

/* ── realtime: Pillar's remote-control channel, silent ── */

function channel(topic) {
  const ch = {
    topic,
    on() { return ch; },
    subscribe(cb) { if (typeof cb === 'function') setTimeout(() => cb('SUBSCRIBED'), 0); return ch; },
    async send() { return 'ok'; },
    async unsubscribe() { return 'ok'; },
    async track() { return 'ok'; },
    presenceState() { return {}; },
  };
  return ch;
}

/*
 * bethesda.rsvp/update (the member-info-update function), here: "Before we begin" asks the same questions the real
 * function would (one, as a dropdown), from the sample record (supabase/functions/_shared/infoQuestions.ts), seeded by the number instead
 * of an HMAC. Everyone on a number is in the first dropdown (Test Members 17 and 18 share (202) 555-0117); the real
 * function leaves children out. Three wrong answers pause the number. Submit saves a waiting set for Home, replacing
 * one already waiting, as the SQL does. Nothing is texted. A number no sample record has asks their name instead
 * (try (706) 312-4567, then Test / Member 3, then their birthday month and year), and the number goes in as theirs.
 */
const infoSessions = new Map();   // token → { id: member id, via: phone or name }
const infoWrong = new Map();      // number → wrong answers
const infoNameWrong = new Map();  // name → wrong answers, found by name
const infoFail = (status, body) => ({ data: null, error: { name: 'FunctionsHttpError', message: body.error, context: { status, json: async () => body } } });
function infoProfile(m) {
  const rows = rowsOf('church_members');
  const pending = rowsOf('member_update_requests').find((r) => r.member_id === m.id && r.status === 'pending');
  const deacon = m.deacon_id ? rows.find((d) => d.id === m.deacon_id) : null;
  return {
    member_id: m.id, name: m.name, phone: m.phone || null, email: m.email || null, address: m.address || null,
    birthday: m.birthday || null, gender: m.gender || null, marital_status: m.marital_status || null,
    photo_url: m.photo_url || null, photo_updated_at: m.photo_updated_at || null, member_since: m.date_joined || null,
    groups: String(m.tags || '').split(',').map((t) => t.trim()).filter(Boolean),
    family: m.family_id ? rows.filter((f) => f.id !== m.id && f.family_id === m.family_id).map((f) => ({ name: f.name, position: f.family_position || null })) : [],
    deacon: deacon?.name || null,
    pending: pending ? { submitted_at: pending.submitted_at, changes: clone(pending.changes), photo: pending.photo, note: pending.note } : null,
  };
}
function infoOpen(m, via) {
  const token = `fx${newId()}${newId()}`.replace(/-/g, '').slice(0, 43);
  infoSessions.set(token, { id: m.id, via });
  return { data: { status: 'ready', session: token, profile: infoProfile(m), via, expires_in: 3600 }, error: null };
}
function fakeInfoUpdate(b) {
  const digits = (v) => String(v || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  const num = digits(b.phone);
  const onNumber = () => {
    const rows = rowsOf('church_members');
    const people = rows.filter((m) => digits(m.phone) && digits(m.phone) === num);
    const labels = nameLabels(people.map((m) => m.name));
    const byName = new Map(people.map((m, i) => [labels[i].toLowerCase(), m]));
    return { names: nameChoices(`fx:${num}`, labels), byName, rows };
  };
  const questionsOf = (n, name) => {
    const m = n.byName.get(String(name).toLowerCase());
    const seed = `fx:${num}:${String(name).toLowerCase()}`;
    if (!m) return { m: null, qs: fakeQuestions(seed) };
    const family = m.family_id ? n.rows.filter((f) => f.id !== m.id && f.family_id === m.family_id).map((f) => f.name) : [];
    return { m, qs: questionsFor({ name: m.name, address: m.address || null, birthday: m.birthday || null, family }, seed) };
  };
  if (b.action === 'start' || b.action === 'questions' || b.action === 'answer') {
    if (num.length !== 10) return infoFail(400, { error_code: 'invalid_phone', error: 'Type the 10-digit mobile number the church has for you.' });
    const n = onNumber();
    if (b.action === 'start') return { data: n.byName.size ? { names: n.names } : { ask_name: true }, error: null };
    if (!n.names.some((x) => x.toLowerCase() === String(b.name).toLowerCase())) return infoFail(400, { error_code: 'start_over', error: 'Please start again.' });
    const { m, qs } = questionsOf(n, b.name);
    if (b.action === 'questions') return { data: { questions: forPage(qs) }, error: null };
    const paused = { error_code: 'too_many_attempts', error: "That didn't match a few times, so this number is paused for now. Please call the church office and we'll help." };
    if ((infoWrong.get(num) || 0) >= 3) return infoFail(429, paused);
    if (m && answersMatch(qs, b.answers)) {
      return infoOpen(m, 'phone');
    }
    infoWrong.set(num, (infoWrong.get(num) || 0) + 1);
    return infoWrong.get(num) >= 3 ? infoFail(429, paused)
      : infoFail(400, { error_code: 'wrong_answer', error: "That doesn't match what we have. Check your answer and try again." });
  }
  if (b.action === 'find' || b.action === 'confirm') {
    if (num.length !== 10) return infoFail(400, { error_code: 'invalid_phone', error: 'Type the 10-digit mobile number the church has for you.' });
    const key = nameKey(b.first, b.last);
    if (key.split(' ').length < 2) return infoFail(400, { error_code: 'name_needed', error: 'Type your first and last name.' });
    const found = rowsOf('church_members').filter((m) => sameName(b.first, b.last, m.name));
    const m = found.length === 1 ? found[0] : null;
    const rows = rowsOf('church_members');
    const family = m?.family_id ? rows.filter((f) => f.id !== m.id && f.family_id === m.family_id).map((f) => f.name) : [];
    const qs = m ? nameQuestionsFor({ name: m.name, address: m.address || null, birthday: m.birthday || null, family }, `fx-name:${key}`)
      : fakeNameQuestions(`fx-name:${key}`);
    if (b.action === 'find') return { data: { questions: forPage(qs) }, error: null };
    const paused = { error_code: 'too_many_attempts', error: "That didn't match a few times, so this number is paused for now. Please call the church office and we'll help." };
    if ((infoNameWrong.get(key) || 0) >= 3) return infoFail(429, paused);
    if (m && answersMatch(qs, b.answers)) return infoOpen(m, 'name');
    infoNameWrong.set(key, (infoNameWrong.get(key) || 0) + 1);
    return infoNameWrong.get(key) >= 3 ? infoFail(429, paused)
      : infoFail(400, { error_code: 'wrong_answer', error: "That doesn't match what we have. Check your answers and try again." });
  }
  if (b.action === 'submit') {
    const visit = infoSessions.get(b.session);
    const id = visit?.id;
    const m = id && rowsOf('church_members').find((x) => x.id === id);
    if (!m) return infoFail(400, { error_code: 'session_expired', error: 'That took a little too long. Please start again.' });
    const { values, errors } = cleanValues(b.values);
    if (Object.keys(errors).length) return infoFail(400, { error_code: 'invalid', error: 'Please fix the lines marked in red.', fields: errors });
    const changes = diff(infoProfile(m), values);
    const photo = b.photo && b.photo !== m.photo_url ? b.photo : null;
    const note = String(b.note || '').trim() || null;
    const list = rowsOf('member_update_requests');
    const had = list.filter((r) => r.member_id === m.id && r.status === 'pending');
    had.forEach((r) => { r.status = 'replaced'; r.reviewed_at = nowIso(); });
    if (!changes.length && !photo && !note) return { data: { status: had.length ? 'withdrawn' : 'nothing' }, error: null };
    list.push({ id: newId(), member_id: m.id, changes, photo, note, via: visit.via, submitted_at: nowIso(), status: 'pending', reviewed_by: null,
      reviewed_at: null, member: { id: m.id, name: m.name, photo_url: m.photo_url || null } });
    return { data: { status: 'saved' }, error: null };
  }
  return infoFail(400, { error: 'Unknown action.' });
}

export const supabase = {
  from: (table) => new Query(table),
  rpc,
  auth,
  storage: { from: bucket },
  channel,
  async removeChannel() { return 'ok'; },
  async removeAllChannels() { return []; },
  getChannels() { return []; },
  functions: {
    async invoke(name, options) {
      await wait();
      // Update your info (bethesda.rsvp/update): its questions come from the sample records; nothing is texted
      if (name === 'member-info-update') return fakeInfoUpdate(options?.body || {});
      return { data: null, error: { message: `Edge function "${name}" is off in fixtures — nothing was sent.` } };
    },
  },
};

if (typeof window !== 'undefined') {
  console.info(`[fixtures] Pillar is running on in-memory sample data${FX.raw ? ` (fx=${FX.raw})` : ''}. Nothing reaches Supabase or the app server. Any 4-digit PIN unlocks.`);
}
