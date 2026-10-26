-- ── Care emails: the schedule ──
-- Run once in the Supabase SQL editor, after care-emails.sql and after the
-- care-emails function is deployed.
--
-- Every minute, so a care update reaches the Care Team soon after it settles
-- (user, 2026-10-26: "make sure the care emails are sent out as updates actively
-- happen ... Only care TEXTS should be 8AM and 4PM"). Each run emails what
-- changed since the last email, once the Care List has been quiet for ten minutes; a run with
-- nothing new does nothing. The texts keep their own 8:00 / 4:00 schedule.
--
-- It authenticates with the same CARES_CRON_SECRET, taken from the Cares job's
-- own call, so no secret is pasted here. Set up cares-recap-schedule.sql first.

do $sched$
declare cmd text;
begin
  select command into cmd from cron.job where jobname = 'cares-alerts';
  if cmd is null or position('/functions/v1/cares-recap' in cmd) = 0 then
    raise exception 'The Cares schedule (cares-alerts) is not set up. Run cares-recap-schedule.sql first.';
  end if;
  perform cron.unschedule('care-emails') where exists
    (select 1 from cron.job where jobname = 'care-emails');
  perform cron.schedule('care-emails', '* * * * *',
    replace(cmd, '/functions/v1/cares-recap', '/functions/v1/care-emails'));
end $sched$;

-- Check it registered:
--   select jobname, schedule, active from cron.job where jobname = 'care-emails';
