// Confidential care records (user, 2026-12-08: "For cares, when adding a member, add a last step to
// toggle whether this is confidential or not. After notes. add a lock animation"): the form's last
// step, what saving does before and after supabase/care-confidential.sql, the Prayer List leaving
// them off, and deacons never told.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PILLAR = path.resolve(import.meta.dirname, '..');
const OUT = path.join(import.meta.dirname, 'build');
fs.mkdirSync(OUT, { recursive: true });
const read = (f) => fs.readFileSync(path.join(PILLAR, f), 'utf8');
const url = (f) => pathToFileURL(path.join(PILLAR, f)).href;

const load = async (file, out, replace) => {
  let src = read(file);
  for (const [a, b] of replace) { assert.ok(src.includes(a), `${file}: ${a}`); src = src.replace(a, b); }
  const to = path.join(OUT, out);
  fs.writeFileSync(to, src);
  return import(pathToFileURL(to).href);
};

/* A care_members table that either has the confidential column or doesn't. */
let hasColumn = true;
const writes = [];
const MISSING = { message: "Could not find the 'confidential' column of 'care_members' in the schema cache" };
globalThis.__supabase = {
  from: (table) => {
    const write = (op, row) => {
      writes.push({ table, op, row });
      const error = table === 'care_members' && !hasColumn && 'confidential' in row ? MISSING : null;
      const result = { data: error ? null : { id: 'c1', ...row }, error };
      const chain = { eq: () => chain, select: () => chain, single: () => Promise.resolve(result), then: (r, j) => Promise.resolve(result).then(r, j) };
      return chain;
    };
    return { insert: (row) => write('insert', row), update: (row) => write('update', row) };
  },
};

const care = await load('src/lib/care.js', 'care.mjs', [
  ["import { supabase } from './supabase';", 'const supabase = globalThis.__supabase;'],
  ["'../../supabase/functions/_shared/careChanges.ts'", `'${url('supabase/functions/_shared/careChanges.ts')}'`],
  ["'../../supabase/functions/_shared/careEvents'", `'${url('supabase/functions/_shared/careEvents.ts')}'`],
]);
const prayer = await load('src/lib/prayerList.js', 'prayerList.mjs', [
  ["import { supabase } from './supabase';", 'const supabase = globalThis.__supabase;'],
  ["from './docTheme'", `from '${url('src/lib/docTheme.js')}'`],
]);
const deacons = await import(url('supabase/functions/_shared/deacons.ts'));

let ok = 0;
const t = async (n, f) => { try { await f(); ok++; console.log('  ✓', n); } catch (e) { console.log('  ✗', n, '\n   ', e.message); process.exitCode = 1; } };

await t('the form ends with Confidential, after notes and after any surgery or hospital steps', () => {
  const f = read('src/pages/care/MemberForm.jsx');
  assert.match(f, /'who', 'reach', 'contact', 'type', 'notes',\s*\.\.\.\(surgeryFlow \? \['procedure', 'where'\] : \[\]\),\s*\.\.\.\(medicalFlow \? \['stay', 'room'\] : \[\]\),\s*'private',\s*\]/);
  assert.match(f, /private: 'Confidential'/);
  assert.match(f, /private: 'Is this confidential\?'/);
  assert.match(f, /confidential: false,\s*\};/, 'off unless someone turns it on');
  assert.match(f, /role="radiogroup" aria-label="Is this confidential\?"/);
  assert.match(f, /role="radio" aria-checked=\{picked\}/);
  assert.match(f, /\{ value: false, title: 'Not confidential', says: 'On the Prayer List, and their deacon is told\.' \}/, 'each choice says who sees it');
  assert.match(f, /\{ value: true, title: 'Confidential', says: 'Care team and staff only\. Off the Prayer List, and no deacon is told\.' \}/);
  assert.match(f, /<path className="cp-lock-shackle" d="[^"]+" \/>/, 'the shackle is its own path, so it can move');
  assert.match(f, /className=\{`cp-lock\$\{c\.value && picked \? ' shut' : ''\}`\}/, 'only Confidential, picked, is locked');
});

await t('the shackle closes when it turns on and lifts open when it turns off, once, and is still for less motion', () => {
  const css = read('src/pages/care/Modal.css');
  assert.match(css, /\.cp-lock-shackle \{[^}]*transform: translateY\(-2\.5px\) rotate\(-28deg\);[^}]*transition: transform 0\.42s cubic-bezier\(0\.3, 0\.7, 0\.3, 1\);/);
  assert.match(css, /\.cp-lock\.shut \.cp-lock-shackle \{ transform: none; \}/);
  assert.ok(!/@keyframes[^{]*lock/i.test(css), 'a transition, not a loop');
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\.cp-lock-shackle, \.cp-pv \{ transition: none; \}/);
});

