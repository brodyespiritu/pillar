-- ════════════════════════════════════════════════════════════
-- Staff resetting their own password (user, 2026-10-21: "do self serve
-- password reset. Maybe a unique way of confirming?").
--
-- Confirming takes two things a staff member has: the email that is their
-- username, and the phone on their staff record. A 6-digit code is texted to
-- that phone and entered on the PIN screen's keypad; the right code earns a
-- ticket good for ten minutes, and the ticket sets the new password. All of it
-- runs in the staff-password-reset edge function with the service role.
--
--   staff_reset_codes   one row per code asked for. Only hashes are kept —
--                       never the code or the ticket. Five wrong tries and a
--                       code is spent; an unused one expires in ten minutes.
--
-- Nobody signed in reads or writes this table: RLS is on with no policies,
-- so only Pillar's server (the service role) can. Safe to run twice.
-- ════════════════════════════════════════════════════════════

create table if not exists public.staff_reset_codes (
  id                 uuid primary key default gen_random_uuid(),
  staff_id           uuid not null references public.staff(id) on delete cascade,
  code_hash          text not null,
  expires_at         timestamptz not null,
  attempts           int not null default 0,
  ticket_hash        text,
  ticket_expires_at  timestamptz,
  used_at            timestamptz,
  created_at         timestamptz not null default now()
);
create index if not exists staff_reset_codes_staff on public.staff_reset_codes (staff_id, created_at desc);

alter table public.staff_reset_codes enable row level security;
revoke all on public.staff_reset_codes from anon, authenticated;
