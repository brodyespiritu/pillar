/*
 * "Before we begin, let's make sure it's you" on bethesda.rsvp/update, in place of a texted code (user, 2026-12-08:
 * "user types in their phone number, then pillar asks them a question that confirms ... only in dropdown box form.
 * Like, the proper spelling of a relatives name thats on their account"; "question only but dont do deacon question.
 * Some people don't know their deacon"; "Just do one question for verification").
 *
 * First their first name (which also sorts out a number that several people share), then one question from their
 * own record, as a dropdown: someone in their family or the street they live on (eight choices each), or their
 * birthday month (all twelve). Never their deacon. With one question, the function pauses a number after three
 * wrong answers in a month, so no one can work through the choices.
 *
 * A number the church doesn't have (user, 2026-12-08: "If someone types in a phone number that we don't have, ask
 * them their name ... ask questions about their family (if they have) (If not, then their account like DOB), to get
 * them into their profile to set up a phone number"): they type their first and last name, then answer TWO
 * questions, since a name is easier to know than a number: someone in their family and their birthday month or
 * street, or, with no family on file, their birthday month and year. A name that isn't anyone's, or that two people
 * share, gets questions that look the same and can't be passed.
 *
 * Every list is built the same way every time for a number and a name (from a seed the function makes with an HMAC
 * of the number), so asking again shows the same choices and retrying teaches nothing. A number that isn't on file,
 * or a name that isn't the person's, gets a question that looks just the same and can't be passed. The wrong choices
 * look like the right one (same first letter, about as long), so the real name doesn't stand out, and they are never
 * someone else's name from the directory.
 *
 * Plain TypeScript with nothing but type annotations: the function (Deno), the fixtures (Vite) and the tests (Node).
 */
import { birthdayIso } from './infoUpdate.ts';

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September',
  'October', 'November', 'December'];

export type Facts = { name: string | null; address: string | null; birthday: string | null; family: string[] | null };
export type QuestionId = 'family' | 'street' | 'month' | 'year';
export type Question = { id: QuestionId; label: string; options: string[]; answer: string | null };

export const LABELS: Record<QuestionId, string> = {
  family: 'Which of these is someone in your family?',
  street: 'What street do you live on?',
  month: 'What month is your birthday?',
  year: 'What year were you born?',
};
/** Choices in the family and street dropdowns: the right one and seven that look like it. */
export const CHOICES = 8;

