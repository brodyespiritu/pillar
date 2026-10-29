-- Dinner check-in on the church iPad (src/pages/checkin), and the money paid
-- ahead for it (user, 2026-10-22: "If user has a prepaid amount (they paid
-- with a check and admin put the amount under their profile in Pillar), then
-- have the prepaid amount in the top right of card"; "in the directory, in
-- each users profile, add a 'Financial' option. This allows admin to add a
-- prepaid amount to their account and view their dinner activity").
--
-- Three pieces:
--   church_members.dinner_prepaid  what a person has paid ahead, in dollars
--   dinner_prepaid_log             every dollar added, taken off, or spent on a dinner
--   dinner_checkins                who came through the line on a night, their plates, how they paid
--
-- The balance changes only through the functions below, which write the log in
-- the same step, so the balance and its history cannot disagree. Anything else
-- that writes a member row (the Directory's own forms, an import) leaves it as
-- it was.
--
-- Run: npx supabase db query -f supabase/dinner-checkin.sql --linked

alter table church_members add column if not exists dinner_prepaid numeric(10,2) not null default 0;
do $$ begin
  alter table church_members add constraint church_members_dinner_prepaid_check check (dinner_prepaid >= 0);
exception when duplicate_object then null; end $$;

create or replace function public.guard_dinner_prepaid() returns trigger
language plpgsql as $$
begin
  if coalesce(current_setting('pillar.dinner_prepaid', true), '') <> 'on' then
    if tg_op = 'INSERT' then new.dinner_prepaid := 0;
    else new.dinner_prepaid := old.dinner_prepaid;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists church_members_guard_dinner_prepaid on church_members;
create trigger church_members_guard_dinner_prepaid before insert or update on church_members
  for each row execute function public.guard_dinner_prepaid();

create table if not exists dinner_checkins (
  id             uuid primary key default gen_random_uuid(),
  night          date not null,                 -- the iPad's own date, the night of the dinner
  dinner_sent_at timestamptz,                   -- the dinner text the reservation answered
  dinner_label   text not null default '',
  person_key     text not null,                 -- their number's last ten digits (or the web form's stand-in)
  name           text not null default '',
  reserved       int,                           -- plates they texted for; null when it could not be read
  plates         int not null check (plates between 1 and 99),
  to_go          int not null default 0 check (to_go >= 0 and to_go <= plates),
  payments       jsonb not null default '[]',   -- [{ amount, method: prepaid | cash | card | check }]
  member_id      uuid references church_members(id) on delete set null,
  prepaid_used   numeric(10,2) not null default 0 check (prepaid_used >= 0),
  checked_in_by  uuid default auth.uid(),
  created_at     timestamptz not null default now(),
  unique (night, person_key)
);
create index if not exists dinner_checkins_member on dinner_checkins(member_id);
create index if not exists dinner_checkins_person on dinner_checkins(person_key);

