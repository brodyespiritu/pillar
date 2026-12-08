// The Information Update campaign (user, 2026-12-08: at bethesda.rsvp/update members type their number, answer
// one "Before we begin" question from their record in a dropdown (no texted code, never their deacon), see everything
// Pillar has on them, Edit any line and Submit; staff approve on Pillar's home page).
// The shared rules the page, the function and the home card all use, and how the pieces are wired. The SQL and the
// function run end to end in ../supabase/tests/member-info-update.test.mjs.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PILLAR = path.resolve(import.meta.dirname, '..');
const read = (p) => fs.readFileSync(path.join(PILLAR, p), 'utf8');
const rules = await import(pathToFileURL(path.join(PILLAR, 'supabase/functions/_shared/infoUpdate.ts')).href);
const qz = await import(pathToFileURL(path.join(PILLAR, 'supabase/functions/_shared/infoQuestions.ts')).href);

let ok = 0; const t = async (n, f) => { try { await f(); ok++; console.log('  ✓', n); } catch (e) { console.log('  ✗', n, '\n   ', e.message); process.exitCode = 1; } };

await t('each line is checked and tidied the same way everywhere', () => {
  const { cleanValue } = rules;
  assert.deepStrictEqual(cleanValue('name', '  Ann   Lee '), { value: 'Ann Lee' });
  assert.ok(cleanValue('name', '  ').error, 'a name can’t be blank');
  assert.deepStrictEqual(cleanValue('phone', '706.312.0101'), { value: '(706) 312-0101' });
  assert.deepStrictEqual(cleanValue('phone', '+1 706 312 0101'), { value: '(706) 312-0101' });
  assert.ok(cleanValue('phone', '706-312-0101 ext 4').error);
  assert.ok(cleanValue('phone', '800-312-0101').error, 'toll-free is not a mobile');
  assert.deepStrictEqual(cleanValue('phone', ''), { value: null }, 'a line other than the name may be cleared');
  assert.deepStrictEqual(cleanValue('email', ' Ann@Example.COM '), { value: 'ann@example.com' });
  assert.ok(cleanValue('email', 'ann@').error);
  assert.deepStrictEqual(cleanValue('birthday', '03/15/1958'), { value: '1958-03-15' });
  assert.deepStrictEqual(cleanValue('birthday', '1958-03-15'), { value: '1958-03-15' });
  for (const bad of ['02/30/1990', '13/01/1990', '01/01/1899', '01/01/2999', 'March 3']) assert.ok(cleanValue('birthday', bad).error, bad);
  assert.deepStrictEqual(cleanValue('gender', 'Female'), { value: 'Female' });
  assert.ok(cleanValue('gender', 'female').error, 'choices are the record’s own words');
  assert.deepStrictEqual(cleanValue('marital_status', 'Widowed'), { value: 'Widowed' });
  assert.ok(cleanValue('notes', 'x').error, 'notes are never a line here');
});

await t('a change is a real change, not a reformatting', () => {
  const { diff, sameValue } = rules;
  assert.ok(sameValue('phone', '706-312-0101', '(706) 312-0101'));
  assert.ok(sameValue('email', 'Ann@X.com', 'ann@x.com'));
  assert.ok(sameValue('name', 'Ann  Lee', 'Ann Lee'));
  assert.ok(!sameValue('name', 'ann lee', 'Ann Lee'), 'fixing capitals is a change');
  const current = { name: 'Ann Lee', phone: '706-312-0101', email: null, birthday: '1958-03-15' };
  assert.deepStrictEqual(diff(current, { phone: '(706) 312-0101', email: 'ann@x.com', birthday: '1958-03-16' }), [
    { field: 'email', before: null, after: 'ann@x.com' },
    { field: 'birthday', before: '1958-03-15', after: '1958-03-16' },
  ]);
});

