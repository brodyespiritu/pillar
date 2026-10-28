-- ============================================================
--  PILLAR · WHAT THIS WEEK'S CARE TEXTS HAVE COST
--  Run this in Supabase → SQL Editor
-- ============================================================
--
-- The texting composer keeps a weekly budget (user, 2026-10-28: "build the
-- weekly budget, $25 a week"): what the week's texts have cost so far, and a
-- second confirmation before a send that would take the week past it.
--
-- The composer prices the congregation's texts itself, from the log it already
-- reads. The care texts it cannot read: sms-care-isolation.sql keeps them from
-- the app, since they carry hospitals, diagnoses and names. They still cost
-- money — the 8:00 AM and 4:00 PM staff digests, the deacon alerts, the
-- intake bot — so this returns what they cost, as two numbers of segments,
-- and never a word of what they said.
--
-- sms_plain and sms_segments are supabase/functions/_shared/smsEncoding.ts
-- (toGsm and smsCost) in SQL. Telnyx is sent toGsm(body) but the log keeps the
-- body as typed, so a text is measured the way it went out.

-- GSM 03.38, the basic set and the extension table: a text all in it goes as GSM-7.
create or replace function public.sms_is_gsm(t text) returns boolean
language sql immutable set search_path = public as $fn$
  select coalesce(t, '') ~ $re$^[@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&'()*+,./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà\^{}\\\[~\]|€-]*$$re$;
$fn$;

-- Segments as a carrier bills them. A basic character is one septet, an extended one two.
create or replace function public.sms_segments(t text) returns int
language sql immutable set search_path = public as $fn$
  select case
    when public.sms_is_gsm(s)
      then (select case when n <= 160 then 1 else ceil(n / 153.0)::int end
            from (select char_length(s) * 2 - char_length(regexp_replace(s, $re$[\^{}\\\[~\]|€]$re$, '', 'g')) as n) g)
    -- UCS-2 counts UTF-16 units: an emoji is two.
    else (select case when u <= 70 then 1 else ceil(u / 67.0)::int end
          from (select char_length(s) * 2 - char_length(regexp_replace(s, $re$[\U00010000-\U0010FFFF]$re$, '', 'g')) as u) g)
  end
  from (select coalesce(t, '') as s) x;
$fn$;

-- Typographic punctuation as the plain character it stands for, in toGsm's order.
create or replace function public.sms_plain(t text) returns text
language plpgsql immutable set search_path = public as $fn$
declare
  typed text := coalesce(t, '');
  s text := typed;
  unjoined text;
begin
  s := regexp_replace(s, $re$[‘’‚‛′‵]$re$, '''', 'g');
  s := regexp_replace(s, $re$[`´ʼ]$re$, '''', 'g');
  s := regexp_replace(s, $re$[“”„‟″‶«»]$re$, '"', 'g');
  s := regexp_replace(s, $re$[‹›]$re$, '''', 'g');
  s := regexp_replace(s, $re$[‐‑‒–—―−]$re$, '-', 'g');
  s := regexp_replace(s, $re$…$re$, '...', 'g');
  s := regexp_replace(s, $re$[  -   　\f\v]$re$, ' ', 'g');
  s := regexp_replace(s, $re$[­​⁠﻿]$re$, '', 'g');
  s := regexp_replace(s, $re$^([ \t]*)[·•‣⁃]$re$, '\1-', 'gn');   -- a bullet starting a line
  -- Joiners go only when that makes the text GSM-7 (inside an emoji they hold it together).
  unjoined := regexp_replace(s, $re$[‌‍]$re$, '', 'g');
  if unjoined <> s and public.sms_is_gsm(unjoined) then
    s := unjoined;
  end if;
  -- Never more expensive than what was typed.
  return case when public.sms_segments(s) <= public.sms_segments(typed) then s else typed end;
end;
$fn$;

-- The week's care texts, in segments: out (billed unless refused) and in.
-- Numbers only, to active staff only.
create or replace function public.sms_care_segments(since timestamptz) returns json
language sql stable security definer set search_path = public as $fn$
  select json_build_object(
    'out', coalesce(sum(public.sms_segments(public.sms_plain(body))) filter (where coalesce(direction, 'out') <> 'in'), 0),
    'in',  coalesce(sum(public.sms_segments(body)) filter (where direction = 'in'), 0))
  from public.sms_messages
  where (select public.is_active_staff())
    and channel = 'care'
    and created_at >= since
    and not (coalesce(direction, 'out') <> 'in' and status in ('Failed', 'Blocked'));
$fn$;
revoke all on function public.sms_care_segments(timestamptz) from public, anon;
grant execute on function public.sms_care_segments(timestamptz) to authenticated, service_role;

-- Check, signed in as staff: this week's care texts, as two numbers.
--   select public.sms_care_segments(now() - interval '7 days');