/* Names the wrong choices are drawn from: common across generations, never the directory's. */
export const FIRST_NAMES = `
Aaron Abigail Ada Adam Addie Adrian Agnes Aileen Al Alan Albert Alberta Alex Alexis Alfred Alice Alicia Allen Alma Alonzo Alton
Alvin Amanda Amber Amos Amy Andre Andrea Andrew Angela Angie Anita Ann Anna Annette Annie Anthony Antonio April Archie Arlene
Arnold Arthur Ashley Audrey Austin Avery Barbara Barry Beatrice Ben Benjamin Bernard Bernice Bertha Bessie Beth Betty Beulah
Beverly Bill Billie Billy Blanche Bobbie Bobby Bonnie Brad Brandon Brenda Brent Brian Brianna Bridget Brittany Brooke Bruce
Bryan Byron Caleb Calvin Camille Candace Carl Carla Carlton Carmen Carol Caroline Carolyn Carrie Carter Casey Cassandra
Catherine Cecil Cecilia Cedric Celeste Chad Charlene Charles Charlie Charlotte Chelsea Cheryl Chester Chris Christian
Christina Christine Christopher Cindy Clara Clarence Claude Claudia Clayton Clara Clifford Clifton Clyde Cody Colleen Connie
Constance Cora Corey Cornelius Courtney Craig Crystal Curtis Cynthia Daisy Dale Dallas Damon Dan Dana Daniel Danielle Darlene
Darnell Darrell Darryl Dave David Dawn Dean Deanna Debbie Deborah Debra Delia Della Delores Denise Dennis Derek Derrick Desmond
Destiny Devin Diana Diane Dolores Don Donald Donna Dora Doris Dorothy Douglas Duane Dwayne Dwight Earl Earnest Ebony Eddie Edgar
Edith Edna Edward Edwin Eileen Elaine Eleanor Elijah Elizabeth Ella Ellen Elmer Eloise Elsie Emily Emma Emmett Eric Erica Erin
Ernest Ernestine Essie Esther Ethan Ethel Etta Eugene Eunice Eva Evan Evelyn Everett Faith Fannie Felicia Floyd Frances Francis
Frank Franklin Fred Freda Frederick Gabriel Gail Gary Gene Geneva George Georgia Gerald Geraldine Gertrude Gilbert Gladys Glen
Glenda Gloria Gordon Grace Grady Greg Gregory Gwen Gwendolyn Hannah Harold Harriet Harry Harvey Hattie Hazel Heather Hector
Helen Henrietta Henry Herbert Herman Hilda Holly Homer Hope Horace Howard Hubert Hugh Ida Imani Inez Irene Iris Irma Isaac
Isaiah Iva Ivan Jack Jackie Jacob Jacqueline Jake Jamal James Jamie Jan Janet Janice Jared Jarvis Jasmine Jason Jean Jeanette
Jeff Jeffrey Jennifer Jenny Jeremiah Jeremy Jerome Jerry Jesse Jessica Jessie Jill Jim Jimmie Jimmy Joan Joann Joanne Joe Joel
Johnnie Johnny Jonathan Jordan Joseph Josephine Joshua Joy Joyce Juanita Judith Judy Julia Julian Julie Julius June Justin
Karen Katherine Kathleen Kathryn Kathy Katie Kay Keisha Keith Kelly Kelvin Kendra Kenneth Kenny Kent Kerry Kevin Kim Kimberly
Kirk Kristen Kyle Lamar Lance Larry Latasha Latisha Latonya Latoya Laura Lauren Laverne Lawrence Leah Lee Lela Leo Leon Leona
Leonard Leroy Leslie Lester Lewis Lillian Lillie Linda Lindsey Lionel Lisa Lloyd Lois Lonnie Lora Loretta Lori Lorraine Louis
Louise Lucille Lucy Luke Lula Luther Lydia Lynn Mabel Mack Mae Malcolm Mamie Marcus Margaret Margie Maria Marian Marie Marilyn
Mario Marion Marjorie Mark Marlene Marshall Martha Martin Marvin Mary Mason Matthew Mattie Maurice Maxine Megan Melanie
Melissa Melvin Mercedes Michael Michelle Mildred Miles Millie Milton Minnie Miriam Misty Mitchell Molly Monica Monique Morris
Myra Myrtle Nadine Nancy Naomi Natalie Nathan Nathaniel Neil Nellie Nelson Nettie Nicholas Nicole Nina Noah Nolan Nora Norma
Norman Odell Odessa Olivia Ollie Opal Ora Oscar Otis Pamela Patricia Patrick Patsy Paul Paula Pauline Pearl Peggy Percy Perry
Peter Phillip Phyllis Preston Priscilla Queen Quincy Rachel Ralph Ramona Randall Randy Ray Raymond Rebecca Regina Reginald
Rena Renee Rhonda Ricardo Richard Rick Ricky Rita Robert Roberta Robin Rochelle Rodney Roger Roland Ron Ronald Ronnie Rosa
Rosalind Rose Rosemary Ross Roy Ruby Russell Ruth Ryan Sabrina Sadie Sally Sam Samantha Samuel Sandra Sara Sarah Savannah Scott
Sean Selma Shannon Sharon Shawn Sheila Shelby Shelia Shelley Sherman Sherry Shirley Sidney Simon Sonia Sophia Stacy Stanley
Stella Stephanie Stephen Steve Steven Sue Susan Sylvester Sylvia Tamara Tameka Tammy Tanya Tara Taylor Ted Teresa Terrance
Terri Terry Thelma Theodore Theresa Thomas Tiffany Timothy Tina Toby Todd Tommy Toni Tonya Tracy Travis Trevor Troy Tyrone
Valerie Vanessa Velma Vera Vernon Veronica Vickie Victor Victoria Vincent Viola Violet Virgil Virginia Vivian Wade Wallace
Walter Wanda Warren Wayne Wendell Wendy Wesley Whitney Wilbur Willa Willard William Willie Willis Wilma Winston Yolanda
Yvette Yvonne Zachary Zelda
`.trim().split(/\s+/).filter((n, i, a) => a.indexOf(n) === i);

