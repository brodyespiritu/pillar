/*
 * Counting heads from a text reply.
 *
 * Written against the real replies to a Bethesda dinner invite, which look
 * nothing like a form: "2 please", "Cranes two", "Bruce and Joanne", "Olivers:
 * 5", "0. I'll be out of town", "Two Cooneys for chicken", and iOS tapbacks
 * like 'Loved "Good afternoon…"'.
 *
 * Returns { count, basis } — or null when the message is not an RSVP at all,
 * so chatter is left out of the total rather than silently counted as zero.
 */

const WORD_NUMBERS = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
  seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
};

/* An iPhone reaction arrives as a whole message quoting the original. It is
   not an answer, and its quoted text is full of numbers. */
const TAPBACK = /^(loved|liked|laughed at|emphasi[sz]ed|disliked|questioned)\s+[“"]/i;

const DECLINE = new RegExp([
  "can'?t (?:make|come|be|attend)", 'cannot (?:make|come|be|attend)',
  "won'?t be (?:able|there|attending|coming)", "won'?t make it",
  'unable to', 'not going', 'not coming', 'not (?:be )?attending', 'out of town',
  'wish i could', 'watch on youtube', 'remove my name',
  'have to miss', 'have to skip', 'not able to', 'count us out',
  // Plain refusals, which people send far more often than a phrase.
  '^no\\b', '^nope\\b', 'no thanks', '\\bnone\\b', 'not this (?:week|time|one)',
].join('|'), 'i');

const AFFIRM = /\b(?:yes|we'?ll be there|will be there|plan(?:ning)? to (?:attend|be there)|count (?:me|us) in|i'?ll be there|officially be there)\b/i;

/* Numbers that are measuring something else: "still working 7 days",
   "at 6:30", "for 2 weeks". */
const UNIT_AFTER = /^\s*(?:days?|weeks?|months?|years?|hours?|minutes?|mins?|am|pm|o'?clock|:\d)/i;

/* A day of the month, not plates: "Nov 14", "October 30", "the 14th" (user, 2026-10-28: "RSVP for
   Nov 14 Women's Event" had counted as 14 plates). "May" is left out: "may 2 of us come". */
const MONTH_BEFORE = /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s*$/i;
const ORDINAL_AFTER = /^(?:st|nd|rd|th)\b/i;

const clean = s => String(s || '').replace(/\s+/g, ' ').trim();

/* The first number that reads like a headcount, or null. */
function digitCount(text) {
  const re = /(\d{1,2})(?!\d)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const after = text.slice(m.index + m[0].length);
    if (UNIT_AFTER.test(after)) continue;              // "7 days", "6:30"
    if (/[\d:/]/.test(text[m.index - 1] || '')) continue;   // the "30" of "5:30" — a time, not 30 plates
    if (MONTH_BEFORE.test(text.slice(0, m.index)) || ORDINAL_AFTER.test(after)) continue;   // "Nov 14", "the 14th"
    const n = Number(m[1]);
    if (n >= 0 && n <= 40) return n;                   // a plate count, not a phone number
  }
  return null;
}

function wordCount(text) {
  const m = text.match(new RegExp(`\\b(${Object.keys(WORD_NUMBERS).join('|')})\\b`, 'i'));
  return m ? WORD_NUMBERS[m[1].toLowerCase()] : null;
}

/*
 * "Bruce and Joanne", "Buster & Carol Johnson plan to attend", "Rita and I".
 * Trailing intent ("plan to attend") is stripped first so it isn't mistaken
 * for another name.
 */
function nameCount(text) {
  let s = text
    .replace(/^\s*(?:yes|hi|hello|this is|it'?s)\b[,: ]*/i, '')
    .replace(/\b(?:plan(?:ning)? to (?:attend|be there|come)|will be there|we will be there|are coming|plan to)\b.*$/i, '')
    .replace(/\b(?:for|to)\s+(?:chicken|supper|dinner|the meal)\b.*$/i, '')
    .replace(/[.!?].*$/, '')                            // first sentence only
    .trim();
  if (!s) return null;

  const parts = s.split(/\s*(?:,|&|\+|\band\b)\s*/i).map(p => p.trim()).filter(Boolean);
  if (parts.length < 2) return null;

  // Each part must look like a person: a capitalised word, or "I"/"me"/"myself".
  const people = parts.filter(p =>
    /^(?:i|me|myself|my (?:wife|husband|son|daughter|mom|dad|mother|father))\b/i.test(p)
    || /^[A-Z][a-z'’-]+/.test(p));
  return people.length >= 2 ? people.length : null;
}

/*
 * Dine-in and to-go, from one reply (user, 2026-10-28: "make sure the to-go and dine in is
 * extremely accurate" — "6 Dine-In 1 To-Go" had counted as 6 plates, all of them to go, because
 * only the first number was read and any mention of to-go made every plate to-go).
 *
 * Every number in the reply, with what it is for: what follows it ("6 dine-in", "1 to-go",
 * "2 in 1 go", "one meal there", "4 for Sondra Hart-to go"), or failing that what comes just
 * before it ("Dine in - 2", "to-go for 3"). Then added up: "6 dine-in 1 to-go" is 7, six eating
 * in and one to go. A number that says nothing, joined to a to-go one by "and", eats in beside it
 * ("one meal for me and one to go" is 1 + 1); joined by a comma it is the whole, with the to-go
 * part inside it ("4 plates, 2 to go" is 4, two of them to go) — a guess, so `sure` is false.
 * Head counts add up too: "2 adults 2 kids" is 4. "Add 1 more to go plate" is `more`: it adds to
 * what they said before rather than replacing it. "One of those to go" is `back`: that many of
 * the plates they already reserved go, and the whole stays.
 *
 * { total, dineIn, toGo, more, back, sure }, or null when no number in it says what it is for —
 * then the reply is read the plain way, below.
 */
const NUMBER = new RegExp(`(\\d{1,2})(?!\\d)|\\b(${Object.keys(WORD_NUMBERS).join('|')})\\b`, 'gi');
const PEOPLE = /^(?:adults?|kids?|children|grandkids?|grandchildren|people|persons?|guests?)\b/;
const FILLER = /^(?:plates?|meals?|dinners?|suppers?|orders?|box(?:es)?|servings?|more|extra|additional|of (?:them|those|these|us))\b/;
const GO_NEXT = /^(?:to go|togo|go|take ?out|takeaway|carry ?out|pick ?up|grab (?:and|n|&) go)\b/;
const EAT_NEXT = /^(?:dine in|dining in|eat(?:ing)? in|dine|eat|eating|in|here|there|inside|at (?:the )?church|sit ?down)\b/;
const GO_NEAR = /\b(?:to go|togo|take ?out|takeaway|carry ?out|grab (?:and|n|&) go)\b/;
const EAT_NEAR = /\b(?:dine in|dining in|eat(?:ing)? in|at (?:the )?church)\b/;
const WANT_TO_GO = /\b(?:love|like|want|wants|plan|planning|going|able|have|need|hope|hoping|ready|got|good)\s+to go\b/;
const BREAK = /\band\b|&|\+|\bplus\b|,|;|\.(?!\d)|\?|!/;
const ANDS = /\band\b|&|\+|\bplus\b/;
const MORE = /\b(?:add|another)\b|\b(?:\d{1,2}|one|two|three|four|five)\s+(?:more|extra|additional)\b/;
const BACK = /\b(?:of (?:those|them|these|ours?)|those|them)\b/;

const normal = raw => clean(raw).toLowerCase()
  .replace(/\bto\s*-\s*go\b/g, 'to go')
  .replace(/(\d)\s*-?\s*[df]ine\s*-?\s*in\b/g, '$1 dine in')
  .replace(/\bdine\s*-\s*in\b/g, 'dine in')
  .replace(/\bx\s*(\d)/g, ' $1');

const goesNear = part => GO_NEAR.test(part) && !WANT_TO_GO.test(part);

export function parsePlates(raw) {
  const t = normal(raw);
  if (!t) return null;
  const found = [];
  for (const m of t.matchAll(NUMBER)) {
    const start = m.index, end = start + m[0].length;
    if (/[\d:/]/.test(t[start - 1] || '')) continue;                 // part of a time, a date or a longer number
    if (MONTH_BEFORE.test(t.slice(0, start)) || ORDINAL_AFTER.test(t.slice(end))) continue;   // "nov 14", "the 14th"
    if (UNIT_AFTER.test(t.slice(end))) continue;                    // "7 days", "6:30"
    const n = m[1] ? Number(m[1]) : WORD_NUMBERS[m[2].toLowerCase()];
    if (n > 40) continue;                                           // not a plate count
    found.push({ n, start, end });
  }
  if (!found.length) return null;

  const parts = found.map((f, i) => {
    const after = t.slice(f.end, i + 1 < found.length ? found[i + 1].start : t.length);
    const before = t.slice(i ? found[i - 1].end : 0, f.start);
    /* What follows it, past "plates", "more", "adults" and the like. */
    let rest = after, noun = false;
    for (let prev = null; prev !== rest;) {
      prev = rest;
      rest = rest.replace(/^[\s\-–:()]+/, '');
      const p = rest.match(PEOPLE);
      if (p) { noun = true; rest = rest.slice(p[0].length); continue; }
      const q = rest.match(FILLER);
      if (q) rest = rest.slice(q[0].length);
    }
    const near = after.split(BREAK)[0];
    const lead = before.split(BREAK).pop();
    const kind = GO_NEXT.test(rest) ? 'go' : EAT_NEXT.test(rest) ? 'eat'
      : goesNear(near) ? 'go' : EAT_NEAR.test(near) ? 'eat'
        : goesNear(lead) ? 'go' : EAT_NEAR.test(lead) ? 'eat' : null;
    const joinedAfter = after.match(BREAK)?.[0] || '';
    const joinedBefore = i ? (before.match(BREAK)?.[0] || '') : '';
    const joined = ANDS.test(joinedAfter) || ANDS.test(joinedBefore) ? 'and' : joinedAfter || joinedBefore ? 'comma' : '';
    return { n: f.n, kind, noun, joined };
  });

  const sum = list => list.reduce((x, p) => x + p.n, 0);
  const go = parts.filter(p => p.kind === 'go');
  const eat = parts.filter(p => p.kind === 'eat');
  const bare = parts.filter(p => !p.kind);
  const more = MORE.test(t);

  if (!go.length && !eat.length) {
    const heads = bare.filter(p => p.noun);
    if (heads.length >= 2) return { total: sum(heads), dineIn: sum(heads), toGo: 0, more, back: false, sure: true };
    if (more && bare[0].n > 0) return { total: bare[0].n, dineIn: bare[0].n, toGo: 0, more, back: false, sure: true };
    return null;
  }
  const toGo = sum(go);
  if (eat.length) {
    const dineIn = sum(eat);
    return { total: dineIn + toGo, dineIn, toGo, more, back: false, sure: bare.every(p => p.n === dineIn + toGo) };
  }
  if (!bare.length) return { total: toGo, dineIn: 0, toGo, more, back: !more && BACK.test(t), sure: true };
  const whole = bare[0];
  if (whole.joined === 'and') return { total: whole.n + toGo, dineIn: whole.n, toGo, more, back: false, sure: true };
  const total = Math.max(whole.n, toGo);
  return { total, dineIn: total - toGo, toGo, more, back: false, sure: false };
}

export function parseHeadcount(raw) {
  const text = clean(raw);
  if (!text) return null;
  if (TAPBACK.test(text)) return null;

  /* Numbers that say what they are for come first, all of them added up. */
  const split = parsePlates(text);
  if (split && split.total > 0) return { count: split.total, basis: 'number', split };

  const digits = digitCount(text);

  // An explicit number wins, including an explicit zero.
  if (digits !== null) {
    return { count: digits, basis: digits === 0 ? 'declined' : 'number' };
  }
  if (DECLINE.test(text)) return { count: 0, basis: 'declined' };

  const words = wordCount(text);
  if (words !== null) return { count: words, basis: 'number-word' };

  const names = nameCount(text);
  if (names !== null) return { count: names, basis: 'names' };

  if (AFFIRM.test(text)) return { count: 1, basis: 'yes' };

  return null;                                          // not an RSVP
}

/*
 * Roll a set of replies into a total. One answer per phone number — the latest
 * reply that is one, so someone correcting themselves ("2" then "3") counts
 * once, as 3, and a 👍 or "thank you" after it changes nothing —
 * except that "add 1 more" adds to what they said before ("2" then "add 1
 * more to go" is 3), and "one of those to go" keeps it ("3" then "one of those
 * to go" is still 3).
 *
 * A person can overrule the reading: `rsvp_count` fixes the number and
 * `rsvp_excluded` drops the reply out of the tally entirely. Their decision
 * always beats the parser, and a corrected reply stops being "unclear".
 */
export function tallyReplies(replies) {
  const all = new Map();                                // every reply from each number, oldest first
  for (const r of replies) {
    const key = String(r.from || r.to_number || '').replace(/\D/g, '').slice(-10);
    if (!key) continue;
    if (!all.has(key)) all.set(key, []);
    all.get(key).push(r);
  }
  /* Their answer is their latest reply that is one. A heart on "Reservation received", a 👍 or a
     "thank you" after "1 dine in" leaves the 1 standing — it used to make them unclear and take
     their plates out of the total (user, 2026-10-28: "So whats the real number for dinner?").
     A number or "leave them out" set in Responses counts as an answer too. */
  const latest = new Map();
  for (const [key, list] of all) {
    list.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
    const set = x => Number.isInteger(x.rsvp_count) || x.rsvp_excluded;
    const last = list[list.length - 1];
    latest.set(key, set(last) ? last : [...list].reverse().find(x => set(x) || parseHeadcount(x.body)) || last);
  }

  let total = 0;
  const counted = [], declined = [], unclear = [], excluded = [];
  for (const [key, r] of latest) {
    let parsed = parseHeadcount(r.body);
    /* "Please add 1 more" adds to what they said before, rather than replacing it; "one of those
       to go" keeps the whole they said before. */
    if (parsed?.split?.more || parsed?.split?.back) {
      const before = all.get(key)
        .filter(x => x !== r && new Date(x.created_at) <= new Date(r.created_at))
        .sort((a, b) => new Date(a.created_at) - new Date(b.created_at))
        .reduce((n, x) => {
          const h = parseHeadcount(x.body);
          return !h ? n : h.split?.more ? n + h.count : h.split?.back && n >= h.count ? n : h.count;
        }, 0);
      if (parsed.split.more) parsed = { ...parsed, count: before + parsed.count };
      else if (before >= parsed.count) parsed = { ...parsed, count: before };
    }
    const row = {
      key, id: r.id, body: r.body, at: r.created_at, name: r.to_name || '',
      guess: parsed ? parsed.count : null,      // what the parser thought, for the UI
    };

    if (r.rsvp_excluded) { excluded.push(row); continue; }

    const manual = Number.isInteger(r.rsvp_count) ? r.rsvp_count : null;
    if (manual !== null) {
      row.count = manual;
      row.basis = 'manual';
      if (manual > 0) { total += manual; counted.push(row); } else declined.push(row);
      continue;
    }

    if (!parsed) { unclear.push(row); continue; }
    row.count = parsed.count;
    row.basis = parsed.basis;
    if (parsed.count > 0) { total += parsed.count; counted.push(row); }
    else declined.push(row);
  }
  return { total, counted, declined, unclear, excluded, replies: latest.size };
}
