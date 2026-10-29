-- ════════════════════════════════════════════════════════════
-- Fixing a check-in from Pillar on a computer (user, 2026-10-28: "allow user
-- to fix what was put in via the ipad but on Pillar desktop by clicking each
-- person that got a plate").
--
-- An admin changes the name, the plates, how many go, and what was paid.
-- Everything that follows from it follows in the same step, as at the iPad:
-- what is due comes from the plates; prepaid money spent and credit given are
-- worked out again; the person's balance moves by the difference; and the
-- night's lines in their prepaid history are written again. Paid in full
-- afterwards, a resolved unpaid balance is no longer resolved; a plate no
-- longer to go is no longer marked ready. Who changed it last, and when, is
-- kept on the check-in.
--
--   dinner_edit_check_in(id, name, plates, to_go, payments, no_charge)   admins only
--
-- No-charge plates (dinner-checkin.sql) can be fixed too; left out, they stay as they were.
--
-- Run after dinner-checkin.sql. Safe to run twice.
-- ════════════════════════════════════════════════════════════

alter table dinner_checkins add column if not exists no_charge      int not null default 0;
alter table dinner_checkins add column if not exists edited_at      timestamptz;
alter table dinner_checkins add column if not exists edited_by      uuid references auth.users(id) on delete set null;
alter table dinner_checkins add column if not exists edited_by_name text;
-- From dinner-togo-done.sql and dinner-unpaid-resolve.sql, here too so the order they run in doesn't matter.
alter table dinner_checkins add column if not exists to_go_done_at        timestamptz;
alter table dinner_checkins add column if not exists unpaid_resolved_at   timestamptz;
alter table dinner_checkins add column if not exists unpaid_resolved_by   uuid references auth.users(id) on delete set null;
alter table dinner_checkins add column if not exists unpaid_resolved_name text;
alter table dinner_checkins add column if not exists unpaid_resolved_note text;

-- The version before no-charge plates goes first: two of them would leave every call ambiguous.
drop function if exists public.dinner_edit_check_in(uuid, text, int, int, jsonb);
create or replace function public.dinner_edit_check_in(
  p_id uuid, p_name text, p_plates int, p_to_go int, p_payments jsonb, p_no_charge int default null
) returns dinner_checkins language plpgsql security definer set search_path = public as $$
declare
  r dinner_checkins; x jsonb; amt numeric; want numeric := 0; paid numeric := 0; v_due numeric; extra numeric;
  bal numeric; who text; kept numeric; after numeric; day text; free int;
begin
  if not public.is_admin() then raise exception 'Only an admin can change a check-in'; end if;
  select * into r from dinner_checkins where id = p_id for update;
  if not found then raise exception 'That check-in is no longer there'; end if;
  if p_plates is null or p_plates < 1 or p_plates > 99 then raise exception 'Check the plates'; end if;
  if p_to_go is null or p_to_go < 0 or p_to_go > p_plates then raise exception 'Check the plates to go'; end if;
  free := coalesce(p_no_charge, r.no_charge, 0);
  if free < 0 or free > p_plates then raise exception 'Check the no-charge plates'; end if;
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

  v_due := public.dinner_due(p_plates - free);
  extra := greatest(paid - v_due, 0);
  if want > v_due then raise exception 'Prepaid money can only pay what is due ($%)', to_char(v_due, 'FM999990.00'); end if;
  if (want > 0 or extra > 0) and r.member_id is null then
    if want > 0 then raise exception 'They have no prepaid money'; end if;
    raise exception 'They aren''t in the Directory, so there is no account for the $% extra', to_char(extra, 'FM999990.00');
  end if;

  -- Their balance: what this check-in spent comes back and what it gave comes off, then the new.
  if r.member_id is not null and (want <> r.prepaid_used or extra <> r.credit) then
    select dinner_prepaid, name into bal, who from church_members where id = r.member_id for update;
    if found then
      kept := bal + r.prepaid_used - r.credit;
      after := kept - want + extra;
      if after < 0 then
        if kept < 0 then
          raise exception 'They have already used the $% credit from that night', to_char(r.credit, 'FM999990.00');
        end if;
        raise exception 'They only have $% prepaid', to_char(kept + extra, 'FM999990.00');
      end if;
      perform set_config('pillar.dinner_prepaid', 'on', true);
      update church_members set dinner_prepaid = after where id = r.member_id;
      delete from dinner_prepaid_log where checkin_id = r.id;
      day := to_char(r.night, 'Mon FMDD');
      if want > 0 then
        insert into dinner_prepaid_log (member_id, name, amount, note, checkin_id)
          values (r.member_id, coalesce(who, ''), -want, 'Dinner ' || day, r.id);
      end if;
      if extra > 0 then
        insert into dinner_prepaid_log (member_id, name, amount, note, checkin_id)
          values (r.member_id, coalesce(who, ''), extra, 'Credit from dinner ' || day, r.id);
      end if;
    end if;
  end if;

  update dinner_checkins set
    name = left(coalesce(nullif(btrim(p_name), ''), r.name), 200),
    plates = p_plates, to_go = p_to_go, payments = coalesce(p_payments, '[]'), no_charge = free,
    due = v_due, credit = extra, prepaid_used = want,
    to_go_done_at = case when p_to_go > 0 then r.to_go_done_at end,
    unpaid_resolved_at   = case when paid < v_due then r.unpaid_resolved_at end,
    unpaid_resolved_by   = case when paid < v_due then r.unpaid_resolved_by end,
    unpaid_resolved_name = case when paid < v_due then r.unpaid_resolved_name end,
    unpaid_resolved_note = case when paid < v_due then r.unpaid_resolved_note end,
    edited_at = now(), edited_by = auth.uid(),
    edited_by_name = (select s.name from staff s where s.id = auth.uid())
  where id = p_id
  returning * into r;
  return r;
end $$;

revoke all on function public.dinner_edit_check_in(uuid, text, int, int, jsonb, int) from public, anon;
grant execute on function public.dinner_edit_check_in(uuid, text, int, int, jsonb, int) to authenticated;
