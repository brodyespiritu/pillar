// Narrowing a text by the member directory (Pillar/src/lib/smsAudience.js): "Text everyone whose gender
// is female and birthday month is November". Made-up people and 555 numbers throughout.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PILLAR = path.resolve(import.meta.dirname, '..');
const OUT = path.join(import.meta.dirname, 'build');
fs.mkdirSync(OUT, { recursive: true });

globalThis.__supabase = {};
const load = (file, out, replace) => {
  let src = fs.readFileSync(path.join(PILLAR, file), 'utf8');
  for (const [a, b] of replace) { assert.ok(src.includes(a), `${file}: ${a}`); src = src.replace(a, b); }
  fs.writeFileSync(path.join(OUT, out), src);
};
const STUB = ["import { supabase } from './supabase';", 'const supabase = globalThis.__supabase;'];
load('src/lib/members.js', 'members.mjs', [STUB]);
load('src/lib/conversations.js', 'conversations.mjs', [STUB, ["import { sendProspectSms } from './sms';", 'const sendProspectSms = null;']]);
load('src/lib/smsAudience.js', 'smsAudience.mjs', [
  ["from './members';", "from './members.mjs';"],
  ["from './conversations';", "from './conversations.mjs';"],
]);
const a = await import(pathToFileURL(path.join(OUT, 'smsAudience.mjs')).href);

let ok = 0; const t = async (n, f) => { await f(); ok++; console.log('  ✓', n); };

const directory = [
  { id: 1, name: 'Test Member One', phone: '(202) 555-0101', gender: 'Female', birthday: '1970-11-01', marital_status: 'Married', family_position: 'Head' },
  { id: 2, name: 'Test Member Two', phone: '202-555-0102', gender: 'Male', birthday: '1968-11-20', marital_status: 'Married', family_position: 'Spouse' },
  // a household phone: husband and wife on one number
  { id: 3, name: 'Harold Sample', phone: '2025550103', gender: 'Male', birthday: '1960-03-05', marital_status: 'Married', family_position: 'Head' },
  { id: 4, name: 'Wanda Sample', phone: '+1 202 555 0103', gender: 'female', birthday: '1962-11-30', marital_status: 'Married', family_position: 'Spouse' },
  { id: 5, name: 'Test Member Five', phone: '2025550105', gender: null, birthday: null, marital_status: '', family_position: null },
];
const contacts = [
  { id: 'c1', name: 'Test Member One', phone: '2025550101' },
  { id: 'c2', name: 'Test Member Two', phone: '2025550102' },
  { id: 'c3', name: 'Harold Sample', phone: '(202) 555-0103' },
  { id: 'c4', name: 'The Sample Household', phone: '2025550103' },
  { id: 'c5', name: 'Test Member Five', phone: '2025550105' },
  { id: 'c6', name: 'Not In Directory', phone: '2025550199' },
];
const byPhone = a.directoryByPhone(directory);
const names = (rules) => a.narrowAudience(contacts, rules, byPhone).map((c) => c.id);

console.log('\n── who a filter keeps ──');

await t('no filter keeps everyone, including people the directory has never heard of', () => {
  assert.deepStrictEqual(names([]), contacts.map((c) => c.id));
});

await t('gender matches whatever case the directory wrote it in', () => {
  assert.deepStrictEqual(names([{ field: 'gender', value: 'Female' }]), ['c1', 'c4']);
});

await t('a shared phone goes by the person named on the contact, before anyone else on it', () => {
  // c3 is the husband by name, so a text to the women passes him by; c4 names nobody, so the wife counts
  assert.ok(!names([{ field: 'gender', value: 'Female' }]).includes('c3'));
  assert.ok(names([{ field: 'gender', value: 'Male' }]).includes('c3'));
});

await t('birthday month reads the date as written, never shifted a day by a time zone', () => {
  assert.deepStrictEqual(names([{ field: 'birthday', value: 'November' }]), ['c1', 'c2', 'c4']);
  assert.deepStrictEqual(names([{ field: 'birthday', value: 'October' }]), []);
});

await t('every rule has to hold for one and the same person', () => {
  // the household phone has a Male head and a November spouse, but no Male born in November
  assert.deepStrictEqual(names([{ field: 'gender', value: 'Male' }, { field: 'birthday', value: 'November' }]), ['c2']);
  assert.deepStrictEqual(names([{ field: 'family', value: 'Spouse' }, { field: 'gender', value: 'Female' }]), ['c4']);
});

await t('nobody outside the directory, or with the field blank, is kept by a filter', () => {
  for (const f of a.AUDIENCE_FIELDS) {
    for (const v of f.values) {
      const kept = names([{ field: f.key, value: v }]);
      assert.ok(!kept.includes('c5') && !kept.includes('c6'), `${f.key} ${v}`);
    }
  }
});

console.log('\n── how it reads ──');

await t('the label a send is filed under', () => {
  assert.strictEqual(a.audienceLabel('All congregation', []), 'All congregation');
  assert.strictEqual(a.audienceLabel('Choir', [{ field: 'gender', value: 'Female' }, { field: 'birthday', value: 'November' }]),
    'Choir · Female · November birthdays');
  assert.strictEqual(a.audienceLabel('All congregation', [{ field: 'family', value: 'Head' }]), 'All congregation · Heads of household');
});

await t('every field offers values the directory form uses', () => {
  assert.deepStrictEqual(a.fieldOf('gender').values, ['Male', 'Female']);
  assert.strictEqual(a.fieldOf('birthday').values.length, 12);
  assert.ok(a.fieldOf('marital').values.includes('Widowed'));
  assert.ok(a.fieldOf('family').values.includes('Child'));
});

console.log(`\n${ok} checks passed`);