create table if not exists dinner_prepaid_log (
  id         uuid primary key default gen_random_uuid(),
  member_id  uuid references church_members(id) on delete set null,
  name       text not null default '',                      -- who, kept if their record is ever removed
  amount     numeric(10,2) not null check (amount <> 0),   -- + added, − subtracted or spent
  note       text not null default '',
  checkin_id uuid references dinner_checkins(id) on delete cascade,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists dinner_prepaid_log_member on dinner_prepaid_log(member_id, created_at desc);

-- (2026-10-22 review) Earlier copies of this file deleted the money's history
-- with the member. Keep it instead, with their name on each line.
alter table dinner_prepaid_log add column if not exists name text not null default '';
alter table dinner_prepaid_log alter column member_id drop not null;
alter table dinner_prepaid_log drop constraint if exists dinner_prepaid_log_member_id_fkey;
alter table dinner_prepaid_log add constraint dinner_prepaid_log_member_id_fkey
  foreign key (member_id) references church_members(id) on delete set null;
-- Lines written before the name was kept get it now (once; later runs find none to fill).
update dinner_prepaid_log l set name = m.name from church_members m where l.member_id = m.id and l.name = '';

-- Nobody with money paid ahead can be removed from the Directory until it is
-- subtracted (or moved) under Financial — removing them would lose it.
create or replace function public.guard_dinner_prepaid_delete() returns trigger
language plpgsql as $$
begin
  if coalesce(old.dinner_prepaid, 0) > 0 then
    raise exception '% still has $% prepaid for dinners. Subtract it under Financial first.',
      coalesce(nullif(trim(old.name), ''), 'This person'), to_char(old.dinner_prepaid, 'FM999990.00');
  end if;
  return old;
end $$;
drop trigger if exists church_members_guard_dinner_prepaid_delete on church_members;
create trigger church_members_guard_dinner_prepaid_delete before delete on church_members
  for each row execute function public.guard_dinner_prepaid_delete();

-- Staff see the night's check-ins (the iPad is signed in as one of them);
-- only admins see the money's history. Nobody writes either table directly.
alter table dinner_checkins enable row level security;
alter table dinner_prepaid_log enable row level security;
drop policy if exists "staff read dinner checkins" on dinner_checkins;
create policy "staff read dinner checkins" on dinner_checkins for select using ((select public.is_active_staff()));
drop policy if exists "admin reads prepaid log" on dinner_prepaid_log;
create policy "admin reads prepaid log" on dinner_prepaid_log for select using ((select public.is_admin()));

-- Add money paid ahead (a check, say), or take some off. Admins only; never below $0.
create or replace function public.dinner_prepaid_change(p_member uuid, p_amount numeric, p_note text default '')
returns numeric language plpgsql security definer set search_path = public as $$
declare bal numeric; who text;
begin
  if not public.is_admin() then raise exception 'Only an admin can change prepaid money'; end if;
  if p_amount is null or p_amount = 0 then raise exception 'Enter an amount'; end if;
  if abs(p_amount) > 10000 then raise exception 'That amount is too large'; end if;
  if p_amount <> round(p_amount, 2) then raise exception 'Enter dollars and cents'; end if;
  select dinner_prepaid, name into bal, who from church_members where id = p_member for update;
  if not found then raise exception 'That person is not in the directory'; end if;
  if bal + p_amount < 0 then raise exception 'They only have $% prepaid', to_char(bal, 'FM999990.00'); end if;
  perform set_config('pillar.dinner_prepaid', 'on', true);
  update church_members set dinner_prepaid = bal + round(p_amount, 2) where id = p_member;
  insert into dinner_prepaid_log (member_id, name, amount, note) values (p_member, coalesce(who, ''), round(p_amount, 2), left(coalesce(p_note, ''), 200));
  return bal + round(p_amount, 2);
end $$;

-- The price (user, 2026-10-22: "each plate is $5 but a max of $20 per
-- family"). Paying more than is due puts the rest on their account as credit,
-- spent like prepaid money at a later dinner.
alter table dinner_checkins add column if not exists due    numeric(10,2) not null default 0;
alter table dinner_checkins add column if not exists credit numeric(10,2) not null default 0;

-- No-charge plates (user, 2026-10-29: "a button ... for, 'No charge' plates. It counts the number
-- of plates they are not charged for ... Its just for accounting purposes"): how many of their
-- plates were given free. They are still plates served; only the rest are charged for.
alter table dinner_checkins add column if not exists no_charge int not null default 0;
do $$ begin
  alter table dinner_checkins add constraint dinner_checkins_no_charge_check check (no_charge >= 0 and no_charge <= plates);
exception when duplicate_object then null; end $$;

create or replace function public.dinner_due(p_plates int) returns numeric
language sql immutable as $$ select least(greatest(coalesce(p_plates, 0), 0) * 5, 20)::numeric $$;

-- Check someone in. What is due comes from the plates they are charged for —
-- all of them less any given free. Whatever they pay from prepaid money comes
-- off their balance, and whatever they pay over what is due goes on it as
-- credit — in the same step, logged beside it. Prepaid money past what is
-- due, or past what they have, is refused, never quietly capped; so is credit
-- for someone with no Directory record to hold it.
--
-- p_no_charge came later, with a default, so an iPad still on the version
-- before it checks people in as before. The version without it is dropped
-- first: two of them would leave every call ambiguous.
drop function if exists public.dinner_check_in(date, timestamptz, text, text, text, int, int, int, jsonb, uuid);
create or replace function public.dinner_check_in(
  p_night date, p_dinner_sent_at timestamptz, p_dinner_label text,
  p_person text, p_name text, p_reserved int, p_plates int, p_to_go int,
  p_payments jsonb, p_member uuid, p_no_charge int default 0
) returns dinner_checkins language plpgsql security definer set search_path = public as $$
declare
  x jsonb; amt numeric; want numeric := 0; paid numeric := 0; v_due numeric; extra numeric;
  bal numeric; who text; r dinner_checkins;
begin
  if not public.is_active_staff() then raise exception 'Only staff can check people in'; end if;
  if coalesce(trim(p_person), '') = '' then raise exception 'Who is this?'; end if;
  if p_plates is null or p_plates < 1 or p_plates > 99 then raise exception 'Check the plates'; end if;
  if coalesce(p_no_charge, 0) < 0 or coalesce(p_no_charge, 0) > p_plates then raise exception 'Check the no-charge plates'; end if;
  if jsonb_typeof(coalesce(p_payments, '[]')) <> 'array' then raise exception 'Payments must be a list'; end if;
  for x in select * from jsonb_array_elements(coalesce(p_payments, '[]')) loop
    if jsonb_typeof(x) <> 'object' or coalesce(x->>'method', '') not in ('prepaid', 'cash', 'card', 'check') then
      raise exception 'Unknown way to pay: %', x->>'method';
    end if;
    if not (x ? 'amount') or jsonb_typeof(x->'amount') is distinct from 'number' then raise exception 'Check the amount'; end if;
    amt := (x->>'amount')::numeric;
    if amt < 0 or amt > 1000 or amt <> round(amt, 2) then raise exception 'Check the amount'; end if;
    paid := paid + amt;
    if x->>'method' = 'prepaid' then want := want + amt; end if;
  end loop;

  if want is null or paid is null then raise exception 'Check the amount'; end if;
  v_due := public.dinner_due(p_plates - coalesce(p_no_charge, 0));
  extra := greatest(paid - v_due, 0);
  if want > v_due then raise exception 'Prepaid money can only pay what is due ($%)', to_char(v_due, 'FM999990.00'); end if;
  if (want > 0 or extra > 0) and p_member is null then
    if want > 0 then raise exception 'They have no prepaid money'; end if;
    raise exception 'They aren''t in the Directory, so there is no account for the $% extra', to_char(extra, 'FM999990.00');
  end if;

  insert into dinner_checkins (night, dinner_sent_at, dinner_label, person_key, name, reserved, plates, to_go, payments, member_id, due, credit, no_charge)
  values (p_night, p_dinner_sent_at, left(coalesce(p_dinner_label, ''), 200), trim(p_person), left(coalesce(p_name, ''), 200),
          p_reserved, p_plates, coalesce(p_to_go, 0), coalesce(p_payments, '[]'), p_member, v_due, extra, coalesce(p_no_charge, 0))
  returning * into r;

  if want > 0 or extra > 0 then
    select dinner_prepaid, name into bal, who from church_members where id = p_member for update;
    if not found then raise exception 'They aren''t in the Directory'; end if;
    if want > coalesce(bal, 0) then
      raise exception 'They only have $% prepaid', to_char(coalesce(bal, 0), 'FM999990.00');
    end if;
    perform set_config('pillar.dinner_prepaid', 'on', true);
    update church_members set dinner_prepaid = bal - want + extra where id = p_member;
    if want > 0 then
      insert into dinner_prepaid_log (member_id, name, amount, note, checkin_id)
        values (p_member, coalesce(who, ''), -want, 'Dinner ' || to_char(p_night, 'Mon FMDD'), r.id);
    end if;
    if extra > 0 then
      insert into dinner_prepaid_log (member_id, name, amount, note, checkin_id)
        values (p_member, coalesce(who, ''), extra, 'Credit from dinner ' || to_char(p_night, 'Mon FMDD'), r.id);
    end if;
    update dinner_checkins set prepaid_used = want where id = r.id returning * into r;
  end if;
  return r;
end $$;

-- Undo a check-in: prepaid money it spent goes back on their balance, credit
-- it gave comes off again (refused if that credit has already been spent),
-- and its lines in their history go with it.
create or replace function public.dinner_undo_check_in(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare r dinner_checkins; bal numeric;
begin
  if not public.is_active_staff() then raise exception 'Only staff can undo a check-in'; end if;
  select * into r from dinner_checkins where id = p_id for update;
  if not found then return; end if;
  if (r.prepaid_used > 0 or r.credit > 0) and r.member_id is not null then
    select dinner_prepaid into bal from church_members where id = r.member_id for update;
    if found then
      if bal + r.prepaid_used - r.credit < 0 then
        raise exception 'They have already used the $% credit from that night', to_char(r.credit, 'FM999990.00');
      end if;
      perform set_config('pillar.dinner_prepaid', 'on', true);
      update church_members set dinner_prepaid = bal + r.prepaid_used - r.credit where id = r.member_id;
    end if;
  end if;
  delete from dinner_checkins where id = p_id;
end $$;

-- The dinners that were checked in on the iPad: only for these is "Absent"
-- known. One row per dinner, however many people came (the Financial tab).
create or replace function public.dinner_tracked_sends()
returns setof timestamptz language sql stable set search_path = public as $$
  select distinct dinner_sent_at from dinner_checkins where dinner_sent_at is not null
$$;

revoke all on function public.dinner_prepaid_change(uuid, numeric, text) from public, anon;
revoke all on function public.dinner_check_in(date, timestamptz, text, text, text, int, int, int, jsonb, uuid, int) from public, anon;
revoke all on function public.dinner_undo_check_in(uuid) from public, anon;
grant execute on function public.dinner_prepaid_change(uuid, numeric, text) to authenticated;
grant execute on function public.dinner_check_in(date, timestamptz, text, text, text, int, int, int, jsonb, uuid, int) to authenticated;
grant execute on function public.dinner_undo_check_in(uuid) to authenticated;
revoke all on function public.dinner_tracked_sends() from public, anon;
grant execute on function public.dinner_due(int) to authenticated;
grant execute on function public.dinner_tracked_sends() to authenticated;

select 'dinner check-in ready' as status;
