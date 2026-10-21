import { useState, useEffect, useRef } from 'react';
import { P, Icon } from '../../lib/icons';
import { supabase } from '../../lib/supabase';
import { CATEGORIES, RECURRENCE, catColor, saveEvent, uploadEventPhoto, iso } from '../../lib/calendar';
import { fetchLocations } from '../../lib/locations';
import LocationPicker from './LocationPicker';
import DateField from '../../components/DateField';
import TimeField, { toMin, hhmm } from '../../components/TimeField';
import { useAuth } from '../../context/AuthContext';
import { useIsMobile } from '../../lib/useIsMobile';
import '../care/Modal.css';
import './Calendar.css';
import './locations.css';
import '../../styles/sheetForm.css';

export default function EventWizard({ calendar, initialDate, event, onClose, onSaved }) {
  const { user } = useAuth();
  const editing = !!event;
  /*
   * On a phone the four steps become one scrolling form. A wizard exists to
   * keep a wide screen from feeling empty; on a narrow one it just adds three
   * Continue taps and a progress bar to an event that is usually a title, a
   * date and a time.
   */
  const isMobile = useIsMobile();

  /*
   * Two questions to a card on a phone.
   *
   * It used to do the opposite: `oneForm = useIsMobile()` put every field of the
   * wizard on one scroll for phones and kept the steps for desktop, which is the
   * wrong way round — a long form is at its worst on the screen where you can
   * see least of it at once.
   *
   * A paired row counts as one question: start and end of the same date, or of
   * the same time, is one decision presented twice.
   */
  const MOBILE_STEPS = [
    ['title', 'dates', 'repeat'],
    ['times', 'location'],
    ['organizer', 'category'],
    ['visibility'],
    ['description', 'request'],
  ];
  /*
   * Desktop keeps four steps. The old "Anything special?" step is gone (user,
   * 2026-10-21: "put these options somewhere else that make more sense"):
   * Repeats sits with the dates, who sees it — and Featured, which only an
   * event everyone sees can be — with the category, and asking for content
   * with the description.
   */
  const DESKTOP_STEP = {
    title: 1, dates: 1, repeat: 1,
    times: 2, location: 2, organizer: 2,
    category: 3, visibility: 3,
    description: 4, request: 4,
  };
  const lastStep = isMobile ? MOBILE_STEPS.length : 4;
  const show = k => (isMobile ? (MOBILE_STEPS[step - 1] || []).includes(k) : DESKTOP_STEP[k] === step);
  const [step, setStep] = useState(1);
  const [f, setF] = useState(() => ({
    title: event?.title || '',
    start_date: event?.start_date || initialDate || iso(new Date()),
    end_date: event?.end_date || '',
    start_time: event?.start_time || '',
    end_time: event?.end_time || '',
    location: event?.location || '',
    organizer: event?.organizer || '',
    category: event?.category || 'Meetings',
    description: event?.description || '',
    is_private: event?.is_private || false,
    featured: event?.featured || false,
    image_url: event?.image_url || '',
    is_recurring: event?.is_recurring || false,
    recurrence: event?.recurrence || 'Weekly',
    recurrence_end: event?.recurrence_end || '',
    request_content: false,
  }));
  const [saving, setSaving] = useState(false);
  const [error, setError]   = useState('');
  const [uploading, setUploading] = useState(false);
  const photoRef = useRef(null);
  /* Locations are a short list, so load once and filter in memory rather than
     querying per keystroke. A failed load leaves the picker as a plain text
     field — the wizard must never block on it. */
  const [locations, setLocations] = useState([]);
  useEffect(() => { fetchLocations().then(r => setLocations(r.rows)); }, []);

  const set = (k, v) => setF(p => ({ ...p, [k]: v }));
  /* Moving the start carries the end with it at the same length; a start with
     no end yet gets an hour. The end can still be changed or cleared after. */
  function setStart(v) {
    setF(p => {
      const next = { ...p, start_time: v };
      if (v) {
        const len = p.start_time && p.end_time ? toMin(p.end_time) - toMin(p.start_time) : 60;
        next.end_time = hhmm(Math.min(toMin(v) + (len > 0 ? len : 60), 23 * 60 + 45));
      }
      return next;
    });
  }
  const multiDay = f.end_date && f.end_date !== f.start_date;

  /* The picture for a featured event's card. Optional — the app falls back to the room's photo. */
  async function pickPhoto(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploading(true); setError('');
    const r = await uploadEventPhoto(file);
    setUploading(false);
    if (r.error) setError(r.error); else set('image_url', r.url);
  }

  async function submit() {
    if (!f.title.trim()) { setStep(1); setError('Title is required.'); return; }
    setSaving(true); setError('');
    const { request_content, ...payload } = f;
    const { error, featuredUnsupported } = await saveEvent({
      ...payload,
      id: event?.id,
      calendar,
      created_by: user?.id || null,
    });
    setSaving(false);
    if (error) { setError(error.message); return; }
    if (featuredUnsupported && f.featured) {
      setError('Saved — but featured events need supabase/calendar-featured.sql run in Supabase first.');
      return;
    }
    onSaved();
  }

  const STEPS = ['Basics', 'Timing', 'Category', 'Details'];   // desktop chips only

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal sheet sf" onClick={e => e.stopPropagation()}>
        <div className="modal-grab" />
        <div className="modal-head">
          <h2>{editing ? 'Edit' : 'New'} <em>Event</em></h2>
          <button className="modal-x" onClick={onClose} aria-label="Close"><Icon d={P.close} size={20} /></button>
        </div>

        <div className="gf-steps">
          {STEPS.map((s, i) => (
            <div key={s} className={`gf-step ${step === i + 1 ? 'active' : ''} ${step > i + 1 ? 'done' : ''}`}
              onClick={() => setStep(i + 1)}>
              <span className="gf-step-num">{step > i + 1 ? <Icon d={P.check} size={13} /> : i + 1}</span>
              <span>{s}</span>
            </div>
          ))}
        </div>

        {/* Keyed by the step, so each step's contents come in fresh. */}
        <div className="modal-body" key={step}>
          {show('title') && (<>
            <p className="gf-q">What is it called?</p>
            <label className="field-group"><span>Title <b>*</b></span>
              <input value={f.title} onChange={e => set('title', e.target.value)} placeholder="Sunday Service" autoFocus />
            </label>
          </>)}

          {show('dates') && (<>
            <p className="gf-q">Which day?</p>
            <div className="field-row">
              <DateField label="Start Date" value={f.start_date} required
                onChange={v => setF(p => ({ ...p, start_date: v || p.start_date, end_date: p.end_date && v && p.end_date < v ? '' : p.end_date }))} />
              <DateField label="End Date (optional)" value={f.end_date} placeholder="Same day"
                openOn={f.start_date} min={f.start_date} onChange={v => set('end_date', v)} />
            </div>
            {multiDay && <div className="cw-multiday"><Icon d={P.calendar} size={14} />Multi-day event</div>}
          </>)}

          {/* Repeating is decided when an event is made; an edit changes one date. */}
          {show('repeat') && !editing && (<>
            <div className="field-group">
              <span>Repeats</span>
              <div className="sf-seg" role="group" aria-label="Repeats">
                {['Never', ...RECURRENCE].map(r => {
                  const on = r === 'Never' ? !f.is_recurring : f.is_recurring && f.recurrence === r;
                  return (
                    <button key={r} type="button" className={on ? 'on' : ''} aria-pressed={on}
                      onClick={() => setF(p => (r === 'Never' ? { ...p, is_recurring: false } : { ...p, is_recurring: true, recurrence: r }))}>
                      {r === 'Every 2 Weeks' ? 'Every 2 weeks' : r}
                    </button>
                  );
                })}
              </div>
            </div>
            {f.is_recurring && (
              <DateField label="Until" value={f.recurrence_end} placeholder="Pick the last day"
                openOn={f.start_date} min={f.start_date} onChange={v => set('recurrence_end', v)} />
            )}
          </>)}

          {show('times') && (<>
            <p className="gf-q">What time?</p>
            <div className="field-row">
              <TimeField label="Start Time" value={(f.start_time || '').slice(0, 5)} onChange={setStart} placeholder="All day" />
              <TimeField label="End Time" value={(f.end_time || '').slice(0, 5)} after={(f.start_time || '').slice(0, 5)}
                onChange={v => set('end_time', v)} placeholder="Add an end" />
            </div>
          </>)}

          {show('location') && (<>
            <p className="gf-q">Where is it?</p>
            <div className="field-group"><span>Room / Location</span>
              <LocationPicker
                value={f.location}
                locations={locations}
                onChange={v => set('location', v)}
                onCreated={loc => setLocations(ls => [...ls, loc].sort((a, b) => a.name.localeCompare(b.name)))}
              />
            </div>
          </>)}

          {show('organizer') && (<>
            <p className="gf-q">Who is running it?</p>
            <label className="field-group"><span>Organizer</span>
              <input value={f.organizer} onChange={e => set('organizer', e.target.value)} placeholder="Pastor Mike" />
            </label>
          </>)}

          {show('category') && (<>
            <p className="gf-q">What kind of event?</p>
            <div className="cw-cats">
              {CATEGORIES.map((c, i) => (
                <button key={c.key} type="button" className={`cw-cat ${f.category === c.key ? 'on' : ''}`}
                  style={{ '--cc': c.color, '--i': i }} onClick={() => set('category', c.key)}>
                  <span className="cw-cat-dot" />{c.key}
                </button>
              ))}
            </div>
          </>)}

          {show('visibility') && (<>
            <p className="gf-q">Who sees it?</p>
            <div className="sf-seg wide" role="group" aria-label="Who sees it">
              <button type="button" className={!f.is_private ? 'on' : ''} aria-pressed={!f.is_private}
                onClick={() => set('is_private', false)}>Everyone</button>
              <button type="button" className={f.is_private ? 'on' : ''} aria-pressed={f.is_private}
                onClick={() => setF(p => ({ ...p, is_private: true, featured: false }))}>
                <Icon d={P.lock} size={14} />Staff only
              </button>
            </div>
            {f.is_private ? (
              <p className="sf-note">Only staff see it in Pillar. It never shows in the app.</p>
            ) : (
              <label className="sf-toggle">
                <span className="sf-toggle-text">
                  <strong>Feature it in the app</strong>
                  First in Announcements on the app’s Home page, and at the top of its Calendar.
                </span>
                <input type="checkbox" checked={f.featured} onChange={e => set('featured', e.target.checked)} />
                <span className="sf-toggle-track" aria-hidden="true"><span /></span>
              </label>
            )}
            {f.featured && !f.is_private && (
              <div className="cw-featured">
                <div className="cw-featured-pic" style={f.image_url ? { backgroundImage: `url("${f.image_url.replace(/["\\\n]/g, encodeURIComponent)}")` } : undefined}>
                  {!f.image_url && <Icon d={P.folder} size={20} />}
                </div>
                <div className="cw-featured-text">
                  <strong>A picture for the card</strong>
                  You can add one later — without it the app uses the room’s photo.
                  <div className="cw-featured-btns">
                    <input ref={photoRef} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={pickPhoto} />
                    <button type="button" className="btn-ghost" onClick={() => photoRef.current?.click()} disabled={uploading}>
                      {uploading ? 'Uploading…' : f.image_url ? 'Replace picture' : 'Add a picture'}
                    </button>
                    {f.image_url && !uploading && (
                      <button type="button" className="btn-ghost" onClick={() => set('image_url', '')}>Remove</button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </>)}

          {show('description') && (<>
            <p className="gf-q">Anything to add?</p>
            <label className="field-group"><span>Description</span>
              <textarea rows={3} value={f.description} onChange={e => set('description', e.target.value)} placeholder="Event details…" />
            </label>
          </>)}

          {show('request') && (
            <label className="sf-toggle">
              <span className="sf-toggle-text">
                <strong>Request content for this event</strong>
                Ask for graphics, video or a write-up to go with it.
              </span>
              <input type="checkbox" checked={f.request_content} onChange={e => set('request_content', e.target.checked)} />
              <span className="sf-toggle-track" aria-hidden="true"><span /></span>
            </label>
          )}

          {error && <p className="modal-error">{error}</p>}
        </div>

        <div className="modal-foot">
          {/* Both layouts are stepped now, so both get the same pair of controls
              — the only difference is how many steps there are. */}
          {step > 1
            ? <button className="btn-ghost" onClick={() => setStep(step - 1)}>Back</button>
            : <button className="btn-ghost" onClick={onClose}>Cancel</button>}
          {step < lastStep
            ? <button className="btn-primary" onClick={() => setStep(step + 1)}>Next</button>
            : <button className="btn-primary" onClick={submit} disabled={saving}>
                {saving ? 'Saving…' : editing ? 'Save Changes' : 'Create Event'}
              </button>}
        </div>
      </div>
    </div>
  );
}
