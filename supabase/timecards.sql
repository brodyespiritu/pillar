-- ════════════════════════════════════════════════════════════
-- Timecards (user, 2026-10-21: "add a timecard option … a page with
-- part-timers time card that they will use the app to clock in and out").
--
--   staff.part_time      who is on the timecard. An admin sets it on the
--                        Timecard page.
--   time_entries         one row per shift: when it began, when it ended
--                        (empty while they are on the clock), and a note.
--                        At most one open shift per person.
--
-- Clocking in and out goes through timecard_clock_in() / timecard_clock_out(),
-- which stamp the database's own clock — never the phone's — and only ever
-- for the person signed in. Everyone reads their own shifts; an admin reads
-- all of them and can correct, add or remove one (a missed clock-out).
-- ════════════════════════════════════════════════════════════

alter table staff add column if not exists part_time boolean not null default false;

create table if not exists time_entries (
  id          uuid primary key default gen_random_uuid(),
  staff_id    uuid not null references staff(id) on delete cascade,
  clock_in    timestamptz not null default now(),
  clock_out   timestamptz,
  note        text,
  edited_by   uuid references auth.users(id) on delete set null,
  created_at  timestamptz default now(),
  updated_at  timestamptz default now(),
  constraint time_entries_in_order check (clock_out is null or clock_out >= clock_in)
);

create index if not exists idx_time_entries_staff_in on time_entries(staff_id, clock_in desc);
create unique index if not exists time_entries_one_open on time_entries(staff_id) where clock_out is null;

alter table time_entries enable row level security;

drop policy if exists "own or admin read time entries" on time_entries;
drop policy if exists "admin writes time entries"     on time_entries;
create policy "own or admin read time entries" on time_entries for select
  using (staff_id = auth.uid() or (select public.is_admin()));
create policy "admin writes time entries" on time_entries for all
  using ((select public.is_admin())) with check ((select public.is_admin()));

-- Clock in: opens a shift for the person signed in, now. Already on the clock?
-- That shift comes back unchanged — pressing twice never makes two.
create or replace function public.timecard_clock_in()
returns time_entries language plpgsql security definer set search_path = public as $$
declare r time_entries;
begin
  if not public.is_active_staff() then raise exception 'Only staff can clock in'; end if;
  select * into r from time_entries where staff_id = auth.uid() and clock_out is null;
  if found then return r; end if;
  insert into time_entries (staff_id, clock_in) values (auth.uid(), now()) returning * into r;
  return r;
end $$;

-- Clock out: closes the signed-in person's open shift, now.
create or replace function public.timecard_clock_out()
returns time_entries language plpgsql security definer set search_path = public as $$
declare r time_entries;
begin
  update time_entries set clock_out = now(), updated_at = now()
   where staff_id = auth.uid() and clock_out is null
  returning * into r;
  return r;
end $$;

revoke execute on function public.timecard_clock_in()  from public, anon;
revoke execute on function public.timecard_clock_out() from public, anon;
grant  execute on function public.timecard_clock_in()  to authenticated;
grant  execute on function public.timecard_clock_out() to authenticated;
