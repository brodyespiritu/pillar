-- ════════════════════════════════════════════════════════════
-- Prayer list lines written by the care AI (user, 2026-10-21: "our system
-- should take the care note and summarize it"). Each one is kept in
-- care_ai_drafts like every other AI write, so it counts toward the month's
-- limit and shows in the record — which needs 'prayer_list' among the kinds.
-- Safe to run twice.
-- ════════════════════════════════════════════════════════════

do $$
declare c text;
begin
  for c in
    select con.conname from pg_constraint con
      join pg_class t on t.oid = con.conrelid
     where t.relname = 'care_ai_drafts' and con.contype = 'c'
       and pg_get_constraintdef(con.oid) ilike '%kind%deacon_alert%'
  loop
    execute format('alter table care_ai_drafts drop constraint %I', c);
  end loop;
end $$;

alter table care_ai_drafts add constraint care_ai_drafts_kind_check
  check (kind in ('deacon_alert', 'deacon_summary', 'staff_digest', 'prayer_list'));
