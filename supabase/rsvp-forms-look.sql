-- ════════════════════════════════════════════════════════════
-- RSVP forms: how the public page draws each one.
--
-- 'plain' is the white card every form has had; 'christmas' draws the form
-- as the red envelope over the Christmas room (src/pages/rsvp/christmas.css).
-- Safe to run more than once.
-- ════════════════════════════════════════════════════════════

alter table public.rsvp_forms
  add column if not exists look text not null default 'plain';

alter table public.rsvp_forms drop constraint if exists rsvp_forms_look_check;
alter table public.rsvp_forms
  add constraint rsvp_forms_look_check check (look in ('plain', 'christmas'));

-- Check:
--   select title, look, status from rsvp_forms order by created_at desc;
