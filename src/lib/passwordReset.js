import { supabase } from './supabase';

/*
 * Resetting your own password from the sign-in screen (user, 2026-10-21: "do
 * self serve password reset. Maybe a unique way of confirming?"): a code texted
 * to the phone on your staff record, entered on the PIN screen's keypad, then a
 * new password. The work is the staff-password-reset edge function's; these
 * only ask it, and turn its answers into { error } or the value.
 */
async function ask(body) {
  const { data, error } = await supabase.functions.invoke('staff-password-reset', { body });
  if (!error) return data || {};
  /* Refused with a reason: the function says it in its body. */
  const said = await error.context?.json?.().catch(() => null);
  if (said?.error) return { error: said.error };
  return { error: /not found|Failed to fetch|non-2xx/i.test(error.message || '')
    ? 'Pillar can’t reach the reset service right now. Ask an admin to reset it in Admin → Users.'
    : error.message || 'That didn’t work. Try again.' };
}

/* Text a code to the phone on file. Answers the same whether or not the email is staff. */
export const askResetCode = email => ask({ action: 'send', email: String(email || '').trim() });

/* The code from the text → { ticket } or { error }. */
export const checkResetCode = (email, code) => ask({ action: 'verify', email: String(email || '').trim(), code });

/* The new password, with the ticket the code earned. */
export const setNewPassword = (email, ticket, password) =>
  ask({ action: 'set', email: String(email || '').trim(), ticket, password });

export const MIN_PASSWORD = 8;
