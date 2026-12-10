-- Partner / friend deals. Paste into Supabase -> SQL Editor -> Run. Safe to run more than once.
-- Remembers who owns each car and how its profit is split, and the people list (private, staff only).
alter table public.car_costs add column if not exists deal jsonb;

create table if not exists public.deal_people (
  name    text primary key,
  pct     numeric not null default 35,       -- dealer's % of the profit when this person owns a car
  sharer  boolean not null default false     -- shares equally in profit on dealership-owned cars
);
alter table public.deal_people enable row level security;
drop policy if exists "dealer manages deal people" on public.deal_people;
create policy "dealer manages deal people" on public.deal_people for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
