-- ════════════════════════════════════════════════════════════
-- Resolving what someone left unpaid at dinner (user, 2026-10-28: "If user
-- clicks on account with unpaid balance, there should be the ability to
-- 'Resolve' the unpaid balance with a description needed").
--
-- Kept on the check-in itself: when, by whom, and what happened. A resolved
-- balance no longer counts as unpaid on Financials > Dinner. The money taken
-- is unchanged: resolving says what happened, it does not record a payment.
--
--   dinner_resolve_unpaid(id, note)   admins only; the note is required
--   dinner_reopen_unpaid(id)          puts it back as unpaid; admins only
--
-- Safe to run twice.
-- ════════════════════════════════════════════════════════════

alter table dinner_checkins add column if not exists unpaid_resolved_at   timestamptz;
alter table dinner_checkins add column if not exists unpaid_resolved_by   uuid references auth.users(id) on delete set null;
alter table dinner_checkins add column if not exists unpaid_resolved_name text;
alter table dinner_checkins add column if not exists unpaid_resolved_note text;

create or replace function public.dinner_resolve_unpaid(p_id uuid, p_note text)
returns timestamptz language plpgsql security definer set search_path = public as $$
declare
  r dinner_checkins;
  paid numeric;
  said text := btrim(coalesce(p_note, ''));
begin
  if not public.is_admin() then raise exception 'Only an admin can resolve an unpaid balance'; end if;
  if length(said) < 3 then raise exception 'Say what happened'; end if;
  select * into r from dinner_checkins where id = p_id for update;
  if not found then raise exception 'That check-in is no longer there'; end if;
  select coalesce(sum((p ->> 'amount')::numeric), 0) into paid from jsonb_array_elements(r.payments) p;
  if r.due <= paid then raise exception 'Nothing is unpaid on this check-in'; end if;
  update dinner_checkins
     set unpaid_resolved_at = now(), unpaid_resolved_by = auth.uid(),
         unpaid_resolved_name = (select s.name from staff s where s.id = auth.uid()),
         unpaid_resolved_note = left(said, 300)
   where id = p_id;
  return now();
end $$;

create or replace function public.dinner_reopen_unpaid(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Only an admin can reopen an unpaid balance'; end if;
  update dinner_checkins
     set unpaid_resolved_at = null, unpaid_resolved_by = null, unpaid_resolved_name = null, unpaid_resolved_note = null
   where id = p_id;
end $$;

revoke all on function public.dinner_resolve_unpaid(uuid, text) from public, anon;
revoke all on function public.dinner_reopen_unpaid(uuid) from public, anon;
grant execute on function public.dinner_resolve_unpaid(uuid, text) to authenticated;
grant execute on function public.dinner_reopen_unpaid(uuid) to authenticated;
