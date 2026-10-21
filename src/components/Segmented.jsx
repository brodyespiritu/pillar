import './Segmented.css';

/*
 * A row of choices on a grey track; a white thumb slides to the one chosen
 * (user, 2026-10-21: "make sure everything is animated"). For tabs pass
 * role="tablist"; otherwise it is a radio group.
 *
 *   options   [{ key, label }]
 *   value     the chosen key; none of them (null) shows no thumb yet
 *   wide      fill the width it is given, the choices sharing it equally
 */
export default function Segmented({ options, value, onChange, label, role = 'radiogroup', wide = false, disabled = false, className = '' }) {
  /* Nothing chosen yet (a question still to answer): no thumb until there is. */
  const at = options.findIndex(o => o.key === value);
  const tabs = role === 'tablist';
  return (
    <div className={`seg${wide ? ' wide' : ''}${at === -1 ? ' none' : ''} ${className}`} role={role} aria-label={label}
      style={{ '--n': options.length, '--i': Math.max(0, at) }}>
      <span className="seg-thumb" aria-hidden="true" />
      {options.map(o => {
        const on = o.key === value;
        return (
          <button key={o.key} type="button" role={tabs ? 'tab' : 'radio'}
            aria-selected={tabs ? on : undefined} aria-checked={tabs ? undefined : on}
            className={on ? 'on' : ''} disabled={disabled}
            onClick={() => { if (!on) onChange(o.key); }}>
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
