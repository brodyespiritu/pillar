-- ════════════════════════════════════════════════════════════
-- The kitchen's to-go screen, live (user, 2026-10-22: "it goes to an empty
-- screen and immediately and automatically updates when someone presses to go
-- plate so that the kitchen can see it. We will have two ipads"). Supabase
-- Realtime only reports changes to tables in its publication:
--
--   dinner_checkins   a check-in on the line's iPad shows on the kitchen's
--                     the moment it is made; an undone one drops off
--
-- Row-level security still applies: a change reaches only someone who could
-- read that row anyway (staff). Safe to run twice.
-- ════════════════════════════════════════════════════════════

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'dinner_checkins'
  ) then
    alter publication supabase_realtime add table public.dinner_checkins;
  end if;
end $$;
