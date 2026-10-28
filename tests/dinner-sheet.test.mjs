// A dinner's printed sheets (Pillar/src/lib/dinnerSheet.js): who is on the sign-in sheet and in
// what order, how many plates each, and who asked for a plate to go — the separate sheet, with
// room to write in more.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PILLAR = path.resolve(import.meta.dirname, '..');
const OUT = path.join(import.meta.dirname, 'build');
fs.mkdirSync(OUT, { recursive: true });

const load = async (file, out, replace) => {
  let src = fs.readFileSync(path.join(PILLAR, file), 'utf8');
  for (const [a, b] of replace) { assert.ok(src.includes(a), `${file}: ${a}`); src = src.replace(a, b); }
  const to = path.join(OUT, out);
  fs.writeFileSync(to, src);
  return import(pathToFileURL(to).href);
};

const theme = pathToFileURL(path.join(PILLAR, 'src/lib/docTheme.js')).href;
const rsvp = await load('src/lib/rsvp.js', 'rsvp-dinner.mjs', []);
const lib = await load('src/lib/dinnerSheet.js', 'dinnerSheet.mjs', [
  ["from './docTheme'", `from '${theme}'`],
  ["from './rsvp'", `from '${pathToFileURL(path.join(OUT, 'rsvp-dinner.mjs')).href}'`],
]);

let ok = 0; const t = (n, f) => { f(); ok++; console.log('  ✓', n); };

/* A dinner as the Texting page has it: replies, each on a thread, and the tally of them. */
let at = 0;
const reply = (name, number, body) => ({
  id: `r${++at}`, body, direction: 'in', created_at: new Date(Date.UTC(2026, 9, 21, 12, at)).toISOString(),
  thread: { number }, who: name, to_name: '',
});
const dinner = replies => ({
  label: 'Wednesday night supper', sentAt: '2026-10-20T15:00:00Z', replies,
  tally: rsvp.tallyReplies(replies.map(r => ({ ...r, from: r.thread.number }))),
});

console.log('\n── a plate to go ──');

t('asked for in the ways people put it', () => {
  for (const s of ['2 to go please', 'One plate to go', 'Can we get ours to go?', 'to-go for 3', 'togo 2',
    'Take out for 2', 'carryout', 'We will pick up 3 plates', 'grab and go for us', 'to go plates x2']) {
    assert.ok(lib.wantsToGo(s), s);
  }
});

t('but "love to go" is not a plate to go', () => {
  for (const s of ['We would love to go!', 'Yes, planning to go', '3', 'Count us in, 4', 'Want to go but cannot', 'No thanks']) {
    assert.ok(!lib.wantsToGo(s), s);
  }
});

console.log('\n── the sign-in sheet ──');

t('everyone coming, A to Z, with their plates — not the ones who said no', () => {
  const d = dinner([
    reply('Walter Ross', '5550102003', '2'),
    reply('Ann Bell', '5550102001', 'Yes, 3 of us'),
    reply('Carl Dean', '5550102002', 'No thanks'),
    reply('(555) 010-2009', '5550102009', '1'),
  ]);
  const p = lib.dinnerPeople(d);
  assert.deepStrictEqual(p.eatIn.map(x => [x.name, x.plates]), [['Ann Bell', 3], ['Walter Ross', 2], ['(555) 010-2009', 1]],
    'by name, and a number with no name to it last');
  assert.strictEqual(p.plates, 6);
  assert.deepStrictEqual(p.toGo, []);
});

t('the latest answer is the one counted', () => {
  const p = lib.dinnerPeople(dinner([reply('Ann Bell', '5550102001', '2'), reply('Ann Bell', '5550102001', 'Make that 4')]));
  assert.deepStrictEqual(p.eatIn.map(x => x.plates), [4]);
});

t('a reply that is not a number is still on it, plates left to fill in', () => {
  const p = lib.dinnerPeople(dinner([reply('Ann Bell', '5550102001', 'What time does it start?')]));
  assert.deepStrictEqual(p.eatIn.map(x => [x.name, x.plates]), [['Ann Bell', null]]);
});

console.log('\n── the to-go sheet ──');

t('a plate to go moves them to their own sheet, with what they said', () => {
  const p = lib.dinnerPeople(dinner([
    reply('Ruth Bell', '5550102004', '3'),
    reply('Ruth Bell', '5550102004', 'Could we get those to go?'),
    reply('Ann Bell', '5550102001', '2'),
  ]));
  assert.deepStrictEqual(p.eatIn.map(x => x.name), ['Ann Bell']);
  assert.deepStrictEqual(p.toGo.map(x => [x.name, x.plates, x.note]), [['Ruth Bell', 3, 'Could we get those to go?']],
    'the 3 they said before asking still counts');
  assert.strictEqual(p.toGoPlates, 3);
});

