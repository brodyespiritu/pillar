-- Financials (src/pages/financials), for admins (user, 2026-10-22: "create a
-- financials tab on the main menu. When clicked, there are several tabs like
-- 'Giving', 'Dinner', 'Accounts', etc. Similar to Realm Accounting").
--
-- Fund accounting, as Realm does it:
--   fin_funds            the church's funds (General, Building, Missions, Dinner…), each with an opening balance
--   fin_batches          a week's gifts entered together, then closed
--   fin_gifts            one gift: who, how much, which fund, how it was given
--   fin_expenses         money paid out of a fund
--   fin_budget           a year's budget, line by line, income and expense
--   fin_deposits         a trip to the bank: the batches and dinner nights it carried
--   fin_deposit_dinners  which dinner nights' cash and checks went in a deposit
--
-- Dinner money comes from the check-in (supabase/dinner-checkin.sql): what was
-- paid at the table, and prepaid money as it is bought. It counts toward the
-- fund marked is_dinner.
--
-- Every table is admins only, reading and writing. Safe to run again.
-- Run: npx supabase db query -f supabase/financials.sql --linked

create table if not exists fin_funds (
  id              uuid primary key default gen_random_uuid(),
  name            text not null unique check (length(trim(name)) between 1 and 80),
  description     text not null default '',
  opening_balance numeric(12,2) not null default 0,
  is_dinner       boolean not null default false,
  active          boolean not null default true,
  sort            int not null default 0,
  created_at      timestamptz not null default now()
);
-- At most one fund takes the dinner money.
create unique index if not exists fin_funds_one_dinner on fin_funds(is_dinner) where is_dinner;

create table if not exists fin_deposits (
  id         uuid primary key default gen_random_uuid(),
  date       date not null default current_date,
  account    text not null default '',          -- which bank account, as the church names it
  note       text not null default '',
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);

create table if not exists fin_batches (
  id         uuid primary key default gen_random_uuid(),
  date       date not null default current_date,
  name       text not null default '',
  closed     boolean not null default false,
  deposit_id uuid references fin_deposits(id) on delete set null,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists fin_batches_date on fin_batches(date desc);

create table if not exists fin_gifts (
  id           uuid primary key default gen_random_uuid(),
  batch_id     uuid references fin_batches(id) on delete cascade,
  date         date not null,
  member_id    uuid references church_members(id) on delete set null,
  giver_name   text not null default '',          -- kept even if their Directory record goes
  amount       numeric(12,2) not null check (amount > 0 and amount < 10000000),
  fund_id      uuid not null references fin_funds(id) on delete restrict,
  method       text not null check (method in ('cash', 'check', 'card', 'online', 'other')),
  check_number text not null default '',
  note         text not null default '',
  created_by   uuid default auth.uid(),
  created_at   timestamptz not null default now()
);
create index if not exists fin_gifts_date on fin_gifts(date desc);
create index if not exists fin_gifts_member on fin_gifts(member_id, date desc);
create index if not exists fin_gifts_batch on fin_gifts(batch_id);

create table if not exists fin_expenses (
  id           uuid primary key default gen_random_uuid(),
  date         date not null,
  payee        text not null default '',
  amount       numeric(12,2) not null check (amount > 0 and amount < 10000000),
  fund_id      uuid not null references fin_funds(id) on delete restrict,
  category     text not null default '',
  method       text not null check (method in ('check', 'card', 'ach', 'cash', 'other')),
  check_number text not null default '',
  note         text not null default '',
  created_by   uuid default auth.uid(),
  created_at   timestamptz not null default now()
);
create index if not exists fin_expenses_date on fin_expenses(date desc);

create table if not exists fin_budget (
  id      uuid primary key default gen_random_uuid(),
  year    int not null check (year between 2000 and 2100),
  kind    text not null check (kind in ('income', 'expense')),
  name    text not null check (length(trim(name)) between 1 and 80),   -- an expense line matches expenses of this category
  fund_id uuid references fin_funds(id) on delete set null,           -- an income line counts the gifts to this fund
  amount  numeric(12,2) not null default 0 check (amount >= 0),
  sort    int not null default 0,
  unique (year, kind, name)
);

create table if not exists fin_deposit_dinners (
  night      date primary key,                     -- a dinner night is deposited once
  deposit_id uuid not null references fin_deposits(id) on delete cascade,
  cash       numeric(12,2) not null default 0,
  checks     numeric(12,2) not null default 0
);

-- Admins only, everything.
do $$
declare t text;
begin
  foreach t in array array['fin_funds', 'fin_deposits', 'fin_batches', 'fin_gifts', 'fin_expenses', 'fin_budget', 'fin_deposit_dinners'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists "admin financials" on %I', t);
    execute format('create policy "admin financials" on %I for all using ((select public.is_admin())) with check ((select public.is_admin()))', t);
  end loop;
end $$;

-- The funds most churches start with; rename or add more under Accounts.
insert into fin_funds (name, description, is_dinner, sort) values
  ('General Fund', 'Tithes and offerings for the work of the church', false, 0),
  ('Building Fund', 'The building and its upkeep', false, 1),
  ('Missions', 'Missions giving', false, 2),
  ('Wednesday Dinner', 'Dinner money: paid at the table and prepaid', true, 3)
on conflict (name) do nothing;

select 'financials ready' as status;
