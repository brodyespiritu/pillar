import { esc, C, FONT, docShell, metric } from './docTheme';
import { parseHeadcount } from './rsvp';

/*
 * A dinner's printed sheets (user, 2026-10-21: "add an option under the typing
 * bar that says 'Export'. When clicked, it prints a spreadsheet of everyone that
 * responded in alphabetical order. It should have the number of plates, and a
 * place to put a checkmark. If someone comments that they want a plate to go,
 * put that on a separate spreadsheet with empty spaces below for more areas to
 * write in."), and a box each for cash and card (user, 2026-10-21: "there
 * also needs to be a checkbox for Cash and card. Make sure its alphabatized").
 * Names and plates only — not what they said, nor the text that asked
 * (user, 2026-10-21: "I just need number of plates and their names", "remove
 * what they said from other sheet to"). Nothing a sheet says twice or explains
 * (2026-10-21: "Remove redundant informational and instructional text"): the
 * title, the church and the date, the plates, and the grid.
 *
 * Read from the dinner as the Texting page has it (lib/smsHistory): the tally
 * decides the plates — one answer per phone, the latest, or whatever a person
 * set in Responses — and every reply that person sent decides whether they
 * asked for it to go. Someone who said no, or whom Responses left out of the
 * count, is not on either sheet. A last reply that is not a number ("can we
 * get those to go?") keeps the number they gave before it; with none at all,
 * the plates are left blank to fill in.
 */

const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();
const last10 = n => String(n || '').replace(/\D/g, '').slice(-10);

/*
 * Asking for a plate to go. "To go" alone is also "we'd love to go", so a bare
 * "to go" counts only beside a plate, a number or "please"; to-go, togo, take
 * out, carry out and grab-and-go count however they are put.
 */
const TO_GO = [
  /\bto-go\b|\btogo\b/i,
  /\b(?:plates?|meals?|dinners?|orders?|box(?:es)?|it|them|ours?|mine|that|those|all|both|one|two|three|four|five|six|\d+)\s+to\s+go\b/i,
  /\bto\s+go\s+(?:plates?|box(?:es)?|containers?|orders?|please|pls)\b/i,
  /\b(?:take|carry)[\s-]?out\b|\btakeaway\b/i,
  /\bgrab[\s-]+(?:and|n|&)[\s-]+go\b/i,
  /\bpick(?:ing|ed)?[\s-]?up\b.*\b(?:plates?|dinners?|meals?|food|orders?)\b/i,
  /\b(?:plates?|dinners?|meals?|food|orders?)\b.*\bpick(?:ing|ed)?[\s-]?up\b/i,
];
export const wantsToGo = text => TO_GO.some(re => re.test(clean(text)));

/* By name, A to Z; a phone number with no name to it goes last. */
const byName = (a, b) => {
  const named = s => /^[a-z]/i.test(s);
  if (named(a.name) !== named(b.name)) return named(a.name) ? -1 : 1;
  return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
};

/*
 * Who is coming to a dinner, from a history item ({ replies, tally }):
 * { eatIn: [{ key, name, plates }], toGo: [{ key, name, plates, note }], plates, toGoPlates },
 * where `key` is their number's last ten digits (the check-in's person).
 * `plates` is null when the reply could not be read as a number.
 */
export function dinnerPeople(item) {
  const tally = item?.tally;
  if (!tally) return { eatIn: [], toGo: [], plates: 0, toGoPlates: 0 };
  /* Everything each person said about this dinner, oldest first. */
  const said = new Map();
  const nameOf = new Map();
  for (const r of [...(item.replies || [])].sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')))) {
    if ((r.direction || 'in') !== 'in') continue;
    const k = last10(r.thread?.number || r.from || r.to_number);
    if (!k) continue;
    if (!said.has(k)) said.set(k, []);
    said.get(k).push(clean(r.body));
    if (r.who) nameOf.set(k, clean(r.who));
  }

  const eatIn = [];
  const toGo = [];
  const coming = [
    ...tally.counted.map(row => ({ row, plates: row.count })),
    ...tally.unclear.map(row => ({ row, plates: null })),
  ];
  for (const { row, plates: counted } of coming) {
    const words = said.get(row.key) || [clean(row.body)];
    const earlier = [...words].reverse().map(w => parseHeadcount(w)?.count).find(n => n > 0);
    const plates = counted ?? earlier ?? null;
    const person = { key: row.key, name: nameOf.get(row.key) || clean(row.name) || row.key, plates };
    const asked = words.filter(wantsToGo);
    if (asked.length) toGo.push({ ...person, note: asked.join(' · ') });
    else eatIn.push(person);
  }
  eatIn.sort(byName);
  toGo.sort(byName);
  const sum = list => list.reduce((n, p) => n + (p.plates || 0), 0);
  return { eatIn, toGo, plates: sum(eatIn), toGoPlates: sum(toGo) };
}

