import { P, Icon } from '../../lib/icons';
import { normPhone } from '../../lib/conversations';
import { AUDIENCE_FIELDS, fieldOf, narrowAudience } from '../../lib/smsAudience';

/*
 * Who a text goes to, written as a sentence over the box (user, 2026-11-10,
 * picking the third composer study): "Text everyone whose gender is female",
 * each blue word a menu, × to drop a filter, + to add one, and the count of
 * people it reaches at the end of the line.
 *
 * Each word is a real <select> laid over its text: the browser's own list,
 * keyboard and screen reader, with the sentence drawn on top.
 */

const peopleWord = n => `${Number(n || 0).toLocaleString('en-US')} ${n === 1 ? 'person' : 'people'}`;

function Word({ value, options, onChange, label }) {
  const current = options.find(o => o.key === value) || options[0];
  return (
    <span className="sms-aud-word">
      <span aria-hidden="true">{current?.word}</span>
      <select value={value} onChange={e => onChange(e.target.value)} aria-label={label}>
        {options.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
      </select>
    </span>
  );
}

/*
 * `lists` is everyone and each group, with how many each would reach under the
 * filters; `base` is the chosen list before them. A filter starts on whichever
 * value reaches the most people, so adding one never lands on nobody.
 */
export default function AudienceLine({ target, onTarget, lists, rules, onRules, base, byPhone, paused }) {
  const reach = rs => narrowAudience(base, rs, byPhone).length;
  const count = reach(rules);
  const unused = AUDIENCE_FIELDS.filter(f => !rules.some(r => r.field === f.key));

  const best = (key, others) => {
    const f = fieldOf(key);
    return f.values
      .map(v => [v, reach([...others, { field: key, value: v }])])
      .sort((a, b) => b[1] - a[1])[0][0];
  };
  const setRule = (i, patch) => onRules(rules.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const add = () => {
    if (unused.length) onRules([...rules, { field: unused[0].key, value: best(unused[0].key, rules) }]);
  };

  /* Somebody whose number is not in the member directory can't be told apart
     by any of these, so a filter leaves them out — said on the count. */
  const unmatched = rules.length ? base.filter(c => !byPhone.has(normPhone(c.phone))).length : 0;

  return (
    <div className="sms-aud" inert={paused ? true : undefined}>
      <span>Text</span>
      <Word label="Send to" value={target} onChange={onTarget}
        options={lists.map(l => ({ key: l.key, word: l.word, label: `${l.label} · ${l.count}` }))} />
      {rules.map((r, i) => {
        const f = fieldOf(r.field);
        const others = rules.filter((_, j) => j !== i);
        return (
          <span className="sms-aud-rule" key={r.field}>
            <span>{i === 0 ? 'whose' : 'and'}</span>
            <Word label="Filter by" value={r.field}
              onChange={key => setRule(i, { field: key, value: best(key, others) })}
              options={AUDIENCE_FIELDS.filter(x => x.key === r.field || !others.some(o => o.field === x.key))
                .map(x => ({ key: x.key, word: x.label, label: x.label[0].toUpperCase() + x.label.slice(1) }))} />
            <span>is</span>
            <Word label={f.label} value={r.value} onChange={v => setRule(i, { value: v })}
              options={f.values.map(v => ({
                key: v, word: f.word(v),
                label: `${v} · ${reach(rules.map((x, j) => (j === i ? { ...x, value: v } : x)))}`,
              }))} />
            <button type="button" className="sms-aud-x" onClick={() => onRules(others)}
              aria-label={`Remove ${f.label}`} title={`Remove ${f.label}`}>
              <Icon d={P.close} size={16} />
            </button>
          </span>
        );
      })}
      {unused.length > 0 && (
        <button type="button" className="sms-aud-add" onClick={add} aria-label="Add a filter" title="Add a filter">
          <Icon d={P.plus} size={20} />
        </button>
      )}
      <span className="sms-aud-count"
        title={unmatched ? `${peopleWord(unmatched)} on this list ${unmatched === 1 ? 'isn’t' : 'aren’t'} in the member directory` : undefined}>
        {peopleWord(count)}
      </span>
    </div>
  );
}
