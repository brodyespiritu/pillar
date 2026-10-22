import { useEffect, useMemo, useRef, useState } from 'react';
import { P, Icon } from '../../../lib/icons';
import { confirmDialog, alertDialog } from '../../../lib/dialog';
import { flashSaved } from '../../../lib/flash';
import { useCountUp } from '../../../lib/useCountUp';
import { fetchChurchMembers } from '../../../lib/members';
import { sendCareUpdates } from '../../../lib/careUpdates';
import { useAuth } from '../../../context/AuthContext';
import DocPreviewModal from '../../../components/DocPreviewModal';
import { docShell, esc, C, FONT } from '../../../lib/docTheme';
import { GIFT_METHODS, cents, money, moneyShort, sum, today, fmtDay, yearRange, fetchGifts } from '../../../lib/financials';
import './StatementsTab.css';

/*
 * Financials: Statements. Year-end giving statements, one per giver, printed
 * or emailed. The year's gifts are grouped by the person in the Directory they
 * were entered for; a gift entered with only a name (no Directory person) is
 * grouped by that name and marked "Not in the Directory".
 *
 * Nothing is ever sent on its own. Every email asks first, saying who and how
 * many, and each giver gets only their own statement, one message each.
 */

const NO_GOODS = 'No goods or services were provided in exchange for these contributions.';
const THANKS = 'Thank you for your faithful giving.';
const SHORT = { month: 'short', day: 'numeric' };
const LONG = { month: 'long', day: 'numeric', year: 'numeric' };
const SEND_GAP_MS = 600;          // the mail service takes about two a second
const TWO_COLUMNS_FROM = 31;      // a weekly giver's year still fits on one page
const MAX_FAILED_LISTED = 15;
const MAX_NAMED = 10;             // names listed in the send question

