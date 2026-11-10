import { GENDERS, MARITAL_STATUSES, FAMILY_POSITIONS } from './members';
import { normPhone } from './conversations';

/*
 * Narrowing a text to a kind of person (user, 2026-11-09: "allow me to choose a
 * type of people. Similar to reporting but for texting. Like, if I want to
 * text anyone that has a gender of female"). The composer reads it as a
 * sentence: Text everyone whose gender is female and birthday month is
 * November.
 *
 * The texting list (sms_contacts) and the member directory (church_members)
 * are separate lists of people, so a contact is matched to the directory by
 * phone. A number several members share — a household phone — is matched to
 * the one whose name is on the contact, and failing that counts if anyone on
 * it fits: a text to the women reaches the family phone the wife reads. A
 * contact whose number is not in the directory cannot be judged, so any filter
 * leaves them out.
 */

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];

/* The month from a YYYY-MM-DD birthday, read as written — never through a
   Date, which in the Americas puts the first of a month in the one before. */
const monthOf = b => {
  const m = String(b || '').match(/^\d{4}-(\d{2})-\d{2}/);
  return m ? MONTHS[Number(m[1]) - 1] || '' : '';
};

const HOUSEHOLD = { Head: 'Heads of household', Spouse: 'Spouses', Child: 'Children', Other: 'Other family members' };

/*
 * The fields a text can be narrowed by. `word` is how a value reads in the
 * sentence, `short` how it reads in the label a send is filed under
 * ("All congregation · Female · November birthdays").
 */
export const AUDIENCE_FIELDS = [
  { key: 'gender', label: 'gender', values: GENDERS, of: m => m.gender,
    word: v => v.toLowerCase(), short: v => v },
  { key: 'birthday', label: 'birthday month', values: MONTHS, of: m => monthOf(m.birthday),
    word: v => v, short: v => `${v} birthdays` },
  { key: 'marital', label: 'marital status', values: MARITAL_STATUSES, of: m => m.marital_status,
    word: v => v.toLowerCase(), short: v => v },
  { key: 'family', label: 'family role', values: FAMILY_POSITIONS, of: m => m.family_position,
    word: v => v.toLowerCase(), short: v => HOUSEHOLD[v] || v },
];

export const fieldOf = key => AUDIENCE_FIELDS.find(f => f.key === key);

/* The columns the filters read, and no more. */
export const DIRECTORY_COLUMNS = 'id, name, phone, gender, birthday, marital_status, family_position';

/* Directory members by the last ten digits of their phone. */
export function directoryByPhone(rows = []) {
  const map = new Map();
  for (const m of rows) {
    const p = normPhone(m.phone);
    if (p.length !== 10) continue;
    if (!map.has(p)) map.set(p, []);
    map.get(p).push(m);
  }
  return map;
}

const nameKey = s => String(s || '').toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean);
function sameName(a, b) {
  const x = nameKey(a), y = nameKey(b);
  if (!x.length || !y.length) return false;
  return x[0] === y[0] && x[x.length - 1] === y[y.length - 1];
}

const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

/* Every rule has to hold for one and the same person. */
function fits(member, rules) {
  return rules.every(r => {
    const f = fieldOf(r.field);
    return f && same(f.of(member), r.value);
  });
}

export function contactFits(contact, rules, byPhone) {
  if (!rules.length) return true;
  const people = byPhone.get(normPhone(contact.phone)) || [];
  if (!people.length) return false;
  const named = people.filter(m => sameName(m.name, contact.name));
  return (named.length ? named : people).some(m => fits(m, rules));
}

export function narrowAudience(list, rules, byPhone) {
  if (!rules.length) return list;
  return list.filter(c => contactFits(c, rules, byPhone));
}

/* "All congregation · Female · November birthdays" */
export function audienceLabel(base, rules) {
  return [base, ...rules.map(r => fieldOf(r.field)?.short(r.value)).filter(Boolean)].join(' · ');
}
