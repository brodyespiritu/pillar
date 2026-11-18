import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import TopNav from '../../components/TopNav';
import { P, Icon } from '../../lib/icons';
import { useAuth } from '../../context/AuthContext';
import { confirmDialog } from '../../lib/dialog';
import { flashSaved } from '../../lib/flash';
import { useCountUp } from '../../lib/useCountUp';
import {
  fetchForms, createForm, updateForm, deleteForm, fetchResponseCounts, fetchResponses,
  fetchNotifyPeople, fetchPublicListing, responsesCsv, formLink, RSVP_SITE,
  PRESETS, FIELD_TYPES, cleanFields, randomToken, showAnswer,
} from '../../lib/rsvpForms';
import '../care/Modal.css';
import '../guests/Guests.css';
import '../../styles/sheetForm.css';
import './RsvpFormsPage.css';

/*
 * RSVP — sign-up forms for bethesda.rsvp, in the new look (user, 2026-10-22:
 * "redesign RSVP forms to match our new design. Also, make sure created forms
 * have a link that people can use on their browser to go to").
 *
 * The Care List's large title with Create a form beside it, then a white card
 * a form: its name, whether it is live, and its link up front — the address
 * anyone can open in a browser, no app and no sign-in — with Copy and Open;
 * then its questions, who is texted each response, and how many have signed
 * up. Creating a form is two short steps, and ends on its link.
 */

