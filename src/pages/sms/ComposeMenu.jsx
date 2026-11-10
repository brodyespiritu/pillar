import { useState, useRef, useEffect, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { P, Icon } from '../../lib/icons';
import { money } from '../../lib/smsMeter';
import { budgetLabel } from '../../lib/smsBudget';

/*
 * The box's + menu: everything that shapes a send but who it goes to, in one
 * place (user, 2026-11-10: "we want the export and check in buttons somewhere
 * else where we can access everything"). A saved message, the kind of message,
 * scheduling; then "Dinner", whose own menu opens beside it on hover (user:
 * "On hover, more options appear for dinner such as 'Remind', 'Export',
 * 'Check-In List'"); and the week's spend at the foot.
 *
 * Portalled to <body> for the reason PillMenu is: the dock under the
 * conversation scrolls, and a scrolling box clips what overflows it.
 */

const EDGE = 12;

function Item({ icon, children, badge = null, on = null, ...rest }) {
  return (
    <button type="button" role={on === null ? 'menuitem' : 'menuitemradio'} aria-checked={on === null ? undefined : on}
      className="sms-plus-item" {...rest}>
      <Icon d={icon} size={20} />
      <span>{children}</span>
      {badge !== null && <em>{badge}</em>}
      {on && <Icon d={P.check} size={20} className="sms-plus-on" />}
    </button>
  );
}

/* Up and down move through the items of whichever menu has focus. */
function moveFocus(e) {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const list = e.target.closest('[role="menu"]');
  if (!list) return;
  const items = [...list.querySelectorAll('[role^="menuitem"]:not(:disabled)')]
    .filter(el => el.closest('[role="menu"]') === list);
  const at = items.indexOf(document.activeElement);
  const next = items[(at + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length];
  if (next) { e.preventDefault(); next.focus(); }
}

export default function ComposeMenu({ disabled, onLibrary, types, type, onType, schedule, dinner, week }) {
  const [open, setOpen] = useState(false);
  const [sub, setSub] = useState(false);
  const [pos, setPos] = useState(null);
  const button = useRef(null);
  const menu = useRef(null);
  const subRef = useRef(null);

  const close = (refocus = false) => {
    setOpen(false); setSub(false);
    if (refocus) button.current?.focus();
  };
  const pick = fn => () => { close(); fn?.(); };

  /* Opens upward from the box, its left edge on the box's. */
  useLayoutEffect(() => {
    if (!open) { setPos(null); return undefined; }
    const place = () => {
      const r = button.current?.getBoundingClientRect();
      if (!r) return;
      const vh = window.innerHeight || document.documentElement.clientHeight || 0;
      const vw = window.innerWidth || document.documentElement.clientWidth || 0;
      setPos({ left: Math.max(EDGE, Math.min(r.left - 6, vw - 340 - EDGE)), bottom: Math.round(vh - r.top + 14) });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const away = e => {
      if (button.current?.contains(e.target) || menu.current?.contains(e.target)) return;
      close();
    };
    const esc = e => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      close(true);
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);

  /* Its first item takes focus, so the menu works from the keyboard. */
  useEffect(() => {
    if (open && pos) menu.current?.querySelector('[role^="menuitem"]:not(:disabled)')?.focus();
  }, [open, !!pos]);   // eslint-disable-line react-hooks/exhaustive-deps

  const openSub = (focus = false) => {
    setSub(true);
    if (focus) requestAnimationFrame(() => subRef.current?.querySelector('[role^="menuitem"]:not(:disabled)')?.focus());
  };

  const weekState = week ? (week.total > week.budget ? 'over' : week.total >= week.budget * 0.8 ? 'near' : '') : '';

  return (
    <>
      <button type="button" ref={button} className="sms-chat-icon" onClick={() => (open ? close() : setOpen(true))}
        disabled={disabled} aria-label="More" title="More" aria-haspopup="menu" aria-expanded={open}>
        <Icon d={P.plus} size={22} />
      </button>

      {open && pos && createPortal(
        <div ref={menu} className="sms-plus-menu" role="menu" aria-label="More"
          style={{ left: pos.left, bottom: pos.bottom }} onKeyDown={moveFocus}>
          <Item icon={P.book} onClick={pick(onLibrary)}>Use a saved message</Item>
          {types.map(t => (
            <Item key={t.key} icon={t.icon} on={type === t.key} onClick={pick(() => onType(t.key))}>{t.label}</Item>
          ))}
          <Item icon={P.clock} disabled={schedule.disabled} title={schedule.title} onClick={pick(schedule.onClick)}>
            Schedule for later
          </Item>

          {dinner && (
            <div className="sms-plus-dinner" onMouseEnter={() => openSub()} onMouseLeave={() => setSub(false)}>
              <button type="button" role="menuitem" aria-haspopup="menu" aria-expanded={sub}
                className={`sms-plus-item ${sub ? 'open' : ''}`} title={dinner.label}
                onClick={() => (sub ? setSub(false) : openSub(true))}
                onKeyDown={e => { if (e.key === 'ArrowRight') { e.preventDefault(); openSub(true); } }}>
                <Icon d={P.meal} size={20} />
                <span>Dinner</span>
                <Icon d={P.chevR} size={20} />
              </button>
              {sub && (
                <div className="sms-plus-sub">
                  <div ref={subRef} className="sms-plus-card" role="menu" aria-label="Dinner"
                    onKeyDown={e => {
                      if (e.key !== 'ArrowLeft') return;
                      e.preventDefault(); e.stopPropagation();
                      setSub(false);
                      e.currentTarget.closest('.sms-plus-dinner')?.querySelector('button')?.focus();
                    }}>
                    {dinner.remind && (
                      <Item icon={P.announce} onClick={pick(dinner.remind.start)}
                        disabled={!!dinner.remind.blocked || dinner.remind.busy || !dinner.remind.waiting}
                        title={dinner.remind.blocked
                          || (dinner.remind.waiting === null ? 'Loading replies…'
                            : dinner.remind.waiting === 0 ? 'Everyone has answered'
                              : `Text everyone who hasn’t answered "${dinner.label}"`)}
                        badge={dinner.remind.waiting || null}>
                        {dinner.remind.busy ? 'Checking…' : 'Remind'}
                      </Item>
                    )}
                    <Item icon={P.print} onClick={pick(dinner.onExport)}
                      title={`Print everyone coming to "${dinner.label}", and the plates to go`}>
                      Export
                    </Item>
                    {/* The church iPad's check-in reads the latest dinner (pages/checkin). */}
                    {dinner.checkin && (
                      <Link to="/checkin" role="menuitem" className="sms-plus-item" onClick={() => close()}
                        title="Check people in on the iPad as they come through the line">
                        <Icon d={P.check} size={20} />
                        <span>Check-in list</span>
                      </Link>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {week && (
            <div className={`sms-plus-foot ${weekState}`}
              title={`${money(week.spent)} sent since Sunday 7:00 AM${week.queued ? `, ${money(week.queued)} scheduled` : ''}`}>
              This week · <b>{money(week.total)} of {budgetLabel(week.budget)}</b>
            </div>
          )}
        </div>,
        document.body,
      )}
    </>
  );
}
