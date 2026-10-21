import { isInactive } from './members';

/*
 * Birthdays coming up in the directory — Home's Birthdays tile, on a computer
 * and on a phone. Everyone active with a birthday on file, by how many days
 * until their next one (0 is today), then by name.
 */
export function upcomingBirthdays(people, from = new Date()) {
  const day0 = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  const out = [];
  for (const m of people || []) {
    if (isInactive(m)) continue;
    const b = String(m.birthday || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!b) continue;
    let next = new Date(day0.getFullYear(), +b[2] - 1, +b[3]);
    if (next < day0) next = new Date(day0.getFullYear() + 1, +b[2] - 1, +b[3]);
    out.push({ m, next, days: Math.round((next - day0) / 864e5) });
  }
  return out.sort((a, b) => a.days - b.days || String(a.m.name).localeCompare(String(b.m.name)));
}

const firstOf = n => String(n || '').trim().split(/\s+/)[0];

/* "Ann and Ben", "Ann, Ben and 2 more". */
export const namesLine = list => {
  const names = list.map(x => firstOf(x.m.name));
  return names.length <= 2 ? names.join(' and ') : `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
};
