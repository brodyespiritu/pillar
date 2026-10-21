import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from './supabase';

/*
 * Who else is writing a text, live (user, 2026-10-21: "If someone is typing a
 * bubble should say, '[user] is typing ...' (with animated dots)").
 *
 * A text message carries no typing signal from the phone it is going to, so
 * this is the staff: every composer on the Texting page says, a few times a
 * second at most, that its person is typing in a given conversation, over a
 * Realtime broadcast channel — nothing is stored. Anyone else with the same
 * conversation open sees the bubble; it goes when they send, clear the box, or
 * stop for a few seconds.
 */
const FRESH_MS = 4500;   // a note older than this means they have stopped
const EVERY_MS = 1500;   // how often someone still typing says so again

const listeners = new Set();
let channel = null;

/* Every note goes through here, so a test can hand one in as the channel would. */
export function receiveTyping(note) {
  for (const fn of listeners) fn(note);
}

function join() {
  if (!channel) {
    channel = supabase.channel('sms-typing', { config: { broadcast: { self: false } } });
    channel.on?.('broadcast', { event: 'typing' }, ({ payload }) => receiveTyping(payload));
    channel.subscribe?.();
  }
}
function leave() {
  if (channel && listeners.size === 0) { supabase.removeChannel(channel); channel = null; }
}
const say = payload => channel?.send?.({ type: 'broadcast', event: 'typing', payload });

/*
 * `names`  first names of the others typing in `where` now (null: no conversation open)
 * `typing()` / `stopped()`  this person, in `where`
 */
export function useTyping(where, me) {
  const [others, setOthers] = useState({});           // id → { name, at }
  const lastSaid = useRef(0);                          // 0 = not said to be typing

  useEffect(() => {
    setOthers({});
    const fn = note => {
      if (!note || note.where !== where || note.id === me?.id) return;
      setOthers(o => {
        const next = { ...o };
        if (note.stop) delete next[note.id];
        else next[note.id] = { name: note.name, at: Date.now() };
        return next;
      });
    };
    listeners.add(fn);
    join();
    /* Anyone who went quiet without saying so drops off. */
    const tick = setInterval(() => setOthers(o => {
      const live = Object.entries(o).filter(([, v]) => Date.now() - v.at < FRESH_MS);
      return live.length === Object.keys(o).length ? o : Object.fromEntries(live);
    }), 1000);
    return () => {
      listeners.delete(fn);
      clearInterval(tick);
      if (lastSaid.current && me?.id) say({ id: me.id, name: me.name, where, stop: true });
      lastSaid.current = 0;
      leave();
    };
  }, [where, me?.id, me?.name]);

  const typing = useCallback(() => {
    if (!me?.id || !where) return;
    const now = Date.now();
    if (now - lastSaid.current < EVERY_MS) return;
    lastSaid.current = now;
    say({ id: me.id, name: me.name, where });
  }, [where, me?.id, me?.name]);

  const stopped = useCallback(() => {
    if (!me?.id || !where || !lastSaid.current) return;
    lastSaid.current = 0;
    say({ id: me.id, name: me.name, where, stop: true });
  }, [where, me?.id, me?.name]);

  return { names: Object.values(others).map(o => o.name), typing, stopped };
}

/* "Abby", "Abby and Jon", "Abby and 2 others" — with is or are. */
export function typingLine(names) {
  const who = names.length === 1 ? names[0]
    : names.length === 2 ? `${names[0]} and ${names[1]}`
    : `${names[0]} and ${names.length - 1} others`;
  return `${who} ${names.length === 1 ? 'is' : 'are'} typing`;
}