/* Street names for the wrong choices: ordinary ones and ones the Augusta area has, so a local name doesn't stand out. */
export const STREET_NAMES = `
Acorn, Adams, Allen, Amberwood, Apple, Arbor, Ash, Aspen, Augusta, Azalea, Bailey, Baker, Banks, Bay, Beach, Beaver,
Belair, Bell, Belmont, Bennett, Berkshire, Bethel, Birch, Bishop, Blackstone, Blue Ridge, Bluebird, Bobby Jones,
Boulder, Boykin, Bradford, Bradley, Brandon, Brentwood, Briar, Bridge, Broad, Brook, Brookside, Brown, Buckingham,
Burke, Butler, Camden, Camellia, Canal, Canterbury, Cardinal, Carolina, Carter, Cedar, Center, Chapel, Charleston,
Cherry, Chestnut, Church, Clark, Clay, Clearwater, Cleveland, Clover, College, Colonial, Columbia, Cooper,
Cottonwood, Country Club, Creek, Crestview, Cypress, Dale, Davis, Deans Bridge, Deer, Dogwood, Douglas, Dover, Eagle,
Elm, Evans, Fairview, Fairway, Ferry, Forest, Fox, Franklin, Garden, Gates, Georgia, Glen, Gordon, Grand, Granite,
Green, Greene, Greenbriar, Hampton, Harbor, Harrison, Hawthorne, Hazel, Heritage, Hickory, Highland, Hill, Hillcrest,
Holly, Hope, Hudson, Huntington, Indian, Iris, Ivy, Jackson, James, Jasmine, Jefferson, Johnson, Juniper, Kennedy,
Kensington, King, Kingston, Lake, Lakeview, Laurel, Lee, Lexington, Liberty, Lincoln, Linden, Live Oak, Locust,
Lumpkin, Madison, Magnolia, Main, Maple, Marion, Market, Marshall, Martin, Meadow, Mill, Milledgeville, Mimosa,
Monroe, Montgomery, Morgan, Mulberry, Myrtle, Newberry, North, Oak, Oakwood, Old Savannah, Orchard, Palmetto, Park,
Parker, Peach, Peach Orchard, Pecan, Pine, Pinehurst, Pleasant, Plum, Poplar, Quail, Railroad, Raintree, Redbud,
Reynolds, Richmond, Ridge, River, Riverside, Robin, Rocky Creek, Rose, Rosewood, Salem, Sandy, Savannah, Shady,
Shiloh, Smith, Southgate, Spring, Spruce, Stanley, Stratford, Summit, Sunset, Sycamore, Taylor, Telfair, Thomas,
Tobacco, Twin Oaks, Union, Valley, Victory, Vine, Virginia, Walker, Walnut, Walton, Warren, Washington, Water,
Wheeler, Willow, Wilson, Windsor, Windsor Spring, Winter, Woodland, Wrightsboro, York
`.split(',').map((s) => s.trim()).filter((n, i, a) => n && a.indexOf(n) === i);

const SUFFIXES = new Set(['road', 'rd', 'street', 'st', 'avenue', 'ave', 'av', 'drive', 'dr', 'lane', 'ln', 'court', 'ct', 'way',
  'circle', 'cir', 'boulevard', 'blvd', 'place', 'pl', 'trail', 'trl', 'parkway', 'pkwy', 'highway', 'hwy', 'terrace', 'ter',
  'loop', 'run', 'pass', 'path', 'pike', 'square', 'sq', 'crossing', 'xing', 'cove', 'cv', 'point', 'pt', 'bend', 'row',
  'walk', 'alley', 'aly', 'extension', 'ext', 'heights', 'hts', 'landing', 'ldg', 'ridge', 'expy', 'expressway', 'fwy',
  'freeway', 'route', 'rte', 'spur', 'trace', 'glen', 'green', 'grove', 'park', 'plaza', 'cres', 'crescent']);
const DIRECTIONS = new Set(['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw', 'north', 'south', 'east', 'west']);
const SUFFIX_FOR_FAKES = ['Road', 'Road', 'Street', 'Street', 'Drive', 'Drive', 'Avenue', 'Lane', 'Court', 'Rd', 'St', 'Dr', 'Ave', 'Way', 'Circle'];

// ── Small helpers ─────────────────────────────────────────────────────────────
const squash = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim();
const titleWord = (w: string) => (w === w.toUpperCase() || w === w.toLowerCase()) ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : w;
const low = (s: string) => s.toLowerCase();

