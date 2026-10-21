import { useEffect, useRef } from 'react';
import { supabase } from './supabase';

/*
 * The Texting page, live (user, 2026-10-21: "make sure it updates in real
 * time"). Changes to the texting tables arrive as they happen — a reply, a
 * text another staff member sent, a message read — through Supabase Realtime
 * (supabase/sms-realtime.sql puts the tables in its publication).
 *
 *   onMessage(row)   a text was added or changed: fold it in where it belongs
 *   onLibrary()      the sent messages changed: their list is short, read it again
 */
const listeners = new Set();
let channel = null;

/* Every change goes through here, so a test can hand one in as Realtime would. */
export function deliverSmsChange(change) {
  for (const fn of listeners) fn(change);
}

function join() {
  if (!channel) {
    channel = supabase.channel('sms-live');
    for (const table of ['sms_messages', 'sms_library']) {
      channel.on?.('postgres_changes', { event: '*', schema: 'public', table },
        payload => deliverSmsChange({ table, row: payload.new && Object.keys(payload.new).length ? payload.new : payload.old, type: payload.eventType }));
    }
    channel.subscribe?.();
  }
}
function leave() {
  if (channel && listeners.size === 0) { supabase.removeChannel(channel); channel = null; }
}

export function useSmsLive({ onMessage, onLibrary }) {
  const handlers = useRef({ onMessage, onLibrary });
  handlers.current = { onMessage, onLibrary };
  useEffect(() => {
    /* A burst of library changes (one send touches its row several times) is read once. */
    let libTimer = null;
    const fn = ({ table, row }) => {
      if (table === 'sms_messages' && row) handlers.current.onMessage?.(row);
      if (table === 'sms_library') {
        clearTimeout(libTimer);
        libTimer = setTimeout(() => handlers.current.onLibrary?.(), 400);
      }
    };
    listeners.add(fn);
    join();
    return () => { listeners.delete(fn); clearTimeout(libTimer); leave(); };
  }, []);
}
