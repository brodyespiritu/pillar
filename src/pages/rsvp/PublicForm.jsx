import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { P, Icon } from '../../lib/icons';
import { cleanFields, validateAnswers, summarize, visibleFields, showAnswer, optionsFor } from '../../../supabase/functions/_shared/rsvpForms.ts';
import './rsvp.css';
import './christmas.css';

/*
 * One sign-up form on bethesda.rsvp — built on the RSVP page in Pillar.
 *
 * Public, no sign-in, and shaped like the dinner form beside it: large type, one
 * column, the right keyboard for each field. Answers are checked here as they
 * will be checked again by the rsvp-forms function, which alone saves them.
 */

const ENDPOINT = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/rsvp-forms`;

/* The form's name with its last word in italic, like every title in the new look — when that word is a word, not a date's number. */
const titled = t => {
  const m = /^(.*\s)([A-Za-z][A-Za-z'’-]*)$/.exec(String(t || '').trim());
  return m ? <>{m[1]}<em>{m[2]}</em></> : t;
};

/* The keyboard and autofill each kind of field should get on a phone. */
function inputProps(f) {
  if (f.key === 'first_name') return { autoComplete: 'given-name', autoCapitalize: 'words' };
  if (f.key === 'last_name') return { autoComplete: 'family-name', autoCapitalize: 'words' };
  if (f.key === 'address') return { autoComplete: 'street-address', autoCapitalize: 'words' };
  if (f.type === 'email') return { type: 'email', inputMode: 'email', autoComplete: 'email', autoCapitalize: 'off' };
  if (f.type === 'phone') return { type: 'tel', inputMode: 'tel', autoComplete: 'tel' };
  /* type=tel with a numeric inputMode opens the number pad on iPhone and Android
     without the spinners type=number adds. */
  if (f.type === 'number') return { type: 'tel', inputMode: 'numeric', pattern: '[0-9]*' };
  return {};
}

/* What a question's box shows before anything is typed, where a hint helps. */
const HINTS = { email: 'you@email.com', phone: '(000) 000-0000', address: 'Street, city, state, ZIP' };

/* A date question limited to a few weekdays or days is picked from, not typed. */
const pickedDay = f => f.type === 'date' && !!(f.days?.length || f.dates?.length);

/* The next few days a date question allows (its Sundays, say), and any days it adds that are still to come (Christmas Eve). */
function upcoming(f, n = 8) {
  const out = [], now = new Date();
  const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  for (let i = 0; f.days?.length && out.length < n && i < 70; i++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
    if (f.days.includes(d.getDay())) out.push(ymd(d));
  }
  return [...new Set([...out, ...(f.dates || []).filter(d => d >= ymd(now))])].sort();
}

/* A typed date kept as MM/DD/YYYY: the slashes go in by themselves. */
const typedDate = s => {
  const d = String(s).replace(/\D/g, '').slice(0, 8);
  return [d.slice(0, 2), d.slice(2, 4), d.slice(4)].filter(Boolean).join('/');
};

/*
 * One question's answer, in either look (`ns` is the look's class prefix): buttons for a
 * choice, and for a date limited to a few weekdays; a box for anything typed.
 */
function Answer({ f, ns, value, options, err, last, onChange, onPick, ariaLabel, placeholder }) {
  const id = `rf-${f.id}`;
  const described = err ? `${id}-err` : undefined;
  const picks = f.type === 'choice' ? (options || f.options || []).map(o => [o, o])
    : pickedDay(f) ? upcoming(f).map(d => [d, showAnswer(f, d).replace(/, \d{4}$/, '')])
    : null;
  if (picks) {
    return (
      <div className={`${ns}-picks`} id={id} role="radiogroup" aria-label={f.label} aria-describedby={described}>
        {picks.map(([v, text]) => (
          <button type="button" role="radio" key={v} name={f.id} aria-checked={value === v}
            className={`${ns}-pick${value === v ? ' on' : ''}`} onClick={() => onPick(v)}>{text}</button>
        ))}
      </div>
    );
  }
  const common = { id, name: f.id, value: value || '', 'aria-invalid': !!err, 'aria-describedby': described, 'aria-label': ariaLabel };
  if (f.type === 'textarea') {
    return <textarea {...common} className={`${ns}-input ${ns}-textarea${err ? ' bad' : ''}`} rows={4} onChange={e => onChange(e.target.value)} />;
  }
  const date = f.type === 'date';
  return (
    <input {...common} className={`${ns}-input${err ? ' bad' : ''}`} placeholder={date ? 'MM/DD/YYYY' : placeholder}
      onChange={e => onChange(f.type === 'number' ? e.target.value.replace(/\D/g, '').slice(0, 3) : date ? typedDate(e.target.value) : e.target.value)}
      enterKeyHint={last ? 'send' : 'next'}
      {...(date ? { type: 'tel', inputMode: 'numeric', autoComplete: f.key === 'birthday' ? 'bday' : 'off' } : inputProps(f))} />
  );
}

export default function PublicForm({ form: given = null, onBack }) {
  const { slug } = useParams();
  const [form, setForm] = useState(given);
  const [loadError, setLoadError] = useState('');
  const [values, setValues] = useState({});
  const [errors, setErrors] = useState({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);
  /* A field people never see, and when the form was opened: both catch scripts. */
  const [website, setWebsite] = useState('');
  const opened = useRef(Date.now());
  const formRef = useRef(null);
  /* The Christmas look asks one thing a page (user, 2026-11-18). */
  const [step, setStep] = useState(0);
  const moved = useRef(false);   // focus follows the question once they move, not on first load

  /* Opened by its own link: fetch the one form. */
  useEffect(() => {
    if (given || !slug) return;
    let live = true;
    fetch(`${ENDPOINT}?slug=${encodeURIComponent(slug)}`)
      .then(async r => {
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d?.error || 'This sign-up is not available.');
        if (live) setForm(d.form);
      })
      /* A TypeError is the request never arriving (no signal), not the form being gone. */
      .catch(e => {
        if (live) setLoadError(e instanceof TypeError ? "This page couldn't load. Check your connection and try again." : e.message || 'This sign-up is not available.');
      });
    return () => { live = false; };
  }, [slug, given]);

  const fields = useMemo(() => cleanFields(form?.fields), [form]);

  /*
   * The Christmas look's pages, after First Baptist New Orleans' "Plan Your Visit" (user,
   * 2026-11-18): the details first when there are any, then one question a page. First and
   * last name share one, as do questions given the same group, and a follow-up question only
   * comes after the answer that asks for it.
   */
  const buildPages = vals => {
    if (form?.look !== 'christmas') return [];
    const shown = visibleFields(fields, vals);
    const out = form.description ? [{ intro: true, fields: [] }] : [];
    for (let i = 0; i < shown.length; i++) {
      const f = shown[i];
      if (f.key === 'first_name' && shown[i + 1]?.key === 'last_name') { out.push({ name: true, fields: [f, shown[++i]] }); continue; }
      const page = { group: f.group, fields: [f] };
      while (f.group && shown[i + 1]?.group === f.group) page.fields.push(shown[++i]);
      out.push(page);
    }
    return out;
  };
  const pages = buildPages(values);
  const oneAtATime = pages.length > 0;
  const at = Math.max(0, Math.min(step, pages.length - 1));

  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    formRef.current?.querySelector('.xm-input, .xm-pick, .xm-go')?.focus();
  }, [step]);

  const goTo = i => { moved.current = true; setStep(i); };

  /*
   * A choice whose options change with the day picked (Christmas Eve's one service) keeps up
   * with it: an answer the new day doesn't offer goes, and a day with one option has it picked.
   */
  const settle = vs => {
    for (const f of fields) {
      if (!f.onDays) continue;
      const opts = optionsFor(f, vs);
      if (!opts.includes(vs[f.id])) vs[f.id] = opts.length === 1 ? opts[0] : '';
    }
    return vs;
  };

  const set = (id, v) => {
    setValues(vs => settle({ ...vs, [id]: v }));
    const cleared = [id, ...fields.filter(f => f.onDays?.field === id).map(f => f.id)];
    if (cleared.some(k => errors[k])) setErrors(es => { const n = { ...es }; cleared.forEach(k => delete n[k]); return n; });
  };

  /* A page that is a single choice moves on as soon as it is made, as the visit form does. */
  const pick = (page, f, v) => {
    set(f.id, v);
    if (page.fields.length === 1 && at < buildPages({ ...values, [f.id]: v }).length - 1) goTo(at + 1);
  };

  function focusFirstError(errs) {
    const first = fields.find(f => errs[f.id]);
    if (!first) return;
    const page = pages.findIndex(p => p.fields.includes(first));
    if (oneAtATime && page !== at) return goTo(page);
    formRef.current?.querySelector(`[name="${first.id}"]`)?.focus();
  }

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    /* One page at a time: its answers are checked before the next page shows. */
    if (oneAtATime && at < pages.length - 1) {
      const all = validateAnswers(fields, values).errors;
      const errs = Object.fromEntries(pages[at].fields.filter(f => all[f.id]).map(f => [f.id, all[f.id]]));
      setErrors(errs);
      if (Object.keys(errs).length) return focusFirstError(errs);
      return goTo(at + 1);
    }
    const { values: clean, errors: errs } = validateAnswers(fields, values);
    setErrors(errs);
    if (Object.keys(errs).length) { setError(''); focusFirstError(errs); return; }

    setBusy(true);
    setError('');
    try {
      const res = await fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug: form.slug, answers: values, startedAt: opened.current, website }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (d?.fields) { setErrors(d.fields); focusFirstError(d.fields); }
        throw new Error(d?.error || 'Something went wrong. Please try again.');
      }
      setDone({ name: summarize(fields, clean).name });
    } catch (err) {
      setError(err.message || 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  const back = onBack && (
    <button type="button" className="rsvp-back" onClick={onBack}>
      <Icon d={P.chevL} size={18} />All sign-ups
    </button>
  );

  if (loadError) {
    return (
      <div className="rsvp-wrap">
        <main className="rsvp-card">
          <h1 className="rsvp-title">Sign-up not <em>available</em></h1>
          <p className="rsvp-sub">{loadError}</p>
          <a className="rsvp-again rsvp-link-btn" href="/">See what's open</a>
        </main>
      </div>
    );
  }

  if (!form) {
    return <div className="rsvp-wrap"><div className="rsvp-card rsvp-loading" aria-busy="true" aria-label="Loading" /></div>;
  }

  /* The Christmas look: Bethesda's logo and the form's name, then one card a page on Christmas red. */
  if (oneAtATime) {
    const first = (done?.name || '').split(' ')[0];
    const page = pages[at], prev = at > 0 ? pages[at - 1] : null;
    const last = at >= pages.length - 1;
    /* The last page's answers, as they read: "Ann Bell", "Sun, Nov 22, 2026, 10:30 AM", "Grades 1-6: 2". */
    const said = p => p.fields.filter(f => values[f.id])
      .map(f => (p.group && (f.type === 'number' || f.type === 'text') ? `${f.label}: ` : '') + showAnswer(f, values[f.id]))
      .join(p.name ? ' ' : ', ') || 'Skipped';
    const Q = page.group ? 'p' : 'label';
    const qid = page.fields[0] ? `rf-${page.fields[0].id}` : '';
    const stepBack = !done && at > 0 ? () => goTo(at - 1) : onBack;
    const xmas = <img className="xm-xmas" src="/christmas/christmas-logo.svg" alt="Christmas at Bethesda" />;
    return (
      <div className="xm-wrap">
        <header className="xm-head">
          {stepBack && (
            <button type="button" className="xm-back" onClick={stepBack} aria-label="Back">
              <Icon d={P.chevL} size={20} />
            </button>
          )}
          <img className="xm-logo" src="/christmas/bethesda-logo.svg" alt="Bethesda Baptist Church" />
          <h1 className="xm-title">{form.title}</h1>
        </header>

        <main className="xm-main">
          {done ? (
            <div className="xm-card xm-done">
              {xmas}
              <p className="xm-thanks">Thank you{first ? `, ${first}` : ''}.</p>
              <p className="xm-intro">We can't wait to see you.</p>
              <button className="xm-again" onClick={() => { setDone(null); setValues({}); setStep(0); opened.current = Date.now(); }}>
                Sign up someone else
              </button>
            </div>
          ) : (
            <form className="xm-stack" onSubmit={submit} ref={formRef} noValidate aria-label={form.title}>
              {prev && !prev.intro && (
                <div className="xm-said">
                  <span className="xm-said-text">{said(prev)}</span>
                  <button type="button" className="xm-change" onClick={() => goTo(at - 1)}>Change</button>
                </div>
              )}

              <div className="xm-card" key={at}>
                {xmas}
                {page.intro ? (
                  <p className="xm-intro">{form.description}</p>
                ) : (<>
                  <Q className="xm-q" htmlFor={page.group ? undefined : qid}>
                    {page.name ? "What's your name?" : page.group || page.fields[0].label}
                    {page.fields.every(f => !f.required) && <span className="xm-optional"> (optional)</span>}
                  </Q>
                  <div className={`xm-inputs${page.name ? ' two' : ''}`}>
                    {page.fields.map(f => (
                      <div className="xm-sub" key={f.id}>
                        {page.group && f.type !== 'choice' && !pickedDay(f)
                          && <label className="xm-sub-label" htmlFor={`rf-${f.id}`}>{f.label}</label>}
                        {page.group && (f.type === 'choice' || pickedDay(f))
                          && <p className="xm-sub-label">{f.label}</p>}
                        <Answer f={f} ns="xm" value={values[f.id]} options={optionsFor(f, values)} err={errors[f.id]} last={last}
                          onChange={v => set(f.id, v)} onPick={v => pick(page, f, v)}
                          ariaLabel={page.name ? f.label : undefined}
                          placeholder={page.name ? f.label : HINTS[f.key] || HINTS[f.type]} />
                      </div>
                    ))}
                  </div>
                  {page.fields.map(f => errors[f.id] && <p className="xm-err" id={`rf-${f.id}-err`} key={f.id}>{errors[f.id]}</p>)}
                </>)}

                <div className="rsvp-hp" aria-hidden="true">
                  <label>Website<input tabIndex={-1} autoComplete="off" value={website} onChange={e => setWebsite(e.target.value)} /></label>
                </div>

                {error && <p className="xm-err">{error}</p>}

                <button className="xm-go" type="submit" disabled={busy}>{busy ? 'Sending…' : last ? 'Send' : 'Continue'}</button>
              </div>
            </form>
          )}
        </main>

        {!done && pages.length > 1 && (
          <footer className="xm-foot">
            <div className="xm-progress" role="progressbar" aria-label="Progress" aria-valuemin={1} aria-valuemax={pages.length} aria-valuenow={at + 1}>
              <span style={{ width: `${((at + 1) / pages.length) * 100}%` }} />
            </div>
          </footer>
        )}
      </div>
    );
  }

  if (done) {
    const first = (done.name || '').split(' ')[0];
    return (
      <div className="rsvp-wrap">
        <main className="rsvp-card rsvp-done">
          {back}
          <div className="rsvp-tick"><Icon d={P.check} size={34} /></div>
          <h1 className="rsvp-title">You're <em>registered</em></h1>
          <p className="rsvp-sub">
            Thank you{first ? `, ${first}` : ''}. We have your sign-up for <strong>{form.title}</strong>.
          </p>
          <button className="rsvp-again" onClick={() => { setDone(null); setValues({}); opened.current = Date.now(); }}>
            Register someone else
          </button>
        </main>
      </div>
    );
  }

  return (
    <div className="rsvp-wrap">
      <form className="rsvp-card" onSubmit={submit} ref={formRef} noValidate>
        {back}
        <h1 className="rsvp-title">{titled(form.title)}</h1>
        {form.description
          ? <p className="rsvp-sub rsvp-desc">{form.description}</p>
          : <p className="rsvp-sub">Bethesda Baptist Church</p>}

        {visibleFields(fields, values).map((f, i, shown) => {
          const id = `rf-${f.id}`;
          const err = errors[f.id];
          return (
            <Fragment key={f.id}>
              {f.group && shown[i - 1]?.group !== f.group && <p className="rsvp-group">{f.group}</p>}
              <div className="rsvp-field">
                <label className="rsvp-label" htmlFor={id}>
                  {f.label}{!f.required && <span className="rsvp-optional"> (optional)</span>}
                </label>
                <Answer f={f} ns="rsvp" value={values[f.id]} options={optionsFor(f, values)} err={err} onChange={v => set(f.id, v)} onPick={v => set(f.id, v)}
                  placeholder={HINTS[f.key]} />
                {err && <p className="rsvp-field-error" id={`${id}-err`}>{err}</p>}
              </div>
            </Fragment>
          );
        })}

        {/* Invisible to people; a script that fills every box fills this one. */}
        <div className="rsvp-hp" aria-hidden="true">
          <label>Website<input tabIndex={-1} autoComplete="off" value={website} onChange={e => setWebsite(e.target.value)} /></label>
        </div>

        {error && <p className="rsvp-error">{error}</p>}

        <button className="rsvp-go" type="submit" disabled={busy}>
          {busy ? 'Sending…' : 'Register'}
        </button>
      </form>
    </div>
  );
}
