-- ════════════════════════════════════════════════════════════
-- Prayer list notes (user, 2026-10-21: "just list their names. No note. Make a
-- button to add a note. Add button next to 'Next' called 'Save'").
--
--   care_prayer_notes   one short note per person in care, said on the
--                       emailed prayer list beside their name. Saved from the
--                       Email Prayer List card.
--
--   care_prayer_hidden  people in care left off the prayer list (user, 2026-10-26:
--                       "add the ability to delete people from tbe prayer list but
--                       it SHOULD NOT remove them from care system"). A row keeps
--                       them off the emailed list; their care record is never
--                       touched. Put back from the same card.
--
--   care_prayer_extras  people on the prayer list who are not on the Care List
--                       (user, 2026-10-21: "add someone to Prayer list that
--                       might not be on care list"), each with a note of their
--                       own. Added and taken off from the same card.
--
-- Their own tables rather than columns on care_members on purpose: saving a
-- care_members row moves its updated_at, and the staff care digest texts
-- everyone "edited" in its window — the prayer list must never do that.
-- Any active staff member reads and writes them, as with the Care List.
-- Safe to run twice.
-- ════════════════════════════════════════════════════════════

create table if not exists care_prayer_notes (
  member_id   uuid primary key references care_members(id) on delete cascade,
  note        text not null check (length(note) between 1 and 1000),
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

create table if not exists care_prayer_extras (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (length(name) between 1 and 80),
  note        text check (note is null or length(note) between 1 and 1000),
  created_by  uuid references auth.users(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

alter table care_prayer_extras enable row level security;

drop policy if exists "staff read prayer extras"  on care_prayer_extras;
drop policy if exists "staff write prayer extras" on care_prayer_extras;
create policy "staff read prayer extras" on care_prayer_extras for select
  using ((select public.is_active_staff()));
create policy "staff write prayer extras" on care_prayer_extras for all
  using ((select public.is_active_staff())) with check ((select public.is_active_staff()));

-- Notes up to 1,000 characters, some 170 words (user, 2026-10-28: "Allow for more words to be
-- added for notes for people on prayer list"); they were 300. "create table if not exists"
-- leaves a table that is already there as it was, so its length check is replaced here.
do $$
declare r record;
begin
  for r in
    select t.relname as tbl, con.conname
      from pg_constraint con join pg_class t on t.oid = con.conrelid
     where t.relname in ('care_prayer_notes', 'care_prayer_extras') and con.contype = 'c'
       and pg_get_constraintdef(con.oid) ilike '%length(note)%'
  loop
    execute format('alter table %I drop constraint %I', r.tbl, r.conname);
  end loop;
end $$;
alter table care_prayer_notes add constraint care_prayer_notes_note_check
  check (length(note) between 1 and 1000);
alter table care_prayer_extras add constraint care_prayer_extras_note_check
  check (note is null or length(note) between 1 and 1000);

create table if not exists care_prayer_hidden (
  member_id   uuid primary key references care_members(id) on delete cascade,
  hidden_by   uuid references auth.users(id) on delete set null,
  hidden_at   timestamptz not null default now()
);

alter table care_prayer_hidden enable row level security;

drop policy if exists "staff read prayer hidden"  on care_prayer_hidden;
drop policy if exists "staff write prayer hidden" on care_prayer_hidden;
create policy "staff read prayer hidden" on care_prayer_hidden for select
  using ((select public.is_active_staff()));
create policy "staff write prayer hidden" on care_prayer_hidden for all
  using ((select public.is_active_staff())) with check ((select public.is_active_staff()));
