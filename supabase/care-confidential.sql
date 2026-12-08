-- ============================================================
--  PILLAR · CONFIDENTIAL CARE RECORDS
--  Run this in Supabase → SQL Editor
-- ============================================================
--
-- Add / Edit Care Member ends with a Confidential switch (user, 2026-12-08:
-- "add a last step to toggle whether this is confidential or not").
-- Someone marked confidential is left off the Prayer List, and no deacon is
-- told about them. The care team and staff still see them.
--
-- Until this has run, care records still save; only one marked confidential
-- can't be.
--
-- Safe to run again.

alter table public.care_members
  add column if not exists confidential boolean not null default false;

notify pgrst, 'reload schema';
