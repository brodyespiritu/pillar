-- ════════════════════════════════════════════════════════════
-- Care emails at 8 AM and 4 PM, as the care texts go (user, 2026-10-25:
-- "Anytime there is a care update, can we send a group email?"; 2026-10-26:
-- "Change it to where care emails go out at 8am and 4pm" — for part of that day
-- they went as changes happened): people added to care, visits and calls
-- logged, records changed, who is in hospital, and at 8 AM today's appointments
-- and surgeries, to the Care Team email group and no other, from
-- cares@bethesdaupdates.org.
--
--   care_email_settings  one row: on or off, the group — only ever Care Team —
--                        and sent_through, where the last email stopped.
--                        Switched from Care emails on the Care List. Off until
--                        someone turns it on.
--   care_email_sends     one row per email sent: the day and the slot (480 for
--                        8 AM, 960 for 4 PM; a minute of the day for the ones
--                        sent as changes happened), and how many got it.
--   care_email_notices   the 8 AM email (today's appointments and surgeries,
--                        who is still in hospital) and the reminder 30 minutes
--                        before each one (user, 2026-10-26: "Make sure that Care
--                        emails go out with surgery and appointment reminders"):
--                        one row each, claimed before it goes, so none goes twice.
--
-- The sending is supabase/functions/care-emails; its schedule is
-- care-emails-schedule.sql. Safe to run twice.
-- ════════════════════════════════════════════════════════════

-- Staff-only rules below use public.is_active_staff() (full definition: sms-recipient-guards.sql and
-- member-app-auth.sql). Create a basic one if this project doesn't have it yet; never replace it.
do $guard$ begin
  if to_regprocedure('public.is_active_staff()') is null then
    execute $f$create function public.is_active_staff() returns boolean language plpgsql stable security definer
      set search_path = public as 'begin return exists (select 1 from public.staff where id = auth.uid() and active is not false); end'$f$;
    execute 'grant execute on function public.is_active_staff() to anon, authenticated, service_role';
  end if;
end $guard$;

-- Switching it on or off, or changing the group: an admin, or staff an admin gave "Email care
-- updates" (permissions.careUpdates). These are private pastoral details, so it is the same short
-- list who can email them by hand. A member-app login is never staff, even if a staff row existed.
create or replace function public.can_send_care_updates() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select s.active is not false
       and (s.role ilike '%admin%' or coalesce(s.permissions ->> 'careUpdates', 'false') = 'true')
    from public.staff s
    where s.id = auth.uid()
  ), false)
  and not exists (
    select 1 from auth.users u
    where u.id = auth.uid() and u.raw_app_meta_data ? 'bbc_member_id'
  );
$$;
grant execute on function public.can_send_care_updates() to authenticated, service_role;

create table if not exists care_email_settings (
  id          smallint primary key default 1 check (id = 1),
  enabled     boolean not null default false,
  group_name  text check (group_name is null or length(group_name) between 1 and 60),
  updated_by  uuid references auth.users(id) on delete set null,
  updated_at  timestamptz not null default now()
);
insert into care_email_settings (id) values (1) on conflict (id) do nothing;

-- Care Team only (user, 2026-10-26: "the email doesn't go to prayer list right? It absolutely
-- CANNOT. It goes to a separate care team"). The one email group these may go to, held here by the
-- database itself, so nothing — the Care List, a script, a mistake — can point them at the Prayer
-- List or any other group. The function checks it again before sending.
alter table care_email_settings drop constraint if exists care_email_settings_care_team_only;
alter table care_email_settings add constraint care_email_settings_care_team_only
  check (group_name is null or group_name = 'Care Team');


alter table care_email_settings enable row level security;

drop policy if exists "staff read care emails"     on care_email_settings;
drop policy if exists "senders change care emails" on care_email_settings;
create policy "staff read care emails" on care_email_settings for select
  using ((select public.is_active_staff()));
-- Only ever the one row: changed, never added or removed.
create policy "senders change care emails" on care_email_settings for update
  using ((select public.can_send_care_updates())) with check ((select public.can_send_care_updates()));

create table if not exists care_email_sends (
  sent_on     date    not null,
  slot        integer not null,          -- local minutes past midnight it covered up to
  sent_at     timestamptz default now(),
  group_name  text,
  recipients  integer,
  people      integer,
  note        text,
  primary key (sent_on, slot)
);

alter table care_email_sends enable row level security;
drop policy if exists "staff read care email sends" on care_email_sends;
create policy "staff read care email sends" on care_email_sends for select
  using ((select public.is_active_staff()));
-- Writes happen from the edge function with the service role, which bypasses RLS.

-- Where the last email stopped. While the emails went as changes happened, each run emailed what
-- changed after it and moved it on; now that they go at 8 and 4, each slot moves it to its end, and
-- the first slot after the switch starts from it rather than repeat what already went. It starts
-- where the last 8:00 / 4:00 email stopped, so nothing between is missed; with none, now.
alter table care_email_settings add column if not exists sent_through timestamptz;
update care_email_settings set sent_through = coalesce(
  sent_through,
  (select max((sent_on + make_interval(mins => slot))::timestamp at time zone 'America/New_York') from care_email_sends),
  now()
) where id = 1;

-- And as each update happens, to the people on Care Team listed here (user, 2026-10-30, of Mike
-- Patton: "Let him get every care email immediately"), as well as at 8:00 and 4:00. Addresses, read
-- against Care Team's own, so one that isn't on Care Team gets nothing. right_away_through is where
-- the last of these stopped; each moves it on, and with nobody listed or the emails switched off it
-- keeps up with now, so nobody is sent a backlog. It starts now.
alter table care_email_settings add column if not exists right_away text[] not null default '{}';
alter table care_email_settings add column if not exists right_away_through timestamptz;
update care_email_settings set right_away_through = coalesce(right_away_through, now()) where id = 1;

-- The 8 AM email and the reminders: kind 'morning' with the day as ref, kind 'reminder' with
-- member:day:minutes. The function claims the row before it sends, so a run that fires twice
-- can't send twice; nothing goes until this table exists. Kind 'update' is each email sent as it
-- happens, with the end of what it covered as ref.
create table if not exists care_email_notices (
  kind        text not null check (kind in ('morning', 'reminder')),
  ref         text not null,
  sent_at     timestamptz not null default now(),
  recipients  integer,
  note        text,
  primary key (kind, ref)
);
alter table care_email_notices drop constraint if exists care_email_notices_kind_check;
alter table care_email_notices add constraint care_email_notices_kind_check
  check (kind in ('morning', 'reminder', 'update'));

alter table care_email_notices enable row level security;
drop policy if exists "staff read care email notices" on care_email_notices;
create policy "staff read care email notices" on care_email_notices for select
  using ((select public.is_active_staff()));
-- Writes happen from the edge function with the service role, which bypasses RLS.

-- What has gone out:
--   select * from care_email_sends order by sent_on desc, slot desc limit 20;
--   select * from care_email_notices order by sent_at desc limit 20;
