// The Information Update campaign (user, 2026-12-08: members confirm their number by text at bethesda.rsvp/update,
// see everything Pillar has on them, Edit any line and Submit; staff approve on Pillar's home page).
// The shared rules the page, the function and the home card all use, and how the pieces are wired. The SQL and the
// function run end to end in ../supabase/tests/member-info-update.test.mjs.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PILLAR = path.resolve(import.meta.dirname, '..');
const read = (p) => fs.readFileSync(path.join(PILLAR, p), 'utf8');
const rules = await import(pathToFileURL(path.join(PILLAR, 'supabase/functions/_shared/infoUpdate.ts')).href);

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

await t('the page: a text code, then every line with Edit beside it, the photo first, one Submit', () => {
  const page = read('src/pages/rsvp/InfoUpdatePage.jsx');
  assert.match(page, /action: 'request', phone/);
  assert.match(page, /action: 'verify', phone, code/);
  assert.match(page, /action: 'choose', phone, ticket, choice/);
  assert.match(page, /action: 'submit', session, values, photo, note/);
  assert.match(page, /autoComplete="one-time-code"/);
  assert.match(page, /FIELDS\.map\(f => \(\s*<Line/);
  assert.match(page, />Edit<\/button>/);
  assert.match(page, /'Submit'/);
  assert.match(page, /We don't have a picture of you yet\./);
  assert.match(page, /Please add a recent photo/);
  assert.match(page, /accept="image\/\*"/);
  assert.match(page, /Kept by the church office/);
  assert.match(page, /import '\.\/rsvp\.css';/, 'in the RSVP forms’ look');
});

await t('no emojis, and nothing moves', () => {
  const files = ['src/pages/rsvp/InfoUpdatePage.jsx', 'src/pages/rsvp/infoupdate.css', 'src/pages/home/InfoUpdates.jsx',
    'src/pages/home/InfoUpdates.css', 'supabase/functions/_shared/infoUpdate.ts', 'supabase/functions/member-info-update/index.ts'];
  for (const f of files) {
    const s = read(f);
    assert.doesNotMatch(s, /\p{Extended_Pictographic}/u, `${f} has an emoji`);
    if (f.endsWith('.css')) {
      assert.doesNotMatch(s, /@keyframes|animation\s*:/, `${f} animates`);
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
  assert.match(read('src/lib/infoUpdate.js'), /rpc\('member_update_review'/);
});

await t('the function keeps its codes apart from app sign-in, and never writes the record', () => {
  const fn = read('supabase/functions/member-info-update/index.ts');
  assert.match(fn, /macHex\(keys\.contact, `info-update:\$\{contact\.key\}`\)/);
  assert.doesNotMatch(fn, /from\('church_members'\)/);
  assert.match(fn, /--no-verify-jwt/);
});

/* The fixtures stand-in, driven the way the page drives it: no text is sent, the code is 123456. */
await t('fixtures: a sample member can go from number to Submit, and staff can approve it', async () => {
  const { supabase } = await import(pathToFileURL(path.join(PILLAR, 'src/dev/fixtures/supabase.js')).href);
  const fn = (body) => supabase.functions.invoke('member-info-update', { body });
  let r = await fn({ action: 'request', phone: '(202) 555-0101' });
  assert.strictEqual(r.data.ok, true);
  r = await fn({ action: 'verify', phone: '(202) 555-0101', code: '000000' });
  assert.strictEqual((await r.error.context.json()).error_code, 'invalid_code');
  r = await fn({ action: 'verify', phone: '(202) 555-0101', code: '123456' });
  assert.strictEqual(r.data.status, 'ready');
  assert.strictEqual(r.data.profile.name, 'Test Member 1');
  const session = r.data.session;
  r = await fn({ action: 'submit', session, values: { email: 'test.member1@example.org' }, photo: null, note: '' });
  assert.strictEqual(r.data.status, 'saved');
  const { data: waiting } = await supabase.from('member_update_requests').select('*').eq('status', 'pending');
  const mine = waiting.find((x) => x.member?.name === 'Test Member 1');
  assert.ok(mine && mine.changes[0].after === 'test.member1@example.org');
  r = await supabase.rpc('member_update_review', { p_id: mine.id, p_approve: true });
  assert.strictEqual(r.data.status, 'approved');
  const { data: m } = await supabase.from('church_members').select('*').eq('name', 'Test Member 1').single();
  assert.strictEqual(m.email, 'test.member1@example.org');
  r = await fn({ action: 'verify', phone: '(202) 555-0117', code: '123456' });
  assert.strictEqual(r.data.status, 'choose', 'Test Members 17 and 18 share a number');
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