t('with no number ever given, the plates are left to fill in', () => {
  const p = lib.dinnerPeople(dinner([reply('Ruth Bell', '5550102004', 'Can I get a plate to go?')]));
  assert.deepStrictEqual(p.toGo.map(x => [x.name, x.plates]), [['Ruth Bell', null]]);
});

t('two sheets, the to-go one always with room to write in', () => {
  const s = lib.buildDinnerSheets(dinner([reply('Ann Bell', '5550102001', '2 to go please')]));
  assert.deepStrictEqual(s.docs.map(d => d.title), ['Dinner sign-in', 'To-go plates']);
  assert.ok(!s.docs[0].html.includes('Bell, Ann'), 'not on the sign-in sheet');
  assert.ok(s.docs[1].html.includes('Bell, Ann'));
  assert.ok(!s.docs[1].html.includes('2 to go please') && !/What they said/i.test(s.docs[1].html),
    'names and plates only, not what they said');
  const rows = (s.docs[1].html.match(/<tr>/g) || []).length;
  assert.ok(rows >= 13, `one request and twelve blank rows (${rows} rows)`);
  assert.strictEqual(s.filename, 'dinner-2026-10-20');
  for (const d of s.docs) {
    assert.ok(!d.html.includes('Wednesday night supper'), `${d.title}: not the text that asked, either`);
    for (const said of ['A to Z', 'room for more', 'Confidential', 'Dinner text sent', '>People<', '>To go<']) {
      assert.ok(!d.html.includes(said), `${d.title}: nothing it says twice or explains (${said})`);
    }
    assert.strictEqual((d.html.match(/October 20, 2026/g) || []).length, 1, `${d.title}: the date once`);
  }
});

