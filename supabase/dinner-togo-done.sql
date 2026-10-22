-- ════════════════════════════════════════════════════════════
-- The kitchen marks a to-go order ready (user, 2026-10-22: "add a double tap
-- to complete a to go plate on to go page"). Kept on the check-in itself, so
-- every screen showing it sees it at once — the table is in Realtime's
-- publication (supabase/dinner-realtime.sql) — and a reload keeps it.
--
--   dinner_checkins.to_go_done_at   when the kitchen marked it ready; null
--                                   while it is still to make
--   dinner_to_go_done(id, done)     marks it, or unmarks it (a second
--                                   double-tap); staff only
--
-- Safe to run twice.
-- ════════════════════════════════════════════════════════════

alter table dinner_checkins add column if not exists to_go_done_at timestamptz;

create or replace function public.dinner_to_go_done(p_id uuid, p_done boolean)
returns timestamptz language plpgsql security definer set search_path = public as $$
declare done_at timestamptz;
begin
  if not public.is_active_staff() then raise exception 'Only staff can mark plates ready'; end if;
  update dinner_checkins
     set to_go_done_at = case when p_done then coalesce(to_go_done_at, now()) end
   where id = p_id and to_go > 0
  returning to_go_done_at into done_at;
  return done_at;
end $$;

revoke all on function public.dinner_to_go_done(uuid, boolean) from public, anon;
grant execute on function public.dinner_to_go_done(uuid, boolean) to authenticated;
