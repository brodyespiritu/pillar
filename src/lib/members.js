import { supabase } from './supabase';

export const STATUSES = ['Active', 'Inactive'];

/* ── Personal-information option lists ── */
export const FAMILY_POSITIONS = ['Head', 'Spouse', 'Child', 'Other'];
export const GENDERS = ['Male', 'Female'];
export const MARITAL_STATUSES = ['Single', 'Married', 'Widowed', 'Divorced', 'Separated'];
export const MEMBER_STATUSES = ['Member', 'Regular Attender', 'Visitor', 'Inactive'];
export const RECORD_TYPES = ['Member', 'Visitor', 'Prospect'];
export const JOINED_HOW_OPTIONS = ['Statement', 'Baptism', 'Transfer', 'Profession of Faith', 'Other'];

/* Order family members so the head comes first, then spouse, then children. */
const FAMILY_ORDER = { head: 0, spouse: 1, child: 2, other: 3 };

/* Format a date value as MM/DD/YYYY without timezone drift. */
export function fmtMDY(d) {
  if (!d) return null;
  const s = String(d);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[2]}/${m[3]}/${m[1]}`;
  const x = new Date(d);
  if (isNaN(x)) return null;
  return `${String(x.getMonth() + 1).padStart(2, '0')}/${String(x.getDate()).padStart(2, '0')}/${x.getFullYear()}`;
}

/* Whole-years age from a birthday (YYYY-MM-DD or Date-parseable). */
export function ageFromBirthday(b) {
  if (!b) return null;
  const s = String(b);
  let y, mo, d;
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else { const x = new Date(b); if (isNaN(x)) return null; y = x.getFullYear(); mo = x.getMonth() + 1; d = x.getDate(); }
  const now = new Date();
  let age = now.getFullYear() - y;
  const mDiff = (now.getMonth() + 1) - mo;
  if (mDiff < 0 || (mDiff === 0 && now.getDate() < d)) age--;
  return age >= 0 && age < 130 ? age : null;
}

/* A fresh household id for a newly-formed family. */
export function newFamilyId() {
  return (globalThis.crypto?.randomUUID?.() || `fam-${Date.now()}-${Math.random().toString(36).slice(2)}`);
}
/* "{Last name} Family" for a friendly household label. */
export function lastNameFamily(name) {
  const parts = (name || '').trim().split(/\s+/).filter(Boolean);
  return parts.length ? `${parts[parts.length - 1]} Family` : 'Family';
}
/* Patch a member's household fields. */
export async function updateFamilyLink(id, patch) {
  return supabase.from('church_members').update(patch).eq('id', id);
}

/* Household key — the import's family_id if present, else the free-text name. */
const familyKey = r => (r.family_id || '').trim() || (r.family_name || '').trim().toLowerCase();

/* Everyone else in the same household, head-first. */
export function familyMembers(rows, member) {
  const key = familyKey(member);
  if (!key) return [];
  return rows
    .filter(r => r.id !== member.id && familyKey(r) === key)
    .sort((a, b) => {
      const pa = FAMILY_ORDER[(a.family_position || 'other').toLowerCase()] ?? 3;
      const pb = FAMILY_ORDER[(b.family_position || 'other').toLowerCase()] ?? 3;
      return pa - pb || (a.name || '').localeCompare(b.name || '');
    });
}

/* ── Avatar: clipboard paste + white-background knockout ── */
function loadImg(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('That image could not be loaded.'));
    img.src = src;
  });
}

/* Read an image off the clipboard (async API). Returns a data URL or null. */
export async function readClipboardImage() {
  try {
    if (!navigator.clipboard?.read) return null;
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const type = item.types.find(t => t.startsWith('image/'));
      if (type) {
        const blob = await item.getType(type);
        return await new Promise((res, rej) => {
          const r = new FileReader();
          r.onload = () => res(r.result);
          r.onerror = () => rej(new Error('Could not read that image.'));
          r.readAsDataURL(blob);
        });
      }
    }
  } catch { /* permission denied / unsupported — caller falls back to ⌘V */ }
  return null;
}

/* Center-crop to a square, then flood-fill the near-white background inward
   from the edges and make it transparent — so a pasted circular avatar loses
   its white corners. Returns a PNG data URL. */
export async function removeWhiteBackground(src, { size = 400 } = {}) {
  const img = await loadImg(src);
  const side = Math.min(img.width, img.height);
  const sx = (img.width - side) / 2, sy = (img.height - side) / 2;
  const canvas = document.createElement('canvas');
  canvas.width = size; canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);

  const data = ctx.getImageData(0, 0, size, size);
  const d = data.data;
  const isNearWhite = i => d[i] > 236 && d[i + 1] > 236 && d[i + 2] > 236;
  const visited = new Uint8Array(size * size);
  const stack = [];
  const push = (x, y) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const p = y * size + x; if (visited[p]) return; visited[p] = 1; stack.push(p);
  };
  for (let x = 0; x < size; x++) { push(x, 0); push(x, size - 1); }
  for (let y = 0; y < size; y++) { push(0, y); push(size - 1, y); }
  while (stack.length) {
    const p = stack.pop(), i = p * 4;
    if (!isNearWhite(i)) continue;   // stop at the photo
    d[i + 3] = 0;                     // knock the pixel out
    const x = p % size, y = (p - x) / size;
    push(x + 1, y); push(x - 1, y); push(x, y + 1); push(x, y - 1);
  }
  ctx.putImageData(data, 0, 0);
  return canvas.toDataURL('image/png');
}

/*
 * Prospects are kept out of the way, not published anywhere.
 *
 * Marking someone a prospect flips `record_type` and pulls them from the
 * member directory — nothing is written to the Guests page and nothing is
 * deleted, so the record (and every field on it) is still there and can be
 * restored at any time.
 */
export const PROSPECT_RECORD = 'Prospect';
export const isHiddenProspect = m => (m.record_type || '') === PROSPECT_RECORD;

export async function markMemberAsProspect(id) {
  return supabase.from('church_members')
    .update({ record_type: PROSPECT_RECORD }).eq('id', id).select().single();
}

export async function restoreProspectToMember(id) {
  return supabase.from('church_members')
    .update({ record_type: 'Member' }).eq('id', id).select().single();
}

/*
 * Inactive works the same way: the row is never deleted, it just stops showing
 * in the directory. Everything on the profile is kept, and Reports → Inactive
 * finds them again.
 */
export const INACTIVE = 'Inactive';
export const isInactive = m => (m.status || 'Active') === INACTIVE;

export async function markMemberInactive(id) {
  return supabase.from('church_members')
    .update({ status: INACTIVE }).eq('id', id).select().single();
}

export async function reactivateMember(id) {
  return supabase.from('church_members')
    .update({ status: 'Active' }).eq('id', id).select().single();
}

/* Anyone parked out of the directory — prospects and inactive alike. */
export const isArchived = m => isHiddenProspect(m) || isInactive(m);

/* ── Groups (stored as comma-separated tags on each member) ── */
export const DEACON_GROUP = 'Deacons';

export function memberTags(m) {
  return (m.tags || '').split(',').map(t => t.trim()).filter(Boolean);
}
export function allGroups(rows) {
  const set = new Set();
  rows.forEach(m => memberTags(m).forEach(t => set.add(t)));
  return [...set].sort((a, b) => a.localeCompare(b));
}
export function inGroup(m, group) {
  return memberTags(m).some(t => t.toLowerCase() === group.toLowerCase());
}
export async function setMemberTags(id, tags) {
  return supabase.from('church_members').update({ tags: tags.join(', ') }).eq('id', id);
}
export async function addToGroup(member, group) {
  const tags = memberTags(member);
  if (!tags.some(t => t.toLowerCase() === group.toLowerCase())) tags.push(group);
  return setMemberTags(member.id, tags);
}
export async function removeFromGroup(member, group) {
  return setMemberTags(member.id, memberTags(member).filter(t => t.toLowerCase() !== group.toLowerCase()));
}
/* A Directory group renamed, or taken off everyone who has it. */
export async function renameDirectoryGroup(rows, from, to) {
  const res = await Promise.all(rows.filter(m => inGroup(m, from)).map(m => {
    const tags = memberTags(m).map(t => (t.toLowerCase() === from.toLowerCase() ? to.trim() : t));
    return setMemberTags(m.id, tags.filter((t, i) => tags.findIndex(x => x.toLowerCase() === t.toLowerCase()) === i));
  }));
  return { error: res.find(r => r.error)?.error || null };
}
export async function clearDirectoryGroup(rows, group) {
  const res = await Promise.all(rows.filter(m => inGroup(m, group)).map(m => removeFromGroup(m, group)));
  return { error: res.find(r => r.error)?.error || null };
}

/* ── Deacon assignments (member.deacon_id → the deacon who shepherds them) ── */
export async function setDeacon(memberId, deaconId) {
  return supabase.from('church_members').update({ deacon_id: deaconId || null }).eq('id', memberId);
}
/* Assign/unassign a member AND their whole household to a deacon in one go. */
export async function setDeaconForFamily(rows, member, deaconId) {
  const ids = [member.id, ...familyMembers(rows, member).map(m => m.id)];
  return supabase.from('church_members').update({ deacon_id: deaconId || null }).in('id', ids);
}
export function assignedToDeacon(rows, deaconId) {
  return rows.filter(m => m.deacon_id === deaconId).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
}
export function deaconOf(rows, member) {
  return member.deacon_id ? rows.find(m => m.id === member.deacon_id) || null : null;
}

/* ── Household display labels ("Carey & Annlies Cato") ── */
const firstNameOf = m => (m.name || '').trim().split(/\s+/)[0] || '';
const lastNameOf = m => { const p = (m.name || '').trim().split(/\s+/).filter(Boolean); return p.length > 1 ? p[p.length - 1] : ''; };

/* One-line label for a set of household members. */
export function householdLabel(members) {
  if (!members.length) return '';
  if (members.length === 1) return members[0].name;
  const head = members.find(m => (m.family_position || '').toLowerCase() === 'head');
  const spouse = members.find(m => (m.family_position || '').toLowerCase() === 'spouse');
  if (head && spouse) {
    const lh = lastNameOf(head), ls = lastNameOf(spouse);
    return lh && lh === ls ? `${firstNameOf(head)} & ${firstNameOf(spouse)} ${lh}` : `${head.name} & ${spouse.name}`;
  }
  if (head) return head.name;
  if (members[0].family_name) return members[0].family_name;   // e.g. "Cato Family"
  const [a, b] = members;
  const la = lastNameOf(a), lb = lastNameOf(b);
  return la && la === lb ? `${firstNameOf(a)} & ${firstNameOf(b)} ${la}` : a.name;
}

/* Group members into households (by family_id); loners become their own group. */
export function groupByFamily(members) {
  const map = new Map();
  const groups = [];
  for (const m of members) {
    const key = (m.family_id || '').trim();
    if (!key) { groups.push({ key: `s-${m.id}`, members: [m] }); continue; }
    if (!map.has(key)) { const g = { key, members: [] }; map.set(key, g); groups.push(g); }
    map.get(key).members.push(m);
  }
  return groups
    .map(g => ({ ...g, label: householdLabel(g.members), head: g.members.find(m => (m.family_position || '').toLowerCase() === 'head') || g.members[0] }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/*
 * Moving somebody out of their parents' household into their own.
 *
 * Typically the week a child turns eighteen: they stay on the roll, keep their
 * record, and stop being filed under someone else's family.
 *
 * A household is whatever familyKey() returns — family_id if it is set, and the
 * lower-cased family_name if it is not. Both have to change, or the person
 * silently lands back with their family: clearing family_id alone would fall
 * through to the shared family_name and rejoin them to it.
 *
 * They become the Head of the new household, since a household of one has no
 * one else to head it.
 */
export function newHouseholdPatch(member) {
  const last = lastNameOf(member) || (member.name || '').trim() || 'Household';
  return {
    /* Unique and traceable: the member's own id can only ever describe one
       household, and it cannot collide with an imported family_id. */
    family_id: `h-${member.id}`,
    family_name: last,
    family_position: 'Head',
  };
}

export async function createNewHousehold(member) {
  return supabase.from('church_members')
    .update(newHouseholdPatch(member))
    .eq('id', member.id)
    .select()
    .single();
}

/*
 * Everyone's place in a household, set in one go (user, 2026-10-21: "update
 * the family's members positions in one sweep and it updates everyones profile
 * within that family"). Only the ones that changed are written, one at a time,
 * stopping at the first refusal so a failure can say how many went through.
 *
 *   changes   [{ id, family_position }]
 */
export async function setFamilyPositions(changes) {
  let done = 0;
  for (const c of changes) {
    const { error } = await supabase.from('church_members').update({ family_position: c.family_position }).eq('id', c.id);
    if (error) return { error, done };
    done += 1;
  }
  return { error: null, done };
}

/*
 * Who someone could be divorcing: the other grown-ups in their household — a
 * Head or Spouse, or anyone not marked a child and not known to be under 18.
 * Nearly all of the directory came in with no family position at all (862 of
 * 919 people, 2026-10-21), so going by Head and Spouse alone found almost no
 * one. Nobody, for someone who is a child themselves. Head first.
 */
const positionOf = m => (m.family_position || '').trim().toLowerCase();
export function isChildMember(m) {
  const age = ageFromBirthday(m.birthday);
  return positionOf(m) === 'child' || (age != null && age < 18);
}
export function partnersOf(rows, member) {
  if (isChildMember(member)) return [];
  return familyMembers(rows, member).filter(m => !isChildMember(m));
}

/*
 * A divorce (user, 2026-10-21: "add 'Divorce' option which separates them from
 * their spouse. If the family has children, ask where to move the children").
 *
 * The two stop sharing a household. One keeps it — its id and its name — and
 * the other becomes the Head of a new household of their own, exactly as
 * createNewHousehold() moves a grown child out. Everyone else in the household
 * goes with whichever of the two was chosen for them. Nothing is deleted.
 *
 * The one who keeps the household is the Head when one of them is; otherwise
 * `stayer`, who is then made its Head. Done one step at a time and stopped at
 * the first refusal, so a failure says how far it got.
 *
 *   others   everyone else in the household
 *   goesWith { [personId]: stayer.id | mover.id }
 */
export async function separateSpouses(stayer, mover, others = [], goesWith = {}) {
  const patch = newHouseholdPatch(mover);
  const r1 = await supabase.from('church_members').update(patch).eq('id', mover.id);
  if (r1.error) return { error: r1.error, done: 0 };
  const moving = others.filter(o => goesWith[o.id] === mover.id).map(o => o.id);
  if (moving.length) {
    const r2 = await supabase.from('church_members')
      .update({ family_id: patch.family_id, family_name: patch.family_name }).in('id', moving);
    if (r2.error) return { error: r2.error, done: 1 };
  }
  if ((stayer.family_position || '').toLowerCase() !== 'head') {
    const r3 = await supabase.from('church_members').update({ family_position: 'Head' }).eq('id', stayer.id);
    if (r3.error) return { error: r3.error, done: 2 };
  }
  return { error: null };
}

/* ── CSV import ── */

/* Minimal RFC-4180 CSV parser: handles quoted fields, embedded commas,
   escaped quotes ("") and \r\n / \n line endings. Returns array of rows. */
export function parseCsv(text) {
  const rows = [];
  let row = [], field = '', inQuotes = false;
  const s = text.replace(/^﻿/, ''); // strip BOM
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c === '\r') { /* ignore, handled by \n */ }
    else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/* Map a parsed CSV (Realm "Individual List" export) to church_members rows.
   Keyed by header name, so column order can vary. */
export function mapIndividualList(rows) {
  if (!rows.length) return [];
  const header = rows[0].map(h => h.trim().toLowerCase());
  const idx = name => header.indexOf(name.toLowerCase());
  const col = {
    id: idx('Individual Id'), label: idx('Label'), first: idx('First Name'), last: idx('Last Name'),
    email: idx('Primary Email'), phone: idx('Primary Phone Number'), family: idx('Family Id'),
    deceased: idx('Date Marked Deceased'),
    a1: idx('Mailing Address 1'), a2: idx('Mailing Address 2'), city: idx('Mailing City'),
    region: idx('Mailing Region'), postal: idx('Mailing Postal Code'),
  };
  const get = (r, i) => (i >= 0 && r[i] != null ? String(r[i]).trim() : '');

  const out = [];
  for (let n = 1; n < rows.length; n++) {
    const r = rows[n];
    if (!r || r.every(v => !String(v || '').trim())) continue; // skip blank lines
    const first = get(r, col.first), last = get(r, col.last);
    const name = get(r, col.label) || [first, last].filter(Boolean).join(' ').trim();
    if (!name) continue;

    const street = [get(r, col.a1), get(r, col.a2)].filter(Boolean).join(', ');
    const cityLine = [get(r, col.city), [get(r, col.region), get(r, col.postal)].filter(Boolean).join(' ')]
      .filter(Boolean).join(', ');
    const address = [street, cityLine].filter(Boolean).join(', ');
    const deceased = !!get(r, col.deceased);

    out.push({
      external_id: get(r, col.id) || null,
      name,
      email: get(r, col.email) || null,
      phone: get(r, col.phone) || null,
      address: address || null,
      family_id: get(r, col.family) || null,
      family_name: last ? `${last} Family` : null,
      active: !deceased,
      status: deceased ? 'Inactive' : 'Active',
    });
  }
  return out;
}

/* Bulk import via the admin-only edge function; returns confirmed DB counts. */
export async function importMembers(rows) {
  const { data, error } = await supabase.functions.invoke('admin-import-members', { body: { rows } });
  if (error) {
    let msg = error.message;
    try { const j = await error.context?.json?.(); if (j?.error) msg = j.error; } catch { /* keep default */ }
    return { error: { message: msg } };
  }
  if (data?.error) return { error: { message: data.error } };
  return { data };
}

/*
 * PostgREST caps a single response at 1000 rows and says nothing about it — an
 * explicit .range() past that is silently clamped. The directory passed 1000,
 * so everyone sorting after ~"Sarah Sherrill" stopped loading: adding them
 * appeared to do nothing, because the new row was fetched away.
 *
 * Page until a short page comes back. The .order('id') tiebreak is load-bearing
 * — the directory has duplicate names, and ordering by a non-unique column
 * alone lets rows shift between pages, so some get fetched twice and others
 * skipped entirely.
 */
const FETCH_PAGE = 1000;

/* `columns` narrows the read for callers that only match against the list,
   so they are not handed everyone's photo. */
export async function fetchChurchMembers(columns = '*') {
  const rows = [];
  for (let from = 0; ; from += FETCH_PAGE) {
    const { data, error } = await supabase
      .from('church_members').select(columns)
      .order('name').order('id')
      .range(from, from + FETCH_PAGE - 1);
    // Failing mid-way would silently truncate again, which is the bug itself.
    if (error) return rows.length ? { rows, missing: false, partial: true } : { rows: [], missing: true };
    rows.push(...(data || []));
    if (!data || data.length < FETCH_PAGE) break;
  }
  return { rows, missing: false };
}

export async function saveChurchMember(member) {
  const payload = { ...member };
  if (payload.birthday === '') payload.birthday = null;
  if (payload.date_joined === '') payload.date_joined = null;
  // a staff position is text or nothing: blank clears it (the database refuses an empty one)
  if (payload.staff_title !== undefined) payload.staff_title = String(payload.staff_title ?? '').trim() || null;
  if (member.id) {
    const { data, error } = await supabase.from('church_members').update(payload).eq('id', member.id).select().single();
    return { data, error };
  }
  delete payload.id;
  const { data, error } = await supabase.from('church_members').insert(payload).select().single();
  return { data, error };
}

export async function deleteChurchMember(id) {
  return supabase.from('church_members').delete().eq('id', id);
}

/*
 * Attach a person to a ministry on their member profile.
 * Matches an existing member by name (case-insensitive); if none exists,
 * creates one. The ministry is added to the member's `tags` (dedup'd),
 * which is what the Members page shows under "Groups".
 * Returns the up-to-date member row (or { error }).
 */
export async function attachMinistry(name, ministry) {
  const clean = (name || '').trim();
  if (!clean) return { error: new Error('Name is required.') };

  const { data: existing } = await supabase
    .from('church_members').select('*').ilike('name', clean).limit(1);
  const member = existing?.[0];

  if (member) {
    const tags = (member.tags || '').split(',').map(t => t.trim()).filter(Boolean);
    if (!tags.some(t => t.toLowerCase() === ministry.toLowerCase())) tags.push(ministry);
    const { data, error } = await supabase.from('church_members')
      .update({ tags: tags.join(', ') }).eq('id', member.id).select().single();
    return { data, error, created: false };
  }

  const { data, error } = await supabase.from('church_members')
    .insert({ name: clean, tags: ministry, status: 'Active' }).select().single();
  return { data, error, created: true };
}

export function initials(name = '') {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]?.toUpperCase()).join('') || '?';
}

/* Read an image file, downscale/crop to a square thumbnail, return a compact JPEG data URI */
export function fileToAvatarDataUrl(file, size = 400, quality = 0.82) {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) return reject(new Error('Please choose an image file.'));
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read that file.'));
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        // center-crop to a square, then scale to `size`
        const side = Math.min(img.width, img.height);
        const sx = (img.width - side) / 2, sy = (img.height - side) / 2;
        const canvas = document.createElement('canvas');
        canvas.width = size; canvas.height = size;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = () => reject(new Error('That image could not be loaded.'));
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}
