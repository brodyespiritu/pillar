-- ════════════════════════════════════════════════════════════
-- Texting workflows (user, 2026-10-20): "If [someone from the directory] has
-- activity in [Cares], then [text] [them] …".
--
-- A workflow is an if/then a staff member builds on the texting page. It
-- never sends by itself: when its "if" happens, Pillar drafts the text and it
-- waits on the Workflow page until someone sends it (or skips it). So there is
-- no trigger or cron here — what is waiting is worked out from the Care List
-- whenever the page is open, and these two tables hold only what people
-- decided.
--
--   sms_workflows       the workflows themselves. `trigger` and `action` are
--                       the sentence's blanks; `enabled_at` is when it was last
--                       switched on — only what happens after that is drafted,
--                       so turning one on never floods the page with the past.
--   sms_workflow_runs   one row per draft somebody sent or skipped, so it is
--                       never offered twice. Holds no care details — the text
--                       itself is in sms_messages like any other.
-- ════════════════════════════════════════════════════════════

create table if not exists sms_workflows (
  id          uuid primary key default gen_random_uuid(),
  owner       uuid references auth.users(id) on delete set null,
  name        text,
  enabled     boolean not null default false,
  enabled_at  timestamptz,
  trigger     jsonb not null default '{}'::jsonb,   -- { source: 'cares', event: 'added' | 'note', who: 'directory' | 'anyone' }
  action      jsonb not null default '{}'::jsonb,   -- { kind: 'text', to: 'person', body: 'template with {name} {first name} {care reason}' }
  created_at  timestamptz default now(),
  updated_at  timestamptz default now()
);

create table if not exists sms_workflow_runs (
  id           uuid primary key default gen_random_uuid(),
  workflow_id  uuid not null references sms_workflows(id) on delete cascade,
  source_id    uuid not null,              -- the care record (or care note) that set it off
  status       text not null,              -- 'sent' | 'skipped'
  decided_by   uuid references auth.users(id) on delete set null,
  created_at   timestamptz default now(),
  unique (workflow_id, source_id)
);

create index if not exists idx_sms_workflow_runs_workflow on sms_workflow_runs(workflow_id);

alter table sms_workflows     enable row level security;
alter table sms_workflow_runs enable row level security;

drop policy if exists "staff read workflows"  on sms_workflows;
drop policy if exists "staff write workflows" on sms_workflows;
drop policy if exists "staff read workflow runs"  on sms_workflow_runs;
drop policy if exists "staff write workflow runs" on sms_workflow_runs;

create policy "staff read workflows"      on sms_workflows     for select using ((select public.is_active_staff()));
create policy "staff write workflows"     on sms_workflows     for all    using ((select public.is_active_staff()));
create policy "staff read workflow runs"  on sms_workflow_runs for select using ((select public.is_active_staff()));
create policy "staff write workflow runs" on sms_workflow_runs for all    using ((select public.is_active_staff()));