await t('how it reads: dates in words, numbers formatted, a summary in a line', () => {
  const { showValue, summary } = rules;
  assert.strictEqual(showValue('birthday', '1958-03-15'), 'March 15, 1958');
  assert.strictEqual(showValue('phone', '7063120101'), '(706) 312-0101');
  assert.strictEqual(showValue('address', null), '');
  assert.strictEqual(summary([{ field: 'phone' }, { field: 'email' }], true), 'Mobile, Email and a new photo');
  assert.strictEqual(summary([], true), 'A new photo');
  assert.strictEqual(summary([], false, true), 'A note');
});

await t('a missing, undated or old photo is asked about; a recent one is not', () => {
  const { photoWanted } = rules;
  const now = Date.parse('2026-12-08T12:00:00Z');
  assert.strictEqual(photoWanted(null, null, now), 'none');
  assert.strictEqual(photoWanted('data:x', null, now), 'unknown');
  assert.strictEqual(photoWanted('data:x', '2023-01-01T00:00:00Z', now), 'old');
  assert.strictEqual(photoWanted('data:x', '2026-06-01T00:00:00Z', now), null);
  assert.ok(rules.photoOk(`data:image/jpeg;base64,${Buffer.from('x').toString('base64')}`));
  assert.ok(!rules.photoOk('data:image/png;base64,AAAA') && !rules.photoOk('https://example.org/a.jpg'));
});

await t('the SQL checks the same lines and choices as the page', () => {
  const sql = read('supabase/member-info-update.sql');
  for (const f of rules.FIELDS) assert.match(sql, new RegExp(`when '${f.key}'`), f.key);
  assert.match(sql, new RegExp(`not in \\(${rules.MARITAL.map((m) => `'${m}'`).join(', ')}\\)`));
  assert.match(sql, new RegExp(`not in \\(${rules.GENDERS.map((m) => `'${m}'`).join(', ')}\\)`));
  assert.match(sql, /char_length\(photo\) <= 600000/);
  assert.strictEqual(rules.PHOTO_MAX, 600000);
});

await t('Approve is in the Change Log, never as "Updated" (the care summaries read those)', () => {
  const sql = read('supabase/member-info-update.sql');
  assert.match(sql, /'Info update approved'/);
  assert.doesNotMatch(sql, /values \([^)]*'Updated'/);
  assert.match(read('src/lib/admin.js'), /'Info update approved':/);
});

await t('the page is public: on the RSVP host, before any spinner, sign-in or PIN', () => {
  const app = read('src/App.jsx');
  assert.match(app, /<Route path="\/update" element={<InfoUpdatePage \/>} \/>/);
  /* the congregation's pages skip the spinner, sign-in and PIN (onPublic): where App.jsx has that, /update is one */
  if (app.includes('if (onPublic) return signedOut;')) {
    assert.match(app, /const onPublic = [^;]*'\/update'[^;]*\]\.some\(p => matchPath\(p, pathname\)\)/);
    const signedOut = app.slice(app.indexOf('const signedOut = ('), app.indexOf('if (onPublic) return signedOut;'));
    assert.match(signedOut, /<Route path="\/update" element={<InfoUpdatePage \/>} \/>/);
    assert.ok(app.indexOf('if (onPublic) return signedOut;') < app.indexOf('if (loading)'), 'public pages render before the spinner');
  } else {
    const signedOut = app.slice(app.indexOf('if (!user) return ('), app.indexOf('</Routes>', app.indexOf('if (!user) return (')));
    assert.match(signedOut, /<Route path="\/update" element={<InfoUpdatePage \/>} \/>/);
  }
});

