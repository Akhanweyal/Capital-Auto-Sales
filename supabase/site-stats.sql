-- Private website statistics: who is looking (anonymous), which cars, and call/text taps.
-- No names, IP addresses or other personal details are stored, only a random id per device.
-- Run once in the Supabase SQL Editor. Safe to run again.

create table if not exists public.site_events (
  id         bigint generated always as identity primary key,
  kind       text not null check (kind in ('site', 'car', 'call', 'text')),
  car_id     uuid references public.cars (id) on delete cascade,
  visitor    text not null check (length(visitor) between 8 and 40),
  day        date not null default ((now() at time zone 'America/New_York')::date),
  created_at timestamptz not null default now()
);

-- One device counts once per day per car (refreshing doesn't inflate the numbers).
create unique index if not exists site_events_once
  on public.site_events (visitor, kind, (coalesce(car_id, '00000000-0000-0000-0000-000000000000'::uuid)), day);
create index if not exists site_events_day_idx on public.site_events (day);

alter table public.site_events enable row level security;
drop policy if exists "anyone records a visit" on public.site_events;
create policy "anyone records a visit" on public.site_events for insert to anon, authenticated
  with check (day = (now() at time zone 'America/New_York')::date);
drop policy if exists "staff read visits" on public.site_events;
create policy "staff read visits" on public.site_events for select to authenticated
  using (public.is_staff());

create or replace function public.site_stats()
returns jsonb
language sql
stable
security invoker
as $$
  with t as (select (now() at time zone 'America/New_York')::date as today)
  select jsonb_build_object(
    'today', (select count(distinct visitor) from public.site_events, t where day = t.today),
    'week',  (select count(distinct visitor) from public.site_events, t where day > t.today - 7),
    'month', (select count(distinct visitor) from public.site_events, t where day > t.today - 30),
    'calls', (select count(*) from public.site_events, t where kind = 'call' and day > t.today - 30),
    'texts', (select count(*) from public.site_events, t where kind = 'text' and day > t.today - 30),
    'cars',  (
      select coalesce(jsonb_object_agg(car_id, stats), '{}'::jsonb) from (
        select car_id, jsonb_build_object(
          'views',    count(*) filter (where kind = 'car'),
          'week',     count(*) filter (where kind = 'car' and day > t.today - 7),
          'contacts', count(*) filter (where kind in ('call', 'text'))
        ) as stats
        from public.site_events, t
        where car_id is not null
        group by car_id
      ) per_car
    )
  )
$$;