/** A seeded random source: the same seed gives the same choices every time. */
export function rngFrom(seed: string): () => number {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) { h = Math.imul(h ^ seed.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
  let a = (Math.imul(h ^ (h >>> 16), 2246822507) ^ Math.imul(h ^ (h >>> 13), 3266489909)) >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pickOne = <T>(r: () => number, list: T[]): T => list[Math.floor(r() * list.length)];
function shuffled<T>(r: () => number, list: T[]): T[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]; row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const keep = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = keep;
    }
  }
  return row[b.length];
}
const sortWords = (list: string[]) => [...list].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));

/**
 * `n` names from `pool` that look like `target` (same first letter, about as long), none within a letter or two of
 * anything in `avoid` (the real answers, and each other), so no wrong choice is a near-spelling of a right one.
 */
function lookalikes(r: () => number, pool: string[], target: string, n: number, avoid: Set<string>, stretch = 2): string[] {
  const first = low(target).charAt(0);
  const fits = (x: string) => !avoid.has(low(x)) && [...avoid].every((a) => distance(a, low(x)) >= 2);
  const tiers = [
    pool.filter((x) => low(x).charAt(0) === first && Math.abs(x.length - target.length) <= stretch),
    pool.filter((x) => low(x).charAt(0) === first),
    pool.filter((x) => Math.abs(x.length - target.length) <= stretch),
    pool,
  ];
  const out: string[] = [];
  for (const tier of tiers) {
    for (const x of shuffled(r, tier)) {
      if (out.length >= n) return out;
      if (fits(x)) { out.push(x); avoid.add(low(x)); }
    }
  }
  return out;
}

// ── Reading the record ────────────────────────────────────────────────────────
const TITLES = /^(mr|mrs|ms|miss|dr|rev|reverend|pastor|deacon|dea|sis|sister|bro|brother|elder|min|minister|mother)\.?$/i;

