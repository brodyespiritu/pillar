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
  member_id  uuid not null references church_members(id) on delete cascade,
  amount     numeric(10,2) not null check (amount <> 0),   -- + added, − taken off or spent
  note       text not null default '',
  checkin_id uuid references dinner_checkins(id) on delete cascade,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists dinner_prepaid_log_member on dinner_prepaid_log(member_id, created_at desc);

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
declare bal numeric;
begin
  if not public.is_admin() then raise exception 'Only an admin can change prepaid money'; end if;
  if p_amount is null or p_amount = 0 then raise exception 'Enter an amount'; end if;
  if abs(p_amount) > 10000 then raise exception 'That amount is too large'; end if;
  select dinner_prepaid into bal from church_members where id = p_member for update;
  if not found then raise exception 'That person is not in the directory'; end if;
  if bal + p_amount < 0 then raise exception 'They only have $% prepaid', to_char(bal, 'FM999990.00'); end if;
  perform set_config('pillar.dinner_prepaid', 'on', true);
  update church_members set dinner_prepaid = bal + round(p_amount, 2) where id = p_member;
  insert into dinner_prepaid_log (member_id, amount, note) values (p_member, round(p_amount, 2), left(coalesce(p_note, ''), 200));
  return bal + round(p_amount, 2);
end $$;

-- Check someone in. Whatever they pay from prepaid money comes off their
-- balance in the same step, never more than they have.
create or replace function public.dinner_check_in(
  p_night date, p_dinner_sent_at timestamptz, p_dinner_label text,
  p_person text, p_name text, p_reserved int, p_plates int, p_to_go int,
  p_payments jsonb, p_member uuid
) returns dinner_checkins language plpgsql security definer set search_path = public as $$
declare
  x jsonb; want numeric := 0; bal numeric; used numeric := 0; r dinner_checkins;
begin
  if not public.is_active_staff() then raise exception 'Only staff can check people in'; end if;
  if coalesce(trim(p_person), '') = '' then raise exception 'Who is this?'; end if;
  if jsonb_typeof(coalesce(p_payments, '[]')) <> 'array' then raise exception 'Payments must be a list'; end if;
  for x in select * from jsonb_array_elements(coalesce(p_payments, '[]')) loop
    if coalesce(x->>'method', '') not in ('prepaid', 'cash', 'card', 'check') then raise exception 'Unknown way to pay: %', x->>'method'; end if;
    if (x->>'amount') is null or (x->>'amount')::numeric < 0 or (x->>'amount')::numeric > 1000 then raise exception 'Check the amount'; end if;
    if x->>'method' = 'prepaid' then want := want + (x->>'amount')::numeric; end if;
  end loop;

  insert into dinner_checkins (night, dinner_sent_at, dinner_label, person_key, name, reserved, plates, to_go, payments, member_id)
  values (p_night, p_dinner_sent_at, left(coalesce(p_dinner_label, ''), 200), trim(p_person), left(coalesce(p_name, ''), 200),
          p_reserved, p_plates, coalesce(p_to_go, 0), coalesce(p_payments, '[]'), p_member)
  returning * into r;

  if want > 0 then
    if p_member is null then raise exception 'They have no prepaid money'; end if;
    select dinner_prepaid into bal from church_members where id = p_member for update;
    used := least(coalesce(bal, 0), round(want, 2));
    if used > 0 then
      perform set_config('pillar.dinner_prepaid', 'on', true);
      update church_members set dinner_prepaid = bal - used where id = p_member;
      insert into dinner_prepaid_log (member_id, amount, note, checkin_id)
        values (p_member, -used, 'Dinner ' || to_char(p_night, 'Mon FMDD'), r.id);
      update dinner_checkins set prepaid_used = used where id = r.id returning * into r;
    end if;
  end if;
  return r;
end $$;

-- Undo a check-in: any prepaid money it spent goes back on their balance, and
-- its line in their history goes with it.
create or replace function public.dinner_undo_check_in(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare r dinner_checkins;
begin
  if not public.is_active_staff() then raise exception 'Only staff can undo a check-in'; end if;
  select * into r from dinner_checkins where id = p_id for update;
  if not found then return; end if;
  if r.prepaid_used > 0 and r.member_id is not null then
    perform set_config('pillar.dinner_prepaid', 'on', true);
    update church_members set dinner_prepaid = dinner_prepaid + r.prepaid_used where id = r.member_id;
  end if;
  delete from dinner_checkins where id = p_id;
end $$;

revoke all on function public.dinner_prepaid_change(uuid, numeric, text) from public, anon;
revoke all on function public.dinner_check_in(date, timestamptz, text, text, text, int, int, int, jsonb, uuid) from public, anon;
revoke all on function public.dinner_undo_check_in(uuid) from public, anon;
grant execute on function public.dinner_prepaid_change(uuid, numeric, text) to authenticated;
grant execute on function public.dinner_check_in(date, timestamptz, text, text, text, int, int, int, jsonb, uuid) to authenticated;
grant execute on function public.dinner_undo_check_in(uuid) to authenticated;

select 'dinner check-in ready' as status;