t('a box for cash and a box for card on every row, written-in ones too', () => {
  const s = lib.buildDinnerSheets(dinner([reply('Walter Ross', '5550102003', '2'), reply('Ann Bell', '5550102001', '3'),
    reply('June Akers', '5550102005', '2 to go please')]));
  for (const d of s.docs) {
    assert.ok(/>Cash<\/th>/.test(d.html) && />Card<\/th>/.test(d.html), `${d.title}: Cash and Card columns`);
  }
  const boxes = html => (html.match(/border:1\.5px solid #333/g) || []).length;
  assert.strictEqual(boxes(s.docs[0].html), 2 * 3, 'two people coming: here, cash and card each');
  assert.strictEqual(boxes(s.docs[1].html), 13 * 3, 'one to go and twelve to write in: done, cash and card each');
  const order = ['Bell, Ann', 'Ross, Walter'].map(n => s.docs[0].html.indexOf(n));
  assert.ok(order[0] > 0 && order[0] < order[1], 'A to Z on the page itself');
});

t('by last name, written last name first, on both sheets', () => {
  const d = dinner([
    reply('Amy Zimmer', '5550102011', '2'),
    reply('Zach Adams', '5550102012', '1'),
    reply('Bob Miller Jr.', '5550102013', '3'),
    reply('Aaron + Michele, Hyndman', '5550102014', '2'),
    reply('(555) 010-2019', '5550102019', '1'),
    reply('Cora Adams', '5550102015', '1 to go'),
    reply('Al Baker', '5550102016', '2 to go'),
  ]);
  const p = lib.dinnerPeople(d);
  assert.deepStrictEqual(p.eatIn.map(x => x.name),
    ['Zach Adams', 'Aaron + Michele, Hyndman', 'Bob Miller Jr.', 'Amy Zimmer', '(555) 010-2019']);
  assert.deepStrictEqual(p.toGo.map(x => x.name), ['Cora Adams', 'Al Baker'], 'the to-go sheet too');
  const s = lib.buildDinnerSheets(d);
  const pos = (html, names) => names.map(n => html.indexOf(n));
  const signIn = pos(s.docs[0].html, ['Adams, Zach', 'Hyndman, Aaron + Michele', 'Miller Jr., Bob', 'Zimmer, Amy', '(555) 010-2019']);
  assert.ok(signIn.every((x, i) => x > 0 && (i === 0 || x > signIn[i - 1])), `sign-in order ${signIn}`);
  const toGo = pos(s.docs[1].html, ['Adams, Cora', 'Baker, Al']);
  assert.ok(toGo[0] > 0 && toGo[0] < toGo[1], `to-go order ${toGo}`);
});

t('names are escaped on the page', () => {
  const s = lib.buildDinnerSheets(dinner([reply('<b>Ann</b>', '5550102001', '2')]));
  assert.ok(!s.docs[0].html.includes('<b>Ann</b>') && s.docs[0].html.includes('&lt;b&gt;Ann'));
});

console.log('\n── dine-in and to-go, exactly ──');

/* Real replies to the dinner text (names made up), and what each one is: plates, eating in, to go. */
const SAID = [
  ['6 Dine-In\n1 To-Go \nThank you ', 7, 6, 1],
  ['2 dine-in, 1 to -go please and thank you 😉', 3, 2, 1],
  ['2 in 1 go', 3, 2, 1],
  ['1 dine in. 1 to go ', 2, 1, 1],
  ['1 to go ', 1, 0, 1],
  ['2 to go ', 2, 0, 2],
  ['1 to-go kitchen duty', 1, 0, 1],
  ['4 for Ann Hart-to go', 4, 0, 4],
  ['Dine in - 2', 2, 2, 0],
  ['Bob and Amy Lane -2 Dine in for Wednesday supper', 2, 2, 0],
  ['2-fine in', 2, 2, 0],
  ['Carol & Buster Lane; 2 dine-in', 2, 2, 0],
  ['One meal at the church and One meal to go please. Thank you!', 2, 1, 1],
  ['One meal for me and one to go for Diana, please.', 2, 1, 1],
  ['Please put me down for one dinner there and one meal to go, please. Thank you!', 2, 1, 1],
  ['2 adults 2 kids. Count the Lane family in.', 4, 4, 0],
  ['to go plates x2', 2, 0, 2],
  ['togo 2', 2, 0, 2],
  ['Take out for 2', 2, 0, 2],
];

t('every number with what it is for, added up: "6 dine-in 1 to-go" is 7, one of them to go', () => {
  for (const [text, plates, dineIn, toGo] of SAID) {
    const h = rsvp.parseHeadcount(text);
    assert.strictEqual(h?.count, plates, text);
    assert.deepStrictEqual([h.split.dineIn, h.split.toGo], [dineIn, toGo], text);
  }
});

t('plain replies read as before; "love to go" and a time are not plates', () => {
  for (const [text, n] of [['3', 3], ['2 please', 2], ['Count us in, 4', 4], ['Cranes two', 2], ['Bob and Joanne', 2],
    ['0, sorry we just can\'t get there in time.', 0], ['2 of us would love to go', 2], ['LeAnna, 1 ticket if there are any left!', 1]]) {
    assert.strictEqual(rsvp.parseHeadcount(text)?.count, n, text);
    assert.ok(!rsvp.parseHeadcount(text).split, text);
  }
  assert.strictEqual(rsvp.parseHeadcount('We would love to go!'), null);
  assert.deepStrictEqual(rsvp.parseHeadcount('I am gonna be 15 minutes late. I\'ll be there at 5:30.'), { count: 1, basis: 'yes' },
    'the 30 of 5:30 is not 30 plates');
});

t('"4 plates, 2 to go" is 4 with two of them to go — a guess, so check-in shows what they texted', () => {
  const s = rsvp.parsePlates('4 plates, 2 to go');
  assert.deepStrictEqual([s.total, s.dineIn, s.toGo, s.sure], [4, 2, 2, false]);
});

t('one person, eating in and to go: on both sheets, with the right plates on each', () => {
  const p = lib.dinnerPeople(dinner([reply('Ann Bell', '5550103001', '6 Dine-In\n1 To-Go \nThank you ')]));
  assert.deepStrictEqual(p.eatIn.map(x => [x.name, x.plates]), [['Ann Bell', 6]]);
  assert.deepStrictEqual(p.toGo.map(x => [x.name, x.plates]), [['Ann Bell', 1]]);
  assert.deepStrictEqual([p.plates, p.toGoPlates], [6, 1]);
  const [a] = p.people;
  assert.deepStrictEqual([a.plates, a.dineIn, a.toGo, a.askedToGo, a.sure], [7, 6, 1, true, true]);
  assert.deepStrictEqual(a.said, ['6 Dine-In 1 To-Go Thank you']);
});

t('"add 1 more to go" adds to what they said before, in the count and the split', () => {
  const d = dinner([reply('Cal Moore', '5550103002', '2 dine in'), reply('Cal Moore', '5550103002', 'Please add 1 more to go plate for us. Thanks.')]);
  assert.strictEqual(d.tally.total, 3);
  const [a] = lib.dinnerPeople(d).people;
  assert.deepStrictEqual([a.plates, a.dineIn, a.toGo, a.sure], [3, 2, 1, true]);
});

t('"one of those to go" takes one of the plates already reserved; "those to go" takes them all', () => {
  let [a] = lib.dinnerPeople(dinner([reply('Dee Ross', '5550103003', '3'), reply('Dee Ross', '5550103003', 'Can one of those be to go?')])).people;
  assert.deepStrictEqual([a.plates, a.dineIn, a.toGo], [3, 2, 1]);
  [a] = lib.dinnerPeople(dinner([reply('Dee Ross', '5550103003', '3'), reply('Dee Ross', '5550103003', 'Could we get those to go?')])).people;
  assert.deepStrictEqual([a.plates, a.dineIn, a.toGo], [3, 0, 3]);
});

t('"2 dine in" then "1 to go" is the latest, as the count is — but not sure, so it shows what they texted', () => {
  const [a] = lib.dinnerPeople(dinner([reply('Eve Hall', '5550103004', '2 dine in'), reply('Eve Hall', '5550103004', '1 to go')])).people;
  assert.deepStrictEqual([a.plates, a.dineIn, a.toGo, a.sure], [1, 0, 1, false]);
  assert.deepStrictEqual(a.said, ['2 dine in', '1 to go']);
  const [b] = lib.dinnerPeople(dinner([reply('Eve Hall', '5550103004', '2 dine in'), reply('Eve Hall', '5550103004', 'Actually just 1 to go')])).people;
  assert.strictEqual(b.sure, true);
});

t('a number set in Responses is the whole, and the to-go plates stay within it', () => {
  const r = reply('Fay Lim', '5550103005', '6 dine in 1 to go');
  const d = dinner([{ ...r, rsvp_count: 4 }]);
  const [a] = lib.dinnerPeople(d).people;
  assert.deepStrictEqual([a.plates, a.dineIn, a.toGo], [4, 3, 1]);
});

t('a date is not plates: "RSVP for Nov 14 Women\'s Event" is not 14', () => {
  assert.deepStrictEqual(rsvp.parseHeadcount("RSVP for Nov 14 Women's Event. I plan to attend!"), { count: 1, basis: 'yes' });
  assert.strictEqual(rsvp.parseHeadcount('Coming the 30th, 2 of us')?.count, 2);
  assert.strictEqual(rsvp.parseHeadcount('October 30 - 3 dine in')?.count, 3);
  assert.strictEqual(rsvp.parseHeadcount('May 2 of us come?')?.count, 2, '"may" is not a month here');
});

t('a heart, a 👍 or a thank-you after their answer leaves it standing, in the count and on the sheets', () => {
  const d = dinner([reply('Gus Park', '5550103006', '1 dine in please'), reply('Gus Park', '5550103006', 'Loved “Reservation received. Thank you!”'),
    reply('Hal Reed', '5550103007', '2 dine-in, 1 to -go please'), reply('Hal Reed', '5550103007', '👍')]);
  assert.strictEqual(d.tally.total, 4);
  assert.deepStrictEqual([d.tally.counted.length, d.tally.unclear.length], [2, 0]);
  const p = lib.dinnerPeople(d);
  assert.deepStrictEqual(p.people.map(x => [x.name, x.dineIn, x.toGo]), [['Gus Park', 1, 0], ['Hal Reed', 2, 1]]);
});

t('a number set in Responses still decides, on whichever reply it was set', () => {
  const a = reply('Ida Fox', '5550103008', 'Bruce and Joanne?');
  const d = dinner([{ ...a, rsvp_count: 2 }, reply('Ida Fox', '5550103008', '👍')]);
  assert.strictEqual(d.tally.total, 2);
  const e = dinner([reply('Ida Fox', '5550103008', '3'), { ...reply('Ida Fox', '5550103008', 'thanks'), rsvp_excluded: true }]);
  assert.deepStrictEqual([e.tally.total, e.tally.excluded.length], [0, 1]);
});

const ts = await import(pathToFileURL(path.join(PILLAR, 'supabase/functions/_shared/rsvp.ts')).href);
t('the server (the "Reservation received" text) reads every reply exactly as Pillar does', () => {
  for (const text of [...SAID.map(x => x[0]), '3', '2 please', '4 plates, 2 to go', 'I am gonna be 15 minutes late. I\'ll be there at 5:30.',
    'We would love to go!', 'Please add 1 more to go plate', 'Can one of those be to go?', 'Loved “Dinner is Wednesday at 6”',
    'Bruce and Joanne', '0', 'Yes', "RSVP for Nov 14 Women's Event. I plan to attend!", 'Coming the 30th, 2 of us', 'May 2 of us come?']) {
    assert.deepStrictEqual(ts.parseHeadcount(text), rsvp.parseHeadcount(text), text);
  }
});

console.log(`\n${ok} dinner-sheet checks passed`);
