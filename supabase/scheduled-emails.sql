-- ════════════════════════════════════════════════════════════
-- Scheduled emails — the prayer list, sent later (user, 2026-10-26: "Allow
-- option for user to schedule the email. Add a circle with a clock next to the
-- send button. User should be able to schedule a date and time for the email to
-- go out").
--
--   scheduled_emails   one row per email scheduled: the email exactly as it
--                      was shown when scheduled (subject, text, HTML), the
--                      email group it goes to, when, and who scheduled it.
--                      The group is read when it goes, one email to each
--                      person on it, so nobody sees the rest of the list.
--
-- Sent by supabase/functions/send-scheduled-emails, called every minute by the
-- schedule at the bottom (it borrows the Cares job's call and secret, as the
-- care emails do, so no secret is pasted here; run cares-recap-schedule.sql
-- first). Deploy that function before running this. Safe to run twice.
-- ════════════════════════════════════════════════════════════

create table if not exists scheduled_emails (
  id           uuid primary key default gen_random_uuid(),
  kind         text not null default 'prayer_list' check (kind in ('prayer_list')),
  send_at      timestamptz not null,
  group_name   text not null check (length(group_name) between 1 and 60),
  subject      text not null check (length(subject) between 1 and 300),
  text_body    text not null,
  html_body    text not null,
  reply_to     text,
  sender_name  text,
  status       text not null default 'scheduled'
               check (status in ('scheduled', 'sending', 'sent', 'failed', 'cancelled')),
  sent_count   integer,
  failed_count integer,
  note         text,
  created_by   uuid default auth.uid() references auth.users(id) on delete set null,
  created_at   timestamptz not null default now(),
  sent_at      timestamptz
);
create index if not exists scheduled_emails_due on scheduled_emails (send_at) where status = 'scheduled';

alter table scheduled_emails enable row level security;

-- Staff see what is scheduled. Scheduling and cancelling are for whoever may email the prayer list:
-- an admin, or staff an admin gave "Email the prayer list" (can_send_care_updates, care-emails.sql).
-- A new one is theirs, scheduled, and not in the past; a change can only cancel one still waiting.
-- Sending is the function's, with the service role.
drop policy if exists "staff read scheduled emails"     on scheduled_emails;
drop policy if exists "senders schedule emails"         on scheduled_emails;
drop policy if exists "senders cancel scheduled emails" on scheduled_emails;
create policy "staff read scheduled emails" on scheduled_emails for select
  using ((select public.is_active_staff()));
create policy "senders schedule emails" on scheduled_emails for insert
  with check ((select public.can_send_care_updates()) and created_by = auth.uid()
              and status = 'scheduled' and send_at > now() - interval '5 minutes');
create policy "senders cancel scheduled emails" on scheduled_emails for update
  using ((select public.can_send_care_updates()) and status = 'scheduled')
  with check ((select public.can_send_care_updates()) and status = 'cancelled');

-- Every minute: anything due goes out.
do $sched$
declare cmd text;
begin
  select command into cmd from cron.job where jobname = 'cares-alerts';
  if cmd is null or position('/functions/v1/cares-recap' in cmd) = 0 then
    raise exception 'The Cares schedule (cares-alerts) is not set up. Run cares-recap-schedule.sql first.';
  end if;
  perform cron.unschedule('scheduled-emails') where exists
    (select 1 from cron.job where jobname = 'scheduled-emails');
  perform cron.schedule('scheduled-emails', '* * * * *',
    replace(cmd, '/functions/v1/cares-recap', '/functions/v1/send-scheduled-emails'));
end $sched$;

-- What is waiting, and what went:
--   select send_at, group_name, status, sent_count, failed_count, note from scheduled_emails order by send_at desc limit 20;