/** "Mary" from "Mrs. MARY ANN Jones". */
export function firstName(name: unknown): string {
  const word = squash(name).split(' ').find((w) => w && !TITLES.test(w)) || '';
  const clean = word.replace(/[^A-Za-z'’-]/g, '');
  return clean ? titleWord(clean) : '';
}

/** "Jim Smith Jr." from "John Smith Jr.": a made-up choice shaped like a whole-name label, so the real ones don't stand out. */
function withFirstName(label: string, first: string): string {
  const words = squash(label).split(' ');
  const at = words.findIndex((w) => w && !TITLES.test(w));
  if (words.length < 2 || at < 0) return first;
  words[at] = first;
  return words.join(' ');
}

/** What each person on a number is called in the first dropdown: their first name, or their whole name when two share it. */
export function nameLabels(names: (string | null)[]): string[] {
  const firsts = names.map(firstName);
  return names.map((n, i) => {
    const f = firsts[i];
    if (!f) return squash(n);
    return firsts.filter((x) => low(x) === low(f)).length > 1 ? squash(n) : f;
  });
}

export type Street = { prefix: string; base: string; suffix: string; after: string; ordinal: boolean };
/** The street out of an address: "45 N Sample Rd, Augusta, GA" → N · Sample · Rd. Null for a PO box or anything unclear. */
export function streetOf(address: unknown): Street | null {
  let s = squash(address).split(',')[0];
  if (!s || /^p\.?\s*o\.?\s*box\b/i.test(s) || /\bbox\s+\d/i.test(s)) return null;
  s = s.replace(/\s+(apt|apartment|unit|suite|ste|lot|bldg|building)\b.*$/i, '').replace(/\s*#.*$/, '').trim();
  s = s.replace(/^\d+[A-Za-z]?(?:[-/]\d+[A-Za-z]?)?\s+/, '');
  const words = s.split(' ').filter(Boolean);
  let prefix = '', suffix = '', after = '';
  if (words.length > 1 && DIRECTIONS.has(low(words[words.length - 1]).replace(/\.$/, ''))) after = words.pop()!;
  if (words.length > 1 && SUFFIXES.has(low(words[words.length - 1]).replace(/\.$/, ''))) suffix = words.pop()!;
  if (words.length > 1 && DIRECTIONS.has(low(words[0]).replace(/\.$/, ''))) prefix = words.shift()!;
  const base = words.join(' ');
  const ordinal = /^\d{1,3}(st|nd|rd|th)$/i.test(base);
  if (!base || base.length > 40 || (!ordinal && !/^[A-Za-z][A-Za-z .'’-]*$/.test(base))) return null;
  const fix = (w: string) => w.split(' ').map(titleWord).join(' ');
  const dir = (w: string) => w.replace(/\.$/, '').length <= 2 ? w.replace(/\.$/, '').toUpperCase() : titleWord(w);
  return { prefix: prefix && dir(prefix), base: ordinal ? low(base) : fix(base), suffix: fix(suffix), after: after && dir(after), ordinal };
}
const streetLabel = (st: Street, base = st.base) => [st.prefix, base, st.suffix, st.after].filter(Boolean).join(' ');
const ordinalOf = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;

// ── The questions ─────────────────────────────────────────────────────────────
function familyQuestion(r: () => number, answer: string | null, avoid: string[]): Question {
  const target = answer || pickOne(r, FIRST_NAMES);
  const taken = new Set([target, ...avoid].map(low).filter(Boolean));
  const options = [target, ...lookalikes(r, FIRST_NAMES, target, CHOICES - 1, taken)];
  return { id: 'family', label: LABELS.family, options: sortWords(options), answer };
}

function streetQuestion(r: () => number, st: Street | null): Question {
  const real = !!st;
  const street: Street = st || { prefix: '', base: pickOne(r, STREET_NAMES), suffix: pickOne(r, SUFFIX_FOR_FAKES), after: '', ordinal: false };
  let others: string[];
  if (street.ordinal) {
    const n = parseInt(street.base, 10);
    others = shuffled(r, Array.from({ length: 60 }, (_, i) => i + 1).filter((x) => x !== n)).slice(0, CHOICES - 1).map(ordinalOf);
  } else {
    others = lookalikes(r, STREET_NAMES, street.base, CHOICES - 1, new Set([low(street.base)]), 3);
  }
  const answer = streetLabel(street);
  const options = [answer, ...others.map((b) => streetLabel(street, b))];
  return { id: 'street', label: LABELS.street, options: sortWords(options), answer: real ? answer : null };
}

function monthQuestion(born: string | null): Question {
  return { id: 'month', label: LABELS.month, options: [...MONTHS], answer: born ? MONTHS[Number(born.slice(5, 7)) - 1] : null };
}

/** Eight years around theirs, the real one anywhere among them, so its place says nothing. */
function yearQuestion(r: () => number, born: string | null): Question {
  const year = born ? Number(born.slice(0, 4)) : 1935 + Math.floor(r() * 69);
  const at = Math.floor(r() * CHOICES);
  const step = 1 + Math.floor(r() * 2);
  const options = Array.from({ length: CHOICES }, (_, i) => String(year + (i - at) * step));
  return { id: 'year', label: LABELS.year, options, answer: born ? String(year) : null };
}

const KINDS: QuestionId[] = ['family', 'street', 'month'];

/** A question that looks like anyone's and matches no one: a number not on file, a name that isn't theirs, or too little on file to ask. */
export function fakeQuestions(seed: string): Question[] {
  const r = rngFrom(`fake:${seed}`);
  const id = pickOne(r, KINDS);
  return [id === 'family' ? familyQuestion(r, null, []) : id === 'street' ? streetQuestion(r, null) : monthQuestion(null)];
}

/** One question from their record: someone in their family, their street or their birthday month, whichever is on file. */
export function questionsFor(f: Facts | null, seed: string): Question[] {
  if (!f) return fakeQuestions(seed);
  const r = rngFrom(`real:${seed}`);
  const own = firstName(f.name);
  const family = [...new Set((f.family || []).map(firstName).filter((n) => n && low(n) !== low(own)))].sort();
  const street = streetOf(f.address);
  const born = birthdayIso(f.birthday);
  const can = KINDS.filter((id) => id === 'family' ? family.length > 0 : id === 'street' ? !!street : !!born);
  if (!can.length) return fakeQuestions(seed);
  const id = pickOne(r, can);
  if (id === 'family') return [familyQuestion(r, pickOne(r, family), [own, ...family])];
  return [id === 'street' ? streetQuestion(r, street) : monthQuestion(born)];
}

// ── Found by name (a number the church doesn't have) ──────────────────────────
const SUFFIXES_OF_NAMES = new Set(['jr', 'sr', 'ii', 'iii', 'iv']);
/** "o'neal", "smith", "jones" from "Mrs. Mary O'Neal Smith-Jones Jr.": lower case, no titles or Jr./Sr. */
export function nameWords(name: unknown): string[] {
  return squash(name).toLowerCase().replace(/['’.]/g, '').split(/[^a-z0-9]+/)
    .filter((w) => w && !TITLES.test(w) && !SUFFIXES_OF_NAMES.has(w));
}
/** Whether a record's name is the one they typed: the same first name, and every word of the last name in it. */
export function sameName(first: unknown, last: unknown, recordName: unknown): boolean {
  const f = nameWords(first)[0];
  const l = nameWords(last);
  const rec = nameWords(recordName);
  return !!f && l.length > 0 && rec[0] === f && l.every((w) => rec.slice(1).includes(w));
}
/** The name as one key ("mary smith jones"): the seed for its questions and the count of its wrong answers. */
export const nameKey = (first: unknown, last: unknown) => [nameWords(first)[0] || '', ...nameWords(last)].join(' ').trim();

type Pair = [QuestionId, QuestionId];
const NAME_FAKE_PLANS: Pair[] = [['family', 'month'], ['family', 'street'], ['family', 'month'], ['month', 'year']];
const build = (r: () => number, id: QuestionId, own: string, family: string[], street: Street | null, born: string | null) =>
  id === 'family' ? familyQuestion(r, family.length ? pickOne(r, family) : null, family.length ? [own, ...family] : [])
  : id === 'street' ? streetQuestion(r, street)
  : id === 'month' ? monthQuestion(born)
  : yearQuestion(r, born);

/** Two questions that look like anyone's and match no one: a name that isn't anyone's, or that two people share. */
export function fakeNameQuestions(seed: string): Question[] {
  const r = rngFrom(`fake-name:${seed}`);
  return pickOne(r, NAME_FAKE_PLANS).map((id) => build(r, id, '', [], null, null));
}

/** Two questions for someone found by name: their family and their birthday month or street, or with no family on
    file, their birthday month and year. Too little on file → questions nothing passes (they call the office). */
export function nameQuestionsFor(f: Facts | null, seed: string): Question[] {
  if (!f) return fakeNameQuestions(seed);
  const r = rngFrom(`name:${seed}`);
  const own = firstName(f.name);
  const family = [...new Set((f.family || []).map(firstName).filter((n) => n && low(n) !== low(own)))].sort();
  const street = streetOf(f.address);
  const born = birthdayIso(f.birthday);
  let plan: Pair | null = null;
  if (family.length) {
    const second = (['month', 'street'] as QuestionId[]).filter((id) => id === 'month' ? !!born : !!street);
    if (second.length) plan = ['family', pickOne(r, second)];
  } else if (born) plan = ['month', 'year'];
  if (!plan) return fakeNameQuestions(seed);
  return plan.map((id) => build(r, id, own, family, street, born));
}

/** The first dropdown: the first names of the people on the number among lookalikes, in A–Z order. */
export function nameChoices(seed: string, labels: string[]): string[] {
  const r = rngFrom(`names:${seed}`);
  const real = [...new Set(labels.filter(Boolean))];
  const avoid = new Set([...real.map(low), ...real.map((l) => low(firstName(l))).filter(Boolean)]);
  if (!real.length) {
    const target = pickOne(r, FIRST_NAMES);
    avoid.add(low(target));
    return sortWords([target, ...lookalikes(r, FIRST_NAMES, target, 4, avoid)]);
  }
  const want = Math.max(5, real.length + 2) - real.length;
  const others: string[] = [];
  for (let i = 0; others.length < want && i < want * 3; i++) {
    const label = real[i % real.length];
    const [x] = lookalikes(r, FIRST_NAMES, firstName(label) || label, 1, avoid);
    if (x) others.push(withFirstName(label, x));
  }
  return sortWords([...real, ...others]);
}

/** What the page is sent: the questions without their answers. */
export const forPage = (qs: Question[]) => qs.map(({ id, label, options }) => ({ id, label, options }));

/** Every question answered, and right. A question with no answer (a made-up one) is never right. */
export function answersMatch(qs: Question[], answers: unknown): boolean {
  const a = (answers && typeof answers === 'object' ? answers : {}) as Record<string, unknown>;
  return qs.length > 0 && qs.every((q) => q.answer != null && squash(a[q.id]) === q.answer);
}