const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const looksLikeEmail = s => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
const wait = ms => new Promise(r => setTimeout(r, ms));
const slug = s => clean(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'giver';

/* "Check #1043", "Cash", "Online". */
function methodLabel(g) {
  const m = GIFT_METHODS[g.method] || clean(g.method) || 'Other';
  const n = clean(g.check_number).replace(/^#/, '');
  return g.method === 'check' && n ? `${m} #${n}` : m;
}

/* "12 Oak St, Dalton, GA 30720" → ["12 Oak St", "Dalton, GA 30720"]. */
function addressLines(a) {
  const s = clean(a);
  if (!s) return [];
  const i = s.indexOf(', ');
  return i === -1 ? [s] : [s.slice(0, i), s.slice(i + 2)];
}

const byDate = (a, b) => String(a.date).localeCompare(String(b.date))
  || String(a.created_at || '').localeCompare(String(b.created_at || ''));

/* The year's gifts, one entry per giver, A to Z; gifts with no name at all last. */
function groupGivers(gifts, members) {
  const people = new Map(members.map(m => [m.id, m]));
  const groups = new Map();
  for (const g of gifts) {
    const given = clean(g.giver_name);
    const key = g.member_id ? `m:${g.member_id}` : `n:${given.toLowerCase()}`;
    let giver = groups.get(key);
    if (!giver) {
      const person = g.member_id ? people.get(g.member_id) : null;
      const email = clean(person?.email);
      giver = {
        key,
        name: clean(person?.name) || given || 'Anonymous',
        address: clean(person?.address),
        email: looksLikeEmail(email) ? email : '',
        inDirectory: !!g.member_id,
        anonymous: !g.member_id && !given,
        gifts: [],
      };
      groups.set(key, giver);
    }
    giver.gifts.push(g);
  }
  return [...groups.values()]
    .map(v => ({ ...v, gifts: [...v.gifts].sort(byDate), total: sum(v.gifts) }))
    .sort((a, b) => (a.anonymous - b.anonymous) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

/* What they gave to each fund, in the order the funds are kept. */
function byFund(giver, fundName) {
  const totals = new Map();
  for (const g of giver.gifts) {
    const f = fundName(g.fund_id);
    totals.set(f, cents((totals.get(f) || 0) + Number(g.amount || 0)));
  }
  return [...totals.entries()];
}

/* ── The statement: one page per giver where it fits ── */

function statementHtml(giver, { year, fundName, printed }) {
  const label = `font-size:7pt;font-weight:700;text-transform:uppercase;letter-spacing:0.5px;color:${C.mute};`;
  const fig = 'text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums;';
  const th = `padding:4px 6px;border-bottom:1px solid ${C.rule};font-family:${FONT};${label}text-align:left;`;
  const td = `padding:4px 6px;border-bottom:1px solid ${C.line};font-family:${FONT};font-size:8.5pt;color:${C.ink};vertical-align:top;`;
  const table = rows => `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;">
      <tr><th style="${th}">Date</th><th style="${th}">Fund</th><th style="${th}">Method</th><th style="${th}text-align:right;">Amount</th></tr>
      ${rows.map(g => `<tr><td style="${td}white-space:nowrap;">${esc(fmtDay(g.date, SHORT))}</td><td style="${td}">${esc(fundName(g.fund_id))}</td><td style="${td}">${esc(methodLabel(g))}</td><td style="${td}${fig}">${money(g.amount)}</td></tr>`).join('')}
    </table>`;

  const gifts = giver.gifts;
  const half = Math.ceil(gifts.length / 2);
  const list = gifts.length >= TWO_COLUMNS_FROM
    ? `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;"><tr>
        <td width="50%" valign="top" style="padding-right:8px;">${table(gifts.slice(0, half))}</td>
        <td width="50%" valign="top" style="padding-left:8px;">${table(gifts.slice(half))}</td>
      </tr></table>`
    : table(gifts);

  const funds = byFund(giver, fundName);
  const line = (name, amount, strong) => `<tr>
      <td style="padding:${strong ? '8px' : '3px'} 6px;font-family:${FONT};font-size:${strong ? '10pt' : '8.5pt'};${strong ? `font-weight:700;border-top:2px solid #111;color:${C.ink};` : `color:${C.mute};`}">${esc(name)}</td>
      <td style="padding:${strong ? '8px' : '3px'} 6px;font-family:${FONT};font-size:${strong ? '10pt' : '8.5pt'};${fig}${strong ? `font-weight:700;border-top:2px solid #111;color:${C.ink};` : `color:${C.mute};`}">${money(amount)}</td>
    </tr>`;
  const summary = `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;">
      ${funds.length > 1 ? funds.map(([f, n]) => line(f, n)).join('') : ''}
      ${line(`Total given in ${year}`, giver.total, true)}
    </table>`;

  const address = addressLines(giver.address);
  const body = `
    <tr><td style="padding-top:16px;">
      <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;"><tr>
        <td valign="top" style="font-family:${FONT};font-size:10pt;line-height:1.45;color:${C.ink};">
          <div style="${label}margin-bottom:4px;">Prepared for</div>
          <div style="font-size:12pt;font-weight:700;">${esc(giver.name)}</div>
          ${address.map(l => `<div>${esc(l)}</div>`).join('')}
        </td>
        <td valign="top" align="right" style="font-family:${FONT};color:${C.ink};">
          <div style="${label}margin-bottom:4px;">Given in ${year}</div>
          <div style="font-size:20pt;font-weight:700;line-height:1.1;font-variant-numeric:tabular-nums;">${money(giver.total)}</div>
          <div style="font-size:8.5pt;color:${C.mute};margin-top:3px;">${plural(gifts.length, 'gift')}, January 1 to December 31, ${year}</div>
        </td>
      </tr></table>
    </td></tr>
    <tr><td style="padding-top:16px;">${list}</td></tr>
    <tr><td style="padding-top:12px;">
      <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;"><tr>
        <td valign="top" style="padding:8px 24px 0 0;font-family:${FONT};font-size:9pt;line-height:1.5;color:${C.ink};">
          <p style="margin:0 0 6px;">${NO_GOODS}</p>
          <p style="margin:0;font-weight:600;">${THANKS}</p>
        </td>
        <td valign="top" width="44%">${summary}</td>
      </tr></table>
    </td></tr>`;

  return docShell({
    docTitle: esc(`${year} giving statement, ${giver.name}`),
    heading: 'Giving statement',
    subheading: String(year),
    today: printed,
    body,
  });
}

/* The same statement in plain text, for mail apps that do not show the page. */
function statementText(giver, { year, fundName }) {
  const funds = byFund(giver, fundName);
  return [
    'Bethesda Baptist Church',
    `Giving statement, ${year}`,
    '',
    giver.name,
    ...addressLines(giver.address),
    '',
    ...giver.gifts.map(g => `${fmtDay(g.date, SHORT)}   ${fundName(g.fund_id)}   ${methodLabel(g)}   ${money(g.amount)}`),
    '',
    ...(funds.length > 1 ? [...funds.map(([f, n]) => `${f}: ${money(n)}`), ''] : []),
    `Total given in ${year}: ${money(giver.total)} (${plural(giver.gifts.length, 'gift')})`,
    '',
    NO_GOODS,
    THANKS,
  ].join('\n');
}

/* ── The tab ── */

export default function StatementsTab({ year, funds = [], fundsLoaded }) {
  const { user, profile } = useAuth() || {};
  const [data, setData] = useState({ loading: true, gifts: [], members: [], error: '', missing: false, dirError: false });
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(() => new Set());
  const [preview, setPreview] = useState(null);
  const [sending, setSending] = useState(null);   // { done, total } while emails go
  const busy = useRef(false);                     // a second click lands before React re-renders

  useEffect(() => {
    let live = true;
    setData(d => ({ ...d, loading: true, error: '' }));
    setSelected(new Set());
    Promise.all([fetchGifts(yearRange(year)), fetchChurchMembers('id, name, email, address, family_name')])
      .then(([g, m]) => {
        if (!live) return;
        setData({
          loading: false,
          gifts: g.error ? [] : g.rows,        // never a statement from half a year
          members: m?.rows || [],
          error: g.error && !g.missing ? (g.error.message || 'Something went wrong.') : '',
          missing: !!g.missing,
          dirError: !!(m?.missing || m?.partial),
        });
      })
      .catch(e => { if (live) setData(d => ({ ...d, loading: false, gifts: [], error: String(e?.message || e) })); });
    return () => { live = false; };
  }, [year, attempt]);

  const fundNames = useMemo(() => new Map((funds || []).map(f => [f.id, f.name])), [funds]);
  const fundName = id => fundNames.get(id) || 'Fund';

  const givers = useMemo(() => groupGivers(data.gifts, data.members), [data.gifts, data.members]);
  const total = sum(data.gifts);
  const withEmail = givers.filter(g => g.email).length;
  const outside = givers.filter(g => !g.inDirectory).length;

  const giversShown = useCountUp(givers.length);
  const totalShown = useCountUp(total);
  const emailShown = useCountUp(withEmail);

  const q = clean(query).toLowerCase();
  const shown = q
    ? givers.filter(g => [g.name, g.email, g.address].some(s => s.toLowerCase().includes(q)))
    : givers;
  const chosen = givers.filter(g => selected.has(g.key));

  const toggle = key => setSelected(prev => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  const selectAll = () => setSelected(prev => new Set([...prev, ...shown.map(g => g.key)]));
  const selectNone = () => setSelected(new Set());

  const docOptions = () => ({ year, fundName, printed: fmtDay(today(), LONG) });

  /* One giver opens as one document (it can be printed straight away); several
     open as one preview with a section each, saved together as one PDF. */
  function printGivers(list) {
    if (!list.length) return;
    const opts = docOptions();
    if (list.length === 1) {
      const g = list[0];
      setPreview({ html: statementHtml(g, opts), filename: `giving-statement-${year}-${slug(g.name)}`, title: g.name });
      return;
    }
    const seen = new Map();
    const docs = list.map(g => {
      const n = (seen.get(g.name) || 0) + 1;
      seen.set(g.name, n);
      return { title: n > 1 ? `${g.name} (${n})` : g.name, html: statementHtml(g, opts) };
    });
    setPreview({ docs, filename: `giving-statements-${year}`, title: `${list.length} giving statements` });
  }

  async function emailGivers(list) {
    if (busy.current || !list.length) return;
    const reach = list.filter(g => g.email);
    const skipped = list.length - reach.length;
    busy.current = true;
    try {
      if (!reach.length) {
        await alertDialog({
          title: 'No email to send to',
          message: list.length === 1
            ? `${list[0].name} has no email in the Directory. Print their statement instead.`
            : `None of the ${list.length} selected has an email in the Directory. Print their statements instead.`,
        });
        return;
      }
      const one = reach.length === 1;
      /* Who gets it, by name and address, so nobody is emailed by surprise. */
      const who = reach.slice(0, MAX_NAMED).map(g => `${g.name}, ${g.email}`);
      if (reach.length > MAX_NAMED) who.push(`And ${reach.length - MAX_NAMED} more.`);
      const ok = await confirmDialog({
        title: one ? 'Email this statement?' : `Email ${reach.length} statements?`,
        message: (one
          ? `${reach[0].name}’s ${year} giving statement will be sent to ${reach[0].email}.`
          : `${reach.length} people will each get their own ${year} giving statement, sent to the email in the Directory:\n\n${who.join('\n')}`)
          + (skipped ? `\n\n${plural(skipped, 'giver')} without an email will be skipped.` : ''),
        confirmLabel: one ? 'Send' : `Send ${reach.length}`,
      });
      if (!ok) return;

      const opts = docOptions();
      const sender = { replyTo: profile?.email || user?.email || undefined, senderName: profile?.name || undefined, createdBy: user?.id || undefined };
      const failed = [];
      let sent = 0;
      setSending({ done: 0, total: reach.length });
      for (let i = 0; i < reach.length; i++) {
        const g = reach[i];
        if (i) await wait(SEND_GAP_MS);
        try {
          const res = await sendCareUpdates({
            account: null,
            recipients: [g.email],
            subject: `Your ${year} giving statement`,
            text: statementText(g, opts),
            html: statementHtml(g, opts),
            ...sender,
          });
          if (res?.sent) sent += 1;
          else failed.push({ g, error: res?.failed?.[0]?.error || 'It was not sent.' });
        } catch (e) {
          failed.push({ g, error: String(e?.message || e) });
        }
        setSending({ done: i + 1, total: reach.length });
      }
      setSending(null);

      if (sent) flashSaved(`${plural(sent, 'statement')} sent`);
      if (failed.length) {
        const listed = failed.slice(0, MAX_FAILED_LISTED).map(f => `${f.g.name}, ${f.g.email}: ${f.error}`);
        if (failed.length > MAX_FAILED_LISTED) listed.push(`And ${failed.length - MAX_FAILED_LISTED} more.`);
        await alertDialog({
          title: `${plural(failed.length, 'statement')} did not go`,
          message: `${sent ? `${plural(sent, 'statement')} went out. ` : ''}These did not:\n\n${listed.join('\n')}`,
        });
      }
    } finally {
      setSending(null);
      busy.current = false;
    }
  }

  if (!fundsLoaded || data.loading) {
    return <div className="fn-card fn-loading"><span className="fn-spin" />Loading statements…</div>;
  }

  if (data.missing) {
    return (
      <div className="fn-card">
        <h2 className="fn-card-title">Year-end <em>statements</em></h2>
        <p className="fn-empty">Statements are made from the gifts entered under Giving, once an admin has run supabase/financials.sql.</p>
      </div>
    );
  }

  if (data.error) {
    return (
      <div className="fn-card">
        <h2 className="fn-card-title">Year-end <em>statements</em></h2>
        <p className="fs-error" role="alert">The {year} gifts could not be loaded: {data.error}</p>
        <div className="fn-tools">
          <button type="button" className="fn-btn ghost" onClick={() => setAttempt(n => n + 1)}>Try again</button>
        </div>
      </div>
    );
  }

  const off = !!sending;
  const shownGifts = shown.reduce((n, g) => n + g.gifts.length, 0);

  return (
    <>
      <div className="fn-tiles">
        <div className="fn-tile navy" style={{ '--i': 0 }}>
          <span className="fn-tile-label">Givers</span>
          <span className="fn-tile-value">{giversShown}</span>
          <span className="fn-tile-sub">{outside ? `${outside} not in the Directory` : `Everyone who gave in ${year}`}</span>
        </div>
        <div className="fn-tile green" style={{ '--i': 1 }}>
          <span className="fn-tile-label">Given in {year}</span>
          <span className="fn-tile-value">{moneyShort(totalShown)}</span>
          <span className="fn-tile-sub">{plural(data.gifts.length, 'gift')}</span>
        </div>
        <div className="fn-tile soft" style={{ '--i': 2 }}>
          <span className="fn-tile-label">With an email</span>
          <span className="fn-tile-value">{emailShown}</span>
          <span className="fn-tile-sub">
            {givers.length - withEmail ? `${givers.length - withEmail} to print and mail` : 'Every giver can be emailed'}
          </span>
        </div>
      </div>

      <div className="fn-card">
        <div className="fn-card-head">
          <h2 className="fn-card-title">Year-end <em>statements</em></h2>
          <div className="fn-tools">
            <button type="button" className="fn-btn ghost" onClick={() => emailGivers(chosen)} disabled={!chosen.length || off}>
              <Icon d={P.mail} size={16} />Email selected
            </button>
            <button type="button" className="fn-btn" onClick={() => printGivers(chosen)} disabled={!chosen.length || off}>
              <Icon d={P.print} size={16} />Print selected
            </button>
          </div>
        </div>
        <p className="fn-card-sub">One for each person who gave in {year}: every gift, the fund it went to, and how it was given.</p>

        {data.dirError && (
          <p className="fs-note">The Directory could not be read, so some addresses and emails may be missing. Reload the page to try again.</p>
        )}

        {sending && (
          <div className="fs-progress" role="status" aria-live="polite">
            <b>Sending {Math.min(sending.done + 1, sending.total)} of {sending.total}…</b>
            <div className="fn-bar"><span style={{ width: `${sending.total ? (sending.done / sending.total) * 100 : 0}%` }} /></div>
            <span>Keep this page open until it finishes.</span>
          </div>
        )}

        {givers.length === 0 ? (
          <p className="fn-empty">No gifts have been entered for {year}. Once gifts are entered under Giving, each giver’s statement is here to print or email.</p>
        ) : (<>
          <div className="fs-bar">
            <label className="fs-search">
              <Icon d={P.search} size={17} />
              <span className="fs-sr">Search givers</span>
              <input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search by name, email or address" />
            </label>
            <button type="button" className="fn-btn ghost" onClick={selectAll} disabled={!shown.length || off}>Select all</button>
            <button type="button" className="fn-btn ghost" onClick={selectNone} disabled={!selected.size || off}>Select none</button>
            <span className="fs-count">{chosen.length} of {givers.length} selected</span>
          </div>

          {shown.length === 0 ? (
            <p className="fn-empty">Nobody matches “{clean(query)}”.</p>
          ) : (
            <div className="fn-table-wrap">
              <table className="fn-table">
                <thead>
                  <tr>
                    <th className="fs-check"><span className="fs-sr">Selected</span></th>
                    <th>Giver</th>
                    <th className="num">Gifts</th>
                    <th className="num">Total</th>
                    <th>Email</th>
                    <th><span className="fs-sr">Print or email</span></th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map(g => {
                    const on = selected.has(g.key);
                    return (
                      <tr key={g.key} className={on ? 'fs-on' : undefined}>
                        <td className="fs-check">
                          <input type="checkbox" checked={on} onChange={() => toggle(g.key)} disabled={off} aria-label={`Select ${g.name}`} />
                        </td>
                        <td>
                          <div className="fs-name">
                            {g.name}
                            {!g.inDirectory && <span className="fn-chip">Not in the Directory</span>}
                          </div>
                          {g.address && <div className="muted fs-addr">{g.address}</div>}
                        </td>
                        <td className="num">{g.gifts.length}</td>
                        <td className="num">{money(g.total)}</td>
                        <td className={g.email ? 'fs-email' : 'muted'}>{g.email || 'No email'}</td>
                        <td className="fs-actions">
                          <button type="button" className="fn-btn ghost fs-sm" onClick={() => printGivers([g])} disabled={off}
                            aria-label={`Print ${g.name}’s statement`}>
                            <Icon d={P.print} size={14} />Print
                          </button>
                          <button type="button" className="fn-btn ghost fs-sm" onClick={() => emailGivers([g])} disabled={off || !g.email}
                            aria-label={g.email ? `Email ${g.name}’s statement` : `${g.name} has no email`}>
                            <Icon d={P.mail} size={14} />Email
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr>
                    <td />
                    <td>{q ? `${plural(shown.length, 'giver')} shown` : plural(givers.length, 'giver')}</td>
                    <td className="num">{shownGifts}</td>
                    <td className="num">{money(sum(shown, g => g.total))}</td>
                    <td colSpan={2} />
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </>)}
      </div>

      {preview && (
        <DocPreviewModal
          html={preview.html}
          docs={preview.docs}
          filename={preview.filename}
          title={preview.title}
          onClose={() => setPreview(null)}
        />
      )}
    </>
  );
}