await t('the page: their number, "Before we begin" in dropdowns (their name, one question), then every line with Edit beside it, one Submit', () => {
  const page = read('src/pages/rsvp/InfoUpdatePage.jsx');
  assert.match(page, /action: 'start', phone/);
  assert.match(page, /action: 'questions', phone, name: value/);
  assert.match(page, /action: 'answer', phone, name, answers/);
  assert.match(page, /action: 'submit', session, values, photo, note/);
  assert.match(page, /Before we <em>begin<\/em>/);
  assert.match(page, /<FloatingList anchor=\{fieldRef\} open className="iu-list" role="listbox"/, 'the answers are picked from Pillar’s own dropdown, not typed');
  assert.doesNotMatch(page, /<select/, 'not the phone’s own picker');
  assert.match(read('src/pages/rsvp/infoupdate.css'), /\.float-list\.iu-list \{[^}]*animation: none;/, 'the list opens without sliding');
  assert.doesNotMatch(page, /one-time-code|action: 'verify'|action: 'request'/, 'no texted code');
  /* a number the church doesn't have: their name, then two questions, and the number goes in as their mobile */
  assert.match(page, /if \(r\.ask_name\) \{/);
  assert.match(page, /action: 'find', phone, first, last/);
  assert.match(page, /action: 'confirm', phone, first, last, answers/);
  assert.match(page, />My name isn't here</);
  assert.match(page, /Let's find <em>you<\/em>/);
  assert.match(page, /if \(r\.via === 'name' && typed && !sameValue\('phone', p\.phone, typed\)\) fromBefore\.phone = typed;/);
  const check = page.slice(page.indexOf("step === 'check'"), page.indexOf("step === 'done'"));
  assert.ok(check.length > 200 && /<Pick/.test(check), 'the check step is found');
  assert.doesNotMatch(check, /deacon/i, 'never asks about their deacon');
  assert.match(page, /FIELDS\.map\(f => \(\s*<Line/);
  assert.match(page, />Edit<\/button>/);
  assert.match(page, /'Submit'/);
  assert.match(page, /We don't have a picture of you yet\./);
  assert.match(page, /Please add a recent photo/);
  assert.match(page, /accept="image\/\*"/);
  assert.match(page, /Kept by the church office/);
  assert.match(page, /import '\.\/rsvp\.css';/, 'in the RSVP forms’ look');
});

const ALICE = { name: 'Alice Adams', address: '1 Oak St, Augusta, GA', birthday: '1960-03-15', family: ['Al Adams', 'Kit Adams'] };

await t('one question: someone in their family, their street or their birthday month; never their deacon', () => {
  const seen = new Set();
  for (let i = 0; i < 60; i++) {
    const qs = qz.questionsFor(ALICE, `s${i}`);
    assert.strictEqual(qs.length, 1, 'just one');
    const [q] = qs;
    seen.add(q.id);
    assert.ok(q.label === qz.LABELS[q.id] && !/deacon/i.test(q.label));
    assert.ok(q.options.includes(q.answer));
    if (q.id === 'family') {
      assert.ok(['Al', 'Kit'].includes(q.answer) && q.options.length === 8);
      assert.ok(!q.options.includes('Alice'), 'never their own name');
      assert.strictEqual(q.options.filter((o) => ['Al', 'Kit'].includes(o)).length, 1, 'one relative among lookalikes');
    }
    if (q.id === 'street') assert.ok(q.answer === 'Oak St' && q.options.length === 8);
    if (q.id === 'month') assert.ok(q.answer === 'March' && q.options.join() === qz.MONTHS.join());
  }
  assert.deepStrictEqual([...seen].sort(), ['family', 'month', 'street'], 'any of the three, whichever is on file');
  assert.deepStrictEqual(Object.keys(qz.LABELS).sort(), ['family', 'month', 'street', 'year'], 'the year only when found by name');
  const month = qz.questionsFor({ ...ALICE, family: [], address: null }, 'x');
  assert.deepStrictEqual(month.map((q) => q.id), ['month'], 'with only a birthday: the month');
  const familyOnly = qz.questionsFor({ ...ALICE, address: null, birthday: null }, 'x');
  assert.deepStrictEqual(familyOnly.map((q) => q.id), ['family']);
});

await t('the same choices every time, and the answer never goes to the page', () => {
  assert.deepStrictEqual(qz.questionsFor(ALICE, 'seed-1'), qz.questionsFor(ALICE, 'seed-1'));
  assert.deepStrictEqual(qz.fakeQuestions('seed-1'), qz.fakeQuestions('seed-1'));
  for (const q of qz.forPage(qz.questionsFor(ALICE, 'seed-1'))) assert.deepStrictEqual(Object.keys(q), ['id', 'label', 'options']);
  assert.deepStrictEqual(qz.nameChoices('n', ['Alice']), qz.nameChoices('n', ['Alice']));
});

await t('only the right answer opens a record; a made-up name or a thin record never does', () => {
  for (const seed of ['seed-1', 'seed-2', 'seed-3', 'seed-4']) {
    const qs = qz.questionsFor(ALICE, seed);
    const [q] = qs;
    assert.ok(qz.answersMatch(qs, { [q.id]: q.answer }));
    assert.ok(!qz.answersMatch(qs, { [q.id]: q.options.find((o) => o !== q.answer) }));
    assert.ok(!qz.answersMatch(qs, {}), 'it must be answered');
    assert.ok(!qz.answersMatch(qs, null));
  }
  const kinds = new Set();
  for (const seed of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']) {
    const fake = qz.fakeQuestions(seed);
    assert.strictEqual(fake.length, 1);
    kinds.add(fake[0].id);
    assert.ok(fake[0].answer === null && fake[0].options.length >= 8);
    for (const o of fake[0].options) assert.ok(!qz.answersMatch(fake, { [fake[0].id]: o }));
  }
  assert.strictEqual(kinds.size, 3, 'made-up questions come in each kind, like real ones');
  const thin = qz.questionsFor({ name: 'Pat Thin', address: null, birthday: null, family: [] }, 'p');
  assert.ok(thin.length === 1 && thin[0].answer === null, 'nothing on file: a question that looks the same, that nothing passes');
});

await t('found by name: two questions, family first, or their birthday month and year; never their deacon', () => {
  const seen = new Set();
  for (let i = 0; i < 40; i++) {
    const qs = qz.nameQuestionsFor(ALICE, `n${i}`);
    assert.strictEqual(qs.length, 2);
    assert.strictEqual(qs[0].id, 'family', 'their family when they have one');
    assert.ok(['Al', 'Kit'].includes(qs[0].answer) && qs[0].options.length === 8);
    seen.add(qs[1].id);
    for (const q of qs) assert.ok(q.options.includes(q.answer) && !/deacon/i.test(q.label));
  }
  assert.deepStrictEqual([...seen].sort(), ['month', 'street'], 'then their birthday month or street');
  const dob = qz.nameQuestionsFor({ ...ALICE, family: [] }, 'x');
  assert.deepStrictEqual(dob.map((q) => [q.id, q.answer]), [['month', 'March'], ['year', '1960']], 'no family: their date of birth');
  assert.strictEqual(dob[1].options.length, 8);
  const thin = qz.nameQuestionsFor({ ...ALICE, family: [], birthday: null }, 'x');
  assert.ok(thin.length === 2 && thin.every((q) => q.answer === null), 'too little on file: questions nothing passes');
  for (const seed of ['a', 'b', 'c', 'd']) {
    const fake = qz.fakeNameQuestions(seed);
    assert.ok(fake.length === 2 && fake.every((q) => q.answer === null && q.options.length >= 8));
    assert.ok(!qz.answersMatch(fake, Object.fromEntries(fake.map((q) => [q.id, q.options[0]]))));
  }
  assert.deepStrictEqual(qz.nameQuestionsFor(ALICE, 'k'), qz.nameQuestionsFor(ALICE, 'k'), 'the same every time');
});

await t('a typed name finds a record however it is written, and only that record', () => {
  assert.ok(qz.sameName('alice', 'ADAMS', 'Mrs. Alice Adams'));
  assert.ok(qz.sameName(' Mary ', 'Smith-Jones', 'Mary Ann Smith Jones'));
  assert.ok(qz.sameName('Pat', "O'Neal", 'Pat ONeal Jr.'));
  assert.ok(!qz.sameName('Al', 'Adams', 'Alice Adams'), 'a different first name');
  assert.ok(!qz.sameName('Alice', 'Adam', 'Alice Adams'), 'part of a last name is not enough');
  assert.ok(!qz.sameName('Test', 'Member 3', 'Test Member 13'));
  assert.strictEqual(qz.nameKey('Alice', 'Adams Jr.'), qz.nameKey('ALICE', ' adams '));
});

await t('the first dropdown: their name among lookalikes, never from the directory', () => {
  const one = qz.nameChoices('n', ['Alice']);
  assert.ok(one.length === 5 && one.includes('Alice'));
  assert.deepStrictEqual(one, [...one].sort((a, b) => a.localeCompare(b)));
  const two = qz.nameChoices('n', ['Jane', 'John']);
  assert.ok(two.includes('Jane') && two.includes('John') && two.length === 5);
  const none = qz.nameChoices('n', []);
  assert.strictEqual(none.length, 5, 'a number not on file looks the same');
  assert.deepStrictEqual(qz.nameLabels(['Test Member 17', 'Test Member 18']), ['Test Member 17', 'Test Member 18'], 'the same first name: full names');
  const whole = qz.nameChoices('n', ['John Smith', 'John Smith Jr.']);
  assert.strictEqual(whole.length, 5);
  assert.ok(whole.every((x) => / Smith/.test(x)), `the made-up ones are whole names too, so the real ones don't stand out: ${whole}`);
  assert.ok(whole.filter((x) => x.startsWith('John ')).length === 2, 'and none is another John');
  assert.deepStrictEqual(qz.nameLabels(['JOHN SMITH', 'Mrs. Jane Smith']), ['John', 'Jane']);
});

await t('streets are read from an address the way people write them', () => {
  const s = (a) => { const st = qz.streetOf(a); return st && [st.prefix, st.base, st.suffix, st.after].filter(Boolean).join(' '); };
  assert.strictEqual(s('1 Oak St, Augusta, GA'), 'Oak St');
  assert.strictEqual(s('1234 W Wheeler Pkwy Apt 4, Augusta GA 30909'), 'W Wheeler Pkwy');
  assert.strictEqual(s('3920 Bobby Jones Expy, Augusta'), 'Bobby Jones Expy');
  assert.strictEqual(s('PO Box 12, Augusta'), null);
  assert.strictEqual(s(''), null);
});

await t('no emojis, and nothing moves', () => {
  const files = ['src/pages/rsvp/InfoUpdatePage.jsx', 'src/pages/rsvp/infoupdate.css', 'src/pages/home/InfoUpdates.jsx',
    'src/pages/home/InfoUpdates.css', 'supabase/functions/_shared/infoUpdate.ts', 'supabase/functions/_shared/infoQuestions.ts',
    'supabase/functions/member-info-update/index.ts'];
  for (const f of files) {
    const s = read(f);
    assert.doesNotMatch(s, /\p{Extended_Pictographic}/u, `${f} has an emoji`);
    if (f.endsWith('.css')) {
      assert.doesNotMatch(s, /@keyframes|animation\s*:(?!\s*none;)/, `${f} animates`);
      assert.doesNotMatch(s, /(?<!text-)transform\s*:/, `${f} moves things`);
    }
  }
});

await t('Home shows what is waiting on desktop and phone; the card is the Cares card’s size', () => {
  assert.match(read('src/pages/home/HomePage.jsx'), /<InfoUpdates \/>/);
  assert.match(read('src/pages/home/HomeMobile.jsx'), /<InfoUpdates \/>/);
  const css = read('src/pages/home/InfoUpdates.css');
  assert.match(css, /\.iuh \{[^}]*border-radius: var\(--radius-lg\);[^}]*padding: 28px/);
  const card = read('src/pages/home/InfoUpdates.jsx');
  assert.match(card, />Was</);
  assert.match(card, />New</);
  assert.match(card, />Approve</);
  assert.match(card, />Decline</);
  assert.match(read('src/lib/infoUpdate.js'), /\.eq\('status', 'pending'\)/);
  assert.match(card, /Found by name/, 'staff see when someone came in by name');
  assert.match(read('src/lib/infoUpdate.js'), /submitted_at,via,member/);
  assert.match(read('src/lib/infoUpdate.js'), /rpc\('member_update_review'/);
});

await t('the function texts nothing, keeps its choices apart from app sign-in, and never writes the record', () => {
  const fn = read('supabase/functions/member-info-update/index.ts');
  assert.doesNotMatch(fn, /sendSms|telnyx/i, 'no text is sent');
  assert.match(fn, /macHex\(keys\.contact, `info-names:\$\{contact\.key\}`\)/);
  assert.match(fn, /macHex\(keys\.contact, `info-q:\$\{contact\.key\}:/);
  assert.match(fn, /bucket: 'info-wrong-contact-30d', key: contactId, limit: 3,/, 'three wrong answers in a month, fewer than any dropdown’s wrong choices');
  assert.doesNotMatch(fn, /from\('church_members'\)/);
  assert.match(fn, /--no-verify-jwt/);
  /* speed (user: "it takes a long time"): the audit trail is written after the reply, and the browser remembers its
     pre-check instead of asking before every tap */
  assert.doesNotMatch(fn, /await logEvent/);
  assert.match(fn, /const cfgP = loadConfig\(admin\);/, 'the on/off switch is read alongside each step’s first call');
  assert.match(read('supabase/functions/_shared/memberAuthServer.ts'), /preflight = \(\) => new Response\('ok', \{ headers: \{ \.\.\.cors, 'Access-Control-Max-Age': '86400' \} \}\)/);
  const sql = read('supabase/member-info-update.sql');
  assert.match(sql, /function public\.app_info_question_facts/);
  assert.doesNotMatch(sql.slice(sql.indexOf('function public.app_info_question_facts'), sql.indexOf('function public.app_info_rate_check')), /deacon/i);
});

/* The fixtures stand-in, driven the way the page drives it: nothing is texted; the answers come from the sample record. */
await t('fixtures: a sample member can go from number to Submit, and staff can approve it', async () => {
  const { supabase } = await import(pathToFileURL(path.join(PILLAR, 'src/dev/fixtures/supabase.js')).href);
  const fn = (body) => supabase.functions.invoke('member-info-update', { body });
  const phone = '(202) 555-0103';
  let r = await fn({ action: 'start', phone });
  assert.ok(r.data.names.includes('Test') && r.data.names.length === 5, JSON.stringify(r.data));
  r = await fn({ action: 'questions', phone, name: 'Test' });
  const qs = r.data.questions;
  assert.deepStrictEqual(qs.map((q) => q.id), ['month'], JSON.stringify(qs));
  const wrong = await fn({ action: 'answer', phone, name: 'Test', answers: { month: 'May' } });
  assert.strictEqual((await wrong.error.context.json()).error_code, 'wrong_answer');
  r = await fn({ action: 'answer', phone, name: 'Test', answers: { month: 'April' } });
  assert.strictEqual(r.data.status, 'ready');
  assert.strictEqual(r.data.profile.name, 'Test Member 3');
  const session = r.data.session;
  r = await fn({ action: 'submit', session, values: { email: 'test.member3@example.org' }, photo: null, note: '' });
  assert.strictEqual(r.data.status, 'saved');
  const { data: waiting } = await supabase.from('member_update_requests').select('*').eq('status', 'pending');
  const mine = waiting.find((x) => x.member?.name === 'Test Member 3');
  assert.ok(mine && mine.changes[0].after === 'test.member3@example.org');
  r = await supabase.rpc('member_update_review', { p_id: mine.id, p_approve: true });
  assert.strictEqual(r.data.status, 'approved');
  const { data: m } = await supabase.from('church_members').select('*').eq('name', 'Test Member 3').single();
  assert.strictEqual(m.email, 'test.member3@example.org');
  r = await fn({ action: 'start', phone: '(202) 555-0117' });
  assert.ok(r.data.names.includes('Test Member 17') && r.data.names.includes('Test Member 18'), 'Test Members 17 and 18 share a number');
  for (const month of ['May', 'June']) await fn({ action: 'answer', phone: '(202) 555-0105', name: 'Test', answers: { month } });
  r = await fn({ action: 'answer', phone: '(202) 555-0105', name: 'Test', answers: {} });
  assert.strictEqual((await r.error.context.json()).error_code, 'too_many_attempts', 'three misses pause the number');

  /* a number no sample record has: their name instead, two questions, and the visit says it was found by name */
  r = await fn({ action: 'start', phone: '(706) 312-4567' });
  assert.deepStrictEqual(r.data, { ask_name: true });
  r = await fn({ action: 'find', phone: '(706) 312-4567', first: 'Test', last: 'Member 3' });
  assert.deepStrictEqual(r.data.questions.map((q) => q.id), ['month', 'year'], 'no family on file: their birthday month and year');
  const wrongName = await fn({ action: 'confirm', phone: '(706) 312-4567', first: 'Test', last: 'Member 3', answers: { month: 'April', year: '1954' } });
  assert.strictEqual((await wrongName.error.context.json()).error_code, 'wrong_answer');
  r = await fn({ action: 'confirm', phone: '(706) 312-4567', first: 'test', last: 'member 3', answers: { month: 'April', year: '1953' } });
  assert.ok(r.data.status === 'ready' && r.data.via === 'name' && r.data.profile.name === 'Test Member 3');
  r = await fn({ action: 'submit', session: r.data.session, values: { phone: '(706) 312-4567' }, photo: null, note: '' });
  assert.strictEqual(r.data.status, 'saved');
  const { data: byName } = await supabase.from('member_update_requests').select('*').eq('status', 'pending');
  assert.strictEqual(byName.find((x) => x.member?.name === 'Test Member 3').via, 'name', 'Home can say it was found by name');
});

/* A member who opens the page while a set is waiting gets it filled in, and Submit sends it again: the sample sets
   must be ones the form accepts (the sample numbers are 555s, which it never does), or Submit would be refused. */
await t('the waiting sample sets would pass the form’s own checks', async () => {
  const { tableSeed } = await import(pathToFileURL(path.join(PILLAR, 'src/dev/fixtures/data.js')).href);
  const sets = tableSeed().member_update_requests;
  assert.ok(sets.length >= 2);
  for (const s of sets) {
    const { errors } = rules.cleanValues(Object.fromEntries(s.changes.map((c) => [c.field, c.after])));
    assert.deepStrictEqual(errors, {}, s.member.name);
  }
});

await t('a line the server refuses opens again with its error, and the message points to it', () => {
  const page = read('src/pages/rsvp/InfoUpdatePage.jsx');
  assert.match(page, /if \(err\.fields\) \{[\s\S]*?setEditing\([\s\S]*?setLineErrors\(err\.fields\)/);
  for (const f of ['src/pages/rsvp/InfoUpdatePage.jsx', 'src/dev/fixtures/supabase.js', 'supabase/functions/member-info-update/index.ts']) {
    assert.doesNotMatch(read(f), /marked below/, `${f}: the lines are above Submit`);
  }
});

console.log(`\n${ok} checks passed`);
