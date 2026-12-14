-- Remembers WHEN a car was marked sold, so the website can keep a sold car on
-- display for 3 days ("SOLD" tag) and then take it off the public list.
-- Run once in the Supabase SQL Editor. Safe to run again.

alter table public.cars add column if not exists sold_at timestamptz;

-- Cars already sold: use the last time they were touched as the sold date.
update public.cars set sold_at = coalesce(updated_at, now()) where sold and sold_at is null;

create or replace function public.set_sold_at() returns trigger
language plpgsql as $$
begin
  if new.sold and not coalesce(old.sold, false) then
    new.sold_at := now();
  elsif not new.sold then
    new.sold_at := null;
  end if;
  return new;
end $$;

drop trigger if exists cars_set_sold_at on public.cars;
create trigger cars_set_sold_at before update on public.cars
  for each row execute function public.set_sold_at();