/* ── The sheets: a grid to tick down, the way it is used on the night ── */
const cell = `border:1px solid #b9b9b9;padding:8px 9px;font-family:${FONT};font-size:10.5pt;color:${C.ink};vertical-align:middle;`;
const head = `${cell}background:${C.gray};font-size:8pt;font-weight:700;text-transform:uppercase;letter-spacing:0.5px;text-align:left;`;
const box = '<span style="display:inline-block;width:14px;height:14px;border:1.5px solid #333;border-radius:2px;"></span>';
const sheet = (cols, heads, rows) => `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;table-layout:fixed;">
  <colgroup>${cols.map(w => `<col${w ? ` style="width:${w}"` : ''}>`).join('')}</colgroup>
  <thead><tr>${heads.map(([t, align]) => `<th style="${head}${align ? `text-align:${align};` : ''}">${t}</th>`).join('')}</tr></thead>
  <tbody>${rows}</tbody></table>`;
const platesCell = p => `<td style="${cell}text-align:center;font-weight:700;">${p === null || p === undefined ? '' : p}</td>`;
const boxCell = `<td style="${cell}text-align:center;">${box}</td>`;
/* How they paid: a box for cash and a box for card, on every row. */
const PAID = [['Cash', 'center'], ['Card', 'center']];
const paidCells = boxCell + boxCell;

const WRITE_INS = 12;

/* The grid, straight under the plates. */
const grid = inner => `<tr><td style="padding-top:16px;">${inner}</td></tr>`;

/*
 * Both sheets, for DocPreviewModal's `docs`: [sign-in, to go]. The to-go sheet
 * is always there, with room under the requests to write in more.
 */
export function buildDinnerSheets(item, now = new Date()) {
  const { eatIn, toGo, plates, toGoPlates } = dinnerPeople(item);
  const sent = item?.sentAt ? new Date(item.sentAt) : null;
  const when = (sent || now).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  const day = (sent || now).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const platesWord = n => (n === 1 ? 'Plate' : 'Plates');

  const signIn = docShell({
    docTitle: 'Dinner sign-in',
    heading: 'Dinner sign-in',
    today: when,
    footer: false,
    metricsRow: metric(plates, platesWord(plates)),
    body: grid(sheet(['46px', '', '72px', '56px', '56px'],
      [['Here', 'center'], ['Name'], ['Plates', 'center'], ...PAID],
      eatIn.length
        ? eatIn.map(p => `<tr>${boxCell}<td style="${cell}">${esc(p.name)}</td>${platesCell(p.plates)}${paidCells}</tr>`).join('')
        : `<tr><td colspan="5" style="${cell}color:${C.faint};font-style:italic;">Nobody has said they are coming yet.</td></tr>`)),
  });

  const blanks = Array.from({ length: WRITE_INS },
    () => `<tr><td style="${cell}height:20px;text-align:center;">${box}</td><td style="${cell}"></td><td style="${cell}"></td>${paidCells}</tr>`).join('');
  const toGoSheet = docShell({
    docTitle: 'To-go plates',
    heading: 'To-go plates',
    today: when,
    footer: false,
    metricsRow: metric(toGoPlates, platesWord(toGoPlates)),
    body: grid(sheet(['46px', '', '72px', '56px', '56px'],
      [['Done', 'center'], ['Name'], ['Plates', 'center'], ...PAID],
      toGo.map(p => `<tr>${boxCell}<td style="${cell}">${esc(p.name)}</td>${platesCell(p.plates)}${paidCells}</tr>`).join('')
        + blanks)),
  });

  const stamp = (sent || now).toISOString().slice(0, 10);
  return {
    filename: `dinner-${stamp}`,
    heading: day,
    docs: [
      { title: 'Dinner sign-in', html: signIn, landscape: false },
      { title: 'To-go plates', html: toGoSheet, landscape: false },
    ],
  };
}
