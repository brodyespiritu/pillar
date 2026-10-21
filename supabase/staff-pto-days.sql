-- ════════════════════════════════════════════════════════════
-- PTO in the calendar's Staff off (user, 2026-10-21: "have number of PTO days
-- remaining … below that have their total days … calculate that and animate
-- change the number").
--
--   staff.pto_used               whole days only until now, so a half day
--                                (Admin's own approvals add 0.5) could not be
--                                kept. Now it holds quarter days.
--   time_off_requests.pto_days   what an entry took from its person's PTO, so
--                                changing or removing it later gives back the
--                                right amount. Empty for entries from before
--                                this, which took nothing from the calendar.
-- ════════════════════════════════════════════════════════════

alter table staff alter column pto_used type numeric(6,2) using coalesce(pto_used, 0)::numeric;
alter table staff alter column pto_used set default 0;
alter table time_off_requests add column if not exists pto_days numeric(6,2);