await t('confidential is dark grey: the choice once picked, the card on a computer, the tile on a phone', () => {
  assert.match(read('src/pages/care/Modal.css'), /\.cp-pv\.secret\.on \{ background: #5B6068;/);
  assert.match(read('src/pages/care/CaresPage.jsx'), /className=\{`mc\$\{member\.confidential \? ' private' : ''\}`\}/);
  assert.match(read('src/pages/care/CaresPage.css'), /\.mc\.private \{ background: #5B6068; \}/);
  const mobile = read('src/pages/care/CaresMobile.jsx');
  assert.match(mobile, /const CONFIDENTIAL_FILL = \{ background: '#5B6068', color: '#FFFFFF' \};/);
  assert.match(mobile, /const fillStyle = m => \{\s*if \(m\.confidential\) return CONFIDENTIAL_FILL;/);
});

await t('once the SQL has run, confidential is saved with the record', async () => {
  hasColumn = true; writes.length = 0;
  const { error } = await care.saveMember({ full_name: 'Sample Person', confidential: true });
  assert.strictEqual(error, null);
  assert.strictEqual(writes.length, 1);
  assert.strictEqual(writes[0].row.confidential, true);
});

await t('before the SQL, a record that isn\'t confidential still saves', async () => {
  hasColumn = false; writes.length = 0;
  const { data, error } = await care.saveMember({ full_name: 'Sample Person', confidential: false });
  assert.strictEqual(error, null);
  assert.strictEqual(data.full_name, 'Sample Person');
  assert.deepStrictEqual(writes.map((w) => 'confidential' in w.row), [true, false]);
});

await t('before the SQL, a confidential one says so and is not saved as open', async () => {
  hasColumn = false; writes.length = 0;
  const { error } = await care.saveMember({ id: 'c1', full_name: 'Sample Person', confidential: true });
  assert.match(error.message, /care-confidential\.sql/);
  assert.strictEqual(writes.length, 1, 'no second try without it');
});

await t('the Prayer List leaves confidential people off, and doesn\'t list them as left off either', () => {
  const people = prayer.prayerPeople([
    { id: 'a', full_name: 'Sample One', status: 'Active' },
    { id: 'b', full_name: 'Sample Two', status: 'Active', confidential: true },
    { id: 'c', full_name: 'Sample Three', status: 'Active', confidential: false },
  ]);
  assert.deepStrictEqual(people.map((p) => p.id), ['a', 'c']);
});

await t('deacons: the confidential records, and none when the column is missing', async () => {
  const db = (rows, error = null) => ({ from: () => ({ select: () => ({ eq: (c, v) => {
    assert.deepStrictEqual([c, v], ['confidential', true]);
    return Promise.resolve({ data: error ? null : rows, error });
  } }) }) });
  assert.deepStrictEqual([...await deacons.confidentialCareIds(db([{ id: 7 }, { id: 'x' }]))], ['7', 'x']);
  assert.strictEqual((await deacons.confidentialCareIds(db(null, { message: 'column care_members.confidential does not exist' }))).size, 0);
});

await t('deacons are never told: not as it happens, not in the sweep, not in the morning summary', () => {
  const alert = read('supabase/functions/deacon-alert/index.ts');
  assert.match(alert, /careId = String\(data\.id\);/);
  assert.match(alert, /\.select\('id, notes, type, logged_by_name, member_id, care_members\(full_name, phone\)'\)/);
  assert.match(alert, /careId = String\(\(data as any\)\.member_id\);/);
  assert.match(alert, /if \(\(await confidentialCareIds\(supabase\)\)\.has\(careId\)\) return json\(\{ ok: true, skipped: 'confidential' \}\);\s*\/\* Who can be reached/);
  const recap = read('supabase/functions/cares-recap/index.ts');
  assert.match(recap, /const confidentialIds = await confidentialCareIds\(supabase\);/);
  assert.match(recap, /if \(confidentialIds\.has\(String\(m\.id\)\)\) continue;\s*events\.push\(\{ kind: 'added'/);
  assert.match(recap, /confidentialIds\.has\(String\(l\.member_id\)\)\) continue;\s*events\.push\(\{ kind: 'update'/);
  assert.match(recap, /for \(const m of dAdded \|\| \[\]\) if \(!confidentialIds\.has\(String\(m\.id\)\)\) push\(/);
  assert.match(recap, /&& !confidentialIds\.has\(String\(l\.member_id\)\)\) push\(cm/);
});

await t('a still lock by the name wherever a care person shows', () => {
  for (const [f, n] of [['src/pages/care/CaresPage.jsx', 1], ['src/pages/care/CaresMobile.jsx', 3], ['src/pages/care/MemberProfile.jsx', 1]]) {
    assert.strictEqual((read(f).match(/<ConfidentialLock member=\{(m|member)\} \/>/g) || []).length, n, f);
  }
  assert.match(read('src/pages/care/ConfidentialLock.jsx'), /if \(!member\?\.confidential\) return null;/);
});

await t('the SQL adds the column, off for everyone already on the list', () => {
  const sql = read('supabase/care-confidential.sql');
  assert.match(sql, /alter table public\.care_members\s+add column if not exists confidential boolean not null default false;/);
  assert.match(sql, /notify pgrst, 'reload schema';/);
});

console.log(`\n${ok} confidential care checks passed`);
