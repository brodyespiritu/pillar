-- ════════════════════════════════════════════════════════════
-- Prayer list notes (user, 2026-10-21: "just list their names. No note. Make a
-- button to add a note. Add button next to 'Next' called 'Save'").
--
--   care_prayer_notes   one short note per person in care, said on the
--                       emailed prayer list beside their name. Saved from the
--                       Email Prayer List card.
--
-- Its own table rather than a column on care_members on purpose: saving a
-- care_members row moves its updated_at, and the staff care digest texts
-- everyone "edited" in its window — a prayer note must never do that.
-- Any active staff member reads and writes them, as with the Care List.
-- Safe to run twice.
-- ════════════════════════════════════════════════════════════

create table if not exists care_prayer_notes (
  member_id   uuid primary key references care_members(id) on delete cascade,
  note        text not null check (length(note) between 1 and 300),
  updated_by  uuid references auth.users(id) on delete set null,
  updated_at  timestamptz not null default now()
);

alter table care_prayer_notes enable row level security;

drop policy if exists "staff read prayer notes"  on care_prayer_notes;
drop policy if exists "staff write prayer notes" on care_prayer_notes;
create policy "staff read prayer notes" on care_prayer_notes for select
  using ((select public.is_active_staff()));
create policy "staff write prayer notes" on care_prayer_notes for all
  using ((select public.is_active_staff())) with check ((select public.is_active_staff()));
