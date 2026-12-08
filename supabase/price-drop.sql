-- Price drops: remembers the car's previous price so the site can show
-- "Price drop" with the old price crossed out. Paste into Supabase -> SQL Editor -> Run.
-- Safe to run more than once.
alter table public.cars add column if not exists was_price numeric not null default 0;
