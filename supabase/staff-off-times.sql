-- ============================================================
--  PILLAR · STAFF OFF ON THE CALENDAR
--  Run this in Supabase → SQL Editor (safe to run again)
-- ============================================================
--
-- The calendar's "Staff off" button records when a staff member is away, and
-- the week view says so at the foot of each day ("Brody off"). It writes to
-- the time-off table the Admin page already keeps, as an approved entry, so
-- Admin → Time Off lists it with everything else.
--
-- Part of a day needs a start and an end time; the table only knew whole and
-- half days. Nothing else changes: who may read and write these rows is still
-- decided by admin-schema.sql (any active staff member).

alter table public.time_off_requests
  add column if not exists start_time time,
  add column if not exists end_time   time;