const SITE = RSVP_SITE.replace(/^https?:\/\//, '');

/* A new form starts with the two questions nearly every sign-up asks. */
const newDraft = () => ({ title: '', description: '', look: 'plain', fields: PRESETS.slice(0, 2).map(p => ({ ...p, id: randomToken(8) })) });

/* The public page's two looks: the white card, or the red Christmas envelope. */
const LOOK_CHOICES = [['plain', 'Plain'], ['christmas', 'Christmas']];

const when = iso => {
  if (!iso) return '';
  const d = new Date(iso);
  const days = Math.floor((Date.now() - d) / 864e5);
  if (days < 1) return `today ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
  if (days < 7) return d.toLocaleDateString('en-US', { weekday: 'long' });
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};

async function copyLink(f) {
  try { await navigator.clipboard.writeText(formLink(f.slug)); flashSaved('Link copied'); }
  catch { window.prompt('Copy this link', formLink(f.slug)); }
}

export default function RsvpFormsPage() {
  const { user } = useAuth();
  const location = useLocation();
  const [forms, setForms] = useState({ rows: [], missing: false, loaded: false });
  const [counts, setCounts] = useState({ counts: {}, latest: {} });
  const [people, setPeople] = useState([]);
  const [listing, setListing] = useState(null);
  const [editing, setEditing] = useState(null);   // a draft: { id?, title, description, fields, look }
  const [linking, setLinking] = useState(null);   // the form choosing who is texted
  const [viewing, setViewing] = useState(null);   // the form whose responses are open
  const [made, setMade] = useState(null);         // a form just created: its link, front and centre

  async function load() {
    const [f, c, p, l] = await Promise.all([fetchForms(), fetchResponseCounts(), fetchNotifyPeople(), fetchPublicListing()]);
    setForms({ ...f, loaded: true });
    setCounts(c);
    setPeople(p);
    setListing(l);
  }
  useEffect(() => { load(); }, []);
  /* "Create form" from the top menu arrives with { add: true }. */
  useEffect(() => { if (location.state?.add) setEditing(newDraft()); }, [location.state]);

  const personFor = useMemo(() => {
    const m = new Map(people.map(p => [`${p.type}:${p.id}`, p]));
    return n => m.get(`${n.type}:${n.id}`) || null;
  }, [people]);

  /* What bethesda.rsvp is showing right now, in words. */
  const siteSays = useMemo(() => {
    if (!listing) return null;
    const names = [...(listing.dinner?.open ? ['Wednesday night dinner'] : []), ...(listing.forms || []).map(f => f.title)];
    if (!names.length) return 'Nothing open right now';
    if (names.length === 1) return `Opens straight onto ${names[0]}`;
    return `${names.length} sign-ups to choose from`;
  }, [listing]);

  async function save(draft) {
    const payload = { title: draft.title, description: draft.description, fields: draft.fields,
      /* Sent once the form has a look column to keep it in (supabase/rsvp-forms-look.sql). */
      ...(draft.look !== 'plain' || draft.hadLook ? { look: draft.look } : {}) };
    const { data, error } = draft.id ? await updateForm(draft.id, payload) : await createForm(user?.id, payload);
    if (error) return error.message;
    setEditing(null);
    flashSaved(draft.id ? 'Form saved' : 'Form created');
    await load();
    /* A new form ends on its link. */
    if (!draft.id && data) setMade(data);
    return null;
  }

  async function setStatus(f, status) {
    if (status === 'closed' && !(await confirmDialog({
      title: `Close ${f.title}?`,
      message: `Its link stops taking sign-ups and it comes off ${SITE}. Responses so far are kept, and you can reopen it.`,
      confirmLabel: 'Close form',
    }))) return;
    await updateForm(f.id, { status });
    flashSaved(status === 'open' ? 'Form reopened' : 'Form closed');
    load();
  }

  async function remove(f) {
    const n = counts.counts[f.id] || 0;
    if (!(await confirmDialog({
      title: `Delete ${f.title}?`,
      message: n ? `This also deletes its ${n} ${n === 1 ? 'response' : 'responses'}, and its link stops working. It can't be undone.` : "Its link stops working. This can't be undone.",
      confirmLabel: 'Delete form',
      danger: true,
    }))) return;
    await deleteForm(f.id);
    load();
  }

  async function saveLinks(f, notify) {
    const { error } = await updateForm(f.id, { notify });
    if (error) return error.message;
    setLinking(null);
    flashSaved(notify.length ? 'Texts linked' : 'Texts turned off');
    load();
    return null;
  }

  const rows = forms.rows;
  const live = rows.filter(f => f.status === 'open').length;

  return (
    <div className="rf-wrap">
      <TopNav />
      <main className="rf-scroll">
        <div className="rf-container">
          <header className="rf-hero">
            <div className="rf-hero-l">
              <span className="rf-pill">Sign-up forms</span>
              <h1 className="rf-title">RSVP <em>forms</em></h1>
            </div>
            <div className="rf-hero-r">
              <button type="button" className="rf-create" onClick={() => setEditing(newDraft())} disabled={forms.missing}>
                <Icon d={P.plus} size={18} />Create a form
              </button>
              <a className="rf-site" href={RSVP_SITE} target="_blank" rel="noreferrer">
                <span className="rf-site-ic"><Icon d={P.link} size={16} /></span>
                <span className="rf-site-text">
                  <b>{SITE}</b>
                  <span>{siteSays || 'Every live form, in one place'}</span>
                </span>
                <Icon d={P.arrowRight} size={16} />
              </a>
            </div>
          </header>

          {forms.missing ? (
            <div className="rf-empty">
              <h2>Set up RSVP forms</h2>
              <p>Run supabase/rsvp-forms-schema.sql to start building sign-up forms.</p>
            </div>
          ) : forms.loaded && rows.length === 0 ? (
            <div className="rf-empty">
              <h2>No forms <em>yet</em></h2>
              <p>Build one for an event, a class or a meal. Each gets its own link to share.</p>
              <button type="button" className="rf-create" onClick={() => setEditing(newDraft())}><Icon d={P.plus} size={18} />Create a form</button>
            </div>
          ) : (<>
            {rows.length > 0 && <p className="rf-count-line">{live} live · {rows.length - live} closed</p>}
            <div className="rf-grid">
              {rows.map((f, i) => (
                <FormCard key={f.id} f={f} i={i} n={counts.counts[f.id] || 0} latest={counts.latest[f.id]} personFor={personFor}
                  onEdit={() => setEditing({ id: f.id, title: f.title, description: f.description || '', fields: cleanFields(f.fields), look: f.look || 'plain', hadLook: 'look' in f })}
                  onStatus={status => setStatus(f, status)} onRemove={() => remove(f)}
                  onLink={() => setLinking(f)} onView={() => setViewing(f)} />
              ))}
            </div>
          </>)}
        </div>
      </main>

      {editing && <FormBuilder draft={editing} onClose={() => setEditing(null)} onSave={save} />}
      {made && <LiveSheet form={made} onClose={() => setMade(null)} onLink={() => { setLinking(made); setMade(null); }} />}
      {linking && (
        <LinkPeople form={linking} people={people} onClose={() => setLinking(null)} onSave={notify => saveLinks(linking, notify)} />
      )}
      {viewing && <ResponsesSheet form={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
}

/* ── One form ── */

function FormCard({ f, i, n, latest, personFor, onEdit, onStatus, onRemove, onLink, onView }) {
  const open = f.status === 'open';
  const fields = cleanFields(f.fields);
  const linked = (Array.isArray(f.notify) ? f.notify : []).map(personFor);
  const names = linked.filter(Boolean).map(p => p.name);
  const lost = linked.filter(p => !p).length;
  const shown = useCountUp(n);
  return (
    <article className={`rf-card${open ? '' : ' closed'}`} style={{ '--d': `${Math.min(i, 8) * 50}ms` }}>
      <div className="rf-card-head">
        <h2>{f.title}</h2>
        <span className={`rf-chip${open ? ' live' : ''}`}>{open ? 'Live' : 'Closed'}</span>
      </div>
      {f.description && <p className="rf-desc">{f.description}</p>}

      {/* The link: what anyone opens in a browser to sign up. */}
      <div className={`rf-link${open ? '' : ' off'}`}>
        <span className="rf-link-ic"><Icon d={P.link} size={16} /></span>
        <span className="rf-link-url"><span>{SITE}/form/</span><b>{f.slug}</b></span>
        <span className="rf-link-acts">
          <button type="button" className="rf-link-btn" onClick={() => copyLink(f)} disabled={!open}
            title={open ? 'Copy the link' : 'Reopen the form to share it'}>
            <Icon d={P.copy} size={15} />Copy
          </button>
          <a className="rf-link-btn" href={formLink(f.slug)} target="_blank" rel="noreferrer"
            aria-disabled={!open} tabIndex={open ? undefined : -1} onClick={e => { if (!open) e.preventDefault(); }}>
            Open<Icon d={P.arrowRight} size={15} />
          </a>
        </span>
      </div>

      <ul className="rf-qs" aria-label="Questions">
        {fields.map(x => <li key={x.id}>{x.label}{x.required && <span className="rf-req" title="Required">*</span>}</li>)}
      </ul>

      <button type="button" className={`rf-texts${names.length ? ' set' : ''}`} onClick={onLink}>
        <span className="rf-texts-ic"><Icon d={P.sms} size={16} /></span>
        <span className="rf-texts-text">
          {names.length ? <>Each response is texted to <b>{names.join(', ')}</b></> : 'Text each response to someone'}
          {lost > 0 && <span className="rf-texts-warn"> · {lost} can no longer be texted</span>}
        </span>
        <Icon d={P.chevR} size={16} />
      </button>

      <footer className="rf-card-foot">
        <button type="button" className="rf-responses" onClick={onView} disabled={!n}>
          <span className="rf-responses-n">{shown}</span>
          <span className="rf-responses-word">
            {n === 1 ? 'response' : 'responses'}
            {latest && <em>last {when(latest)}</em>}
          </span>
        </button>
        <span className="rf-gap" />
        <button type="button" className="rf-act" onClick={onEdit}>Edit</button>
        <button type="button" className="rf-act" onClick={() => onStatus(open ? 'closed' : 'open')}>{open ? 'Close' : 'Reopen'}</button>
        <button type="button" className="rf-act danger" onClick={onRemove} aria-label={`Delete ${f.title}`}><Icon d={P.trash} size={16} /></button>
      </footer>
    </article>
  );
}

/* ── Building a form: what it is, then what it asks ── */

const STEPS = ['About it', 'Questions'];

function FormBuilder({ draft, onClose, onSave }) {
  const [step, setStep] = useState(0);
  const [title, setTitle] = useState(draft.title || '');
  const [description, setDescription] = useState(draft.description || '');
  const [fields, setFields] = useState(draft.fields || []);
  const [look, setLook] = useState(draft.look || 'plain');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const has = key => fields.some(f => f.key === key);
  const add = preset => setFields(fs => [...fs, { ...preset, id: randomToken(8) }]);
  const addCustom = () => setFields(fs => [...fs, { id: randomToken(8), type: 'text', label: '', required: false }]);
  const patch = (id, p) => setFields(fs => fs.map(f => (f.id === id ? { ...f, ...p } : f)));
  const remove = id => setFields(fs => fs.filter(f => f.id !== id));
  const move = (i, d) => setFields(fs => {
    const j = i + d;
    if (j < 0 || j >= fs.length) return fs;
    const n = [...fs];
    [n[i], n[j]] = [n[j], n[i]];
    return n;
  });

  function next() {
    if (!title.trim()) return setError('Give the form a name.');
    setError('');
    setStep(1);
  }

  async function submit() {
    if (!title.trim()) { setStep(0); return setError('Give the form a name.'); }
    if (!fields.length) return setError('Add at least one question.');
    if (fields.some(f => !f.label.trim())) return setError('Every question needs wording.');
    if (fields.some(f => f.type === 'choice' && !(f.options || []).length)) return setError('Every choice needs something to choose.');
    setSaving(true);
    setError('');
    const problem = await onSave({ id: draft.id, title, description, fields, look, hadLook: draft.hadLook });
    setSaving(false);
    if (problem) setError(problem);
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal sheet sf rf-builder" onClick={e => e.stopPropagation()} role="dialog" aria-label={draft.id ? 'Edit form' : 'Create a form'}>
        <div className="modal-grab" />
        <div className="modal-head">
          <h2>{draft.id ? <>Edit <em>form</em></> : <>Create a <em>form</em></>}</h2>
          <button className="modal-x" onClick={onClose} aria-label="Close"><Icon d={P.close} size={20} /></button>
        </div>

        <div className="gf-steps">
          {STEPS.map((label, i) => (
            <button key={label} type="button" className={`gf-step ${step === i ? 'active' : ''} ${step > i ? 'done' : ''}`}
              onClick={() => (i === 1 ? next() : setStep(0))} aria-current={step === i ? 'step' : undefined}>
              <span className="gf-step-num">{step > i ? <Icon d={P.check} size={13} /> : i + 1}</span>
              <span>{label}</span>
            </button>
          ))}
        </div>

        <div className="modal-body" key={step}>
          {step === 0 ? (<>
            <p className="gf-q">What’s it called?</p>
            <label className="field-group">
              <span>Form name</span>
              <input value={title} maxLength={120} autoFocus placeholder="Men's Breakfast, October 3"
                onChange={e => { setTitle(e.target.value); setError(''); }} />
            </label>
            {!draft.id && title.trim() && (
              <p className="sf-note">Its link: <b>{SITE}/form/{previewSlug(title)}</b></p>
            )}
            <p className="gf-q">Anything people should know?</p>
            <label className="field-group">
              <span>Details <em>(optional)</em></span>
              <textarea rows={3} value={description} maxLength={600}
                placeholder="Saturday at 8:00 AM in the fellowship hall. Breakfast is provided."
                onChange={e => setDescription(e.target.value)} />
            </label>
            <p className="gf-q">How should it look?</p>
            <div className="rf-looks" role="group" aria-label="Look">
              {LOOK_CHOICES.map(([id, label]) => (
                <button key={id} type="button" className={`rf-look rf-look-${id}${look === id ? ' on' : ''}`} aria-pressed={look === id}
                  onClick={() => setLook(id)}>
                  <span className="rf-look-swatch" aria-hidden="true" />{label}
                </button>
              ))}
            </div>
          </>) : (<>
            <p className="gf-q">What should we ask?</p>
            <div className="rf-presets" role="group" aria-label="Add a question">
              {PRESETS.map(p => (
                <button key={p.key} type="button" className="rf-preset" disabled={has(p.key)} onClick={() => add(p)}>
                  <Icon d={has(p.key) ? P.check : P.plus} size={14} />{p.label}
                </button>
              ))}
              <button type="button" className="rf-preset" onClick={addCustom}><Icon d={P.plus} size={14} />Your own question</button>
            </div>
            {fields.length === 0 && <p className="sf-note">Tap a question above to add it.</p>}
            <ol className="rf-rows">
              {fields.map((f, i) => (
                <li key={f.id} className="rf-row">
                  <div className="rf-move">
                    <button type="button" onClick={() => move(i, -1)} disabled={i === 0} aria-label="Move up"><Icon d={P.arrowUp} size={14} /></button>
                    <button type="button" onClick={() => move(i, 1)} disabled={i === fields.length - 1} aria-label="Move down"><Icon d={P.arrowDown} size={14} /></button>
                  </div>
                  <input className="rf-row-input" value={f.label} maxLength={80} placeholder="What should we ask?"
                    aria-label="Question" onChange={e => { patch(f.id, { label: e.target.value }); setError(''); }} />
                  {f.key ? (
                    <span className="rf-type">{FIELD_TYPES[f.type].name}</span>
                  ) : (
                    <select className="rf-select" value={f.type} aria-label="Kind of answer" onChange={e => patch(f.id, { type: e.target.value })}>
                      {Object.entries(FIELD_TYPES).map(([k, t]) => <option key={k} value={k}>{t.name}</option>)}
                    </select>
                  )}
                  <button type="button" className={`rf-required${f.required ? ' on' : ''}`} aria-pressed={f.required}
                    onClick={() => patch(f.id, { required: !f.required })}>
                    {f.required ? 'Required' : 'Optional'}
                  </button>
                  <button type="button" className="rf-remove" onClick={() => remove(f.id)} aria-label={`Remove ${f.label || 'question'}`}>
                    <Icon d={P.close} size={16} />
                  </button>
                  {f.type === 'choice' && !f.key && (
                    <input className="rf-row-input rf-options" value={f.optionsText ?? (f.options || []).join(', ')} maxLength={400}
                      placeholder="Yes, No" aria-label="Choices, separated by commas"
                      onChange={e => { patch(f.id, { optionsText: e.target.value, options: e.target.value.split(',').map(o => o.trim()).filter(Boolean) }); setError(''); }} />
                  )}
                </li>
              ))}
            </ol>
          </>)}
          {error && <p className="modal-error" role="alert">{error}</p>}
        </div>

        <div className="modal-foot">
          {step === 0 ? (<>
            <button className="btn-ghost" onClick={onClose}>Cancel</button>
            <button className="btn-primary" onClick={next}>Next</button>
          </>) : (<>
            <button className="btn-ghost" onClick={() => setStep(0)}>Back</button>
            <button className="btn-primary" onClick={submit} disabled={saving}>
              {saving ? 'Saving…' : draft.id ? 'Save form' : 'Create form'}
            </button>
          </>)}
        </div>
      </div>
    </div>
  );
}

/* What the new form's link will read, as it is typed (lib/rsvpForms slugFrom, short of the taken-name code). */
function previewSlug(title) {
  return String(title || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'form';
}

/* ── Just created: its link, to share straight away ── */

function LiveSheet({ form, onClose, onLink }) {
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal sheet sf rf-live" onClick={e => e.stopPropagation()} role="dialog" aria-label="Your form is live">
        <div className="modal-grab" />
        <div className="modal-head">
          <h2>It’s <em>live</em></h2>
          <button className="modal-x" onClick={onClose} aria-label="Close"><Icon d={P.close} size={20} /></button>
        </div>
        <div className="modal-body">
          <p className="gf-q">{form.title}</p>
          <div className="rf-live-link">
            <span className="rf-live-url"><span>{SITE}/form/</span><b>{form.slug}</b></span>
            <div className="rf-live-acts">
              <button type="button" className="rf-live-btn" onClick={() => copyLink(form)}><Icon d={P.copy} size={16} />Copy link</button>
              <a className="rf-live-btn" href={formLink(form.slug)} target="_blank" rel="noreferrer">Open it<Icon d={P.arrowRight} size={16} /></a>
            </div>
          </div>
          <p className="sf-note">Anyone can open it in a browser — no app, no sign-in. Post it, text it, or print it.</p>
        </div>
        <div className="modal-foot">
          <button className="btn-ghost" onClick={onLink}>Text each response to someone</button>
          <button className="btn-primary" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}

/* ── Who gets a text for each response ── */

function LinkPeople({ form, people, onClose, onSave }) {
  const had = (Array.isArray(form.notify) ? form.notify : []).length > 0;
  const [picked, setPicked] = useState(() => new Set((Array.isArray(form.notify) ? form.notify : []).map(n => `${n.type}:${n.id}`)));
  const [q, setQ] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const needle = q.trim().toLowerCase();
  const match = p => !needle || `${p.name} ${p.phone}`.toLowerCase().includes(needle);
  const staff = people.filter(p => p.type === 'staff' && match(p));
  const contacts = people.filter(p => p.type === 'contact' && match(p));
  const shownContacts = contacts.slice(0, needle ? 60 : 12);
  const chosen = people.filter(p => picked.has(`${p.type}:${p.id}`));

  const toggle = p => setPicked(s => {
    const n = new Set(s);
    const k = `${p.type}:${p.id}`;
    n.has(k) ? n.delete(k) : n.add(k);
    return n;
  });

  async function submit() {
    setSaving(true);
    const problem = await onSave([...picked].map(k => { const [type, id] = k.split(':'); return { type, id }; }));
    setSaving(false);
    if (problem) setError(problem);
  }

  const row = p => {
    const on = picked.has(`${p.type}:${p.id}`);
    return (
      <li key={`${p.type}:${p.id}`}>
        <button type="button" className={`rf-person${on ? ' on' : ''}`} onClick={() => toggle(p)} aria-pressed={on}>
          <span className="rf-check">{on && <Icon d={P.check} size={14} />}</span>
          <span className="rf-person-name">{p.name}</span>
          <span className="rf-person-phone">{p.phone}</span>
        </button>
      </li>
    );
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal sheet sf rf-linker" onClick={e => e.stopPropagation()} role="dialog" aria-label="Text each response">
        <div className="modal-grab" />
        <div className="modal-head">
          <h2>Text each <em>response</em></h2>
          <button className="modal-x" onClick={onClose} aria-label="Close"><Icon d={P.close} size={20} /></button>
        </div>

        <div className="modal-body">
          <p className="gf-q">Who should hear about {form.title}?</p>
          <p className="sf-note">They get a text from the church number with every answer, the moment someone signs up.</p>
          {chosen.length > 0 && (
            <div className="rf-chosen">
              {chosen.map(p => (
                <button key={`${p.type}:${p.id}`} type="button" className="rf-chosen-chip" onClick={() => toggle(p)} aria-label={`Remove ${p.name}`}>
                  {p.name}<Icon d={P.close} size={12} />
                </button>
              ))}
            </div>
          )}
          <label className="rf-search">
            <Icon d={P.search} size={16} />
            <input placeholder="Search staff and contacts" value={q} onChange={e => setQ(e.target.value)} aria-label="Search staff and contacts" />
          </label>

          {staff.length > 0 && (<>
            <p className="rf-group">Staff</p>
            <ul className="rf-people">{staff.map(row)}</ul>
          </>)}
          {shownContacts.length > 0 && (<>
            <p className="rf-group">Texting list{!needle && contacts.length > shownContacts.length ? ` · search to find all ${contacts.length}` : ''}</p>
            <ul className="rf-people">{shownContacts.map(row)}</ul>
          </>)}
          {!staff.length && !shownContacts.length && (
            <p className="sf-note">{needle ? <>Nobody with a mobile number matches “{q.trim()}”.</> : 'No staff or contacts have a mobile number yet.'}</p>
          )}
          {error && <p className="modal-error" role="alert">{error}</p>}
        </div>

        <div className="modal-foot">
          <button className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" onClick={submit} disabled={saving || (!picked.size && !had)}>
            {saving ? 'Saving…' : picked.size ? `Text ${picked.size} ${picked.size === 1 ? 'person' : 'people'}` : had ? 'Turn off texts' : 'Choose someone'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ── Responses ── */

function ResponsesSheet({ form, onClose }) {
  const [rows, setRows] = useState(null);
  const fields = useMemo(() => cleanFields(form.fields), [form]);

  useEffect(() => {
    let live = true;
    fetchResponses(form.id).then(r => { if (live) setRows(r.rows || []); });
    return () => { live = false; };
  }, [form.id]);

  function download() {
    const blob = new Blob([responsesCsv(form, rows || [])], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${form.title.replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'rsvp'}-responses.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal sheet sf rf-responses-sheet" onClick={e => e.stopPropagation()} role="dialog" aria-label="Responses">
        <div className="modal-grab" />
        <div className="modal-head">
          <h2>{form.title} <em>responses</em></h2>
          <button className="modal-x" onClick={onClose} aria-label="Close"><Icon d={P.close} size={20} /></button>
        </div>
        <div className="modal-body">
          <p className="sf-note">{rows ? `${rows.length} ${rows.length === 1 ? 'response' : 'responses'}` : 'Loading…'}</p>
          {rows && rows.length === 0 && <p className="sf-note">Nobody has signed up yet.</p>}
          {rows && rows.length > 0 && (
            <div className="rf-table-wrap">
              <table className="rf-table">
                <thead>
                  <tr>
                    <th scope="col">Signed up</th>
                    {fields.map(f => <th scope="col" key={f.id}>{f.label}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {rows.map(r => (
                    <tr key={r.id}>
                      <td className="rf-when">{new Date(r.created_at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</td>
                      {fields.map(f => <td key={f.id}>{r.answers?.[f.id] ? showAnswer(f, r.answers[f.id]) : <span className="rf-blank">—</span>}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <div className="modal-foot">
          <button className="btn-ghost" onClick={onClose}>Close</button>
          <button className="btn-primary" onClick={download} disabled={!rows?.length}>Download spreadsheet</button>
        </div>
      </div>
    </div>
  );
}
