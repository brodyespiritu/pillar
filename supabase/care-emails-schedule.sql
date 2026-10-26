-- ── Care emails: the schedule ──
-- Run once in the Supabase SQL editor, after care-emails.sql and after the
-- care-emails function is deployed.
--
-- Same rhythm as the Cares texts (cares-recap-schedule.sql): pg_cron calls the
-- function on the hour and the half hour, and the function checks the real
-- Columbus wall clock and does nothing unless it is 8:00 or 4:00 (or within two
-- hours after, if that send didn't go). A claim row per slot makes a repeat
-- firing harmless.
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
  perform cron.schedule('care-emails', '0,30 * * * *',
    replace(cmd, '/functions/v1/cares-recap', '/functions/v1/care-emails'));
end $sched$;

-- Check it registered:
--   select jobname, schedule, active from cron.job where jobname = 'care-emails';
