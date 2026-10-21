-- ════════════════════════════════════════════════════════════
-- The Texting page, live (user, 2026-10-21: "make sure it updates in real
-- time"). Supabase Realtime only reports changes to tables in its
-- publication, and the texting tables were not in it:
--
--   sms_messages   every text in and out — a reply lands in its
--                  conversation and the Recents the moment it arrives
--   sms_library    the messages sent, which the Recents are made from
--
-- Row-level security still applies: a change reaches only someone who could
-- read that row anyway. Safe to run twice.
-- ════════════════════════════════════════════════════════════

do $$
declare t text;
begin
  foreach t in array array['sms_messages', 'sms_library'] loop
    if not exists (
      select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
