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
  assert.ok(!s.docs[0].html.includes('Ann Bell'), 'not on the sign-in sheet');
  assert.ok(s.docs[1].html.includes('Ann Bell'));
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
  const order = ['Ann Bell', 'Walter Ross'].map(n => s.docs[0].html.indexOf(n));
  assert.ok(order[0] > 0 && order[0] < order[1], 'A to Z on the page itself');
});

t('names are escaped on the page', () => {
  const s = lib.buildDinnerSheets(dinner([reply('<b>Ann</b>', '5550102001', '2')]));
  assert.ok(!s.docs[0].html.includes('<b>Ann</b>') && s.docs[0].html.includes('&lt;b&gt;Ann'));
});

console.log(`\n${ok} dinner-sheet checks passed`);
