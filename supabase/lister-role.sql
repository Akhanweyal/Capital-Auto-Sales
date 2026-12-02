-- ============================================================
-- Lister role — a login that can ADD new cars and nothing else.
-- Paste into Supabase -> SQL Editor -> Run. Safe to run more than once.
-- Run supabase/mechanic-role.sql first (it creates is_staff()).
--
-- A lister can:   add a new car (always saved as a draft, never published or
--                 marked sold), upload photos for it, and look at the car list.
-- A lister cannot: edit or delete any car, or see/touch sales, customers'
--                 requests, costs, documents, test drives, repair shops, or
--                 the Team screen (roles). Only the admin changes roles.
--
-- Enforced by the database (row level security), not just by hiding buttons.
-- ============================================================

create or replace function public.is_lister()
returns boolean
language sql
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles where id = auth.uid() and role = 'lister'
  );
$$;

-- Look at the car list (read only).
drop policy if exists "lister reads cars" on public.cars;
create policy "lister reads cars" on public.cars for select to authenticated
  using (public.is_lister());

-- Add a car — only as a draft, never published or sold. No update, no delete.
drop policy if exists "lister adds cars" on public.cars;
create policy "lister adds cars" on public.cars for insert to authenticated
  with check (public.is_lister() and published = false and sold = false);

-- Upload photos for the new car (add only — cannot replace or delete files).
drop policy if exists "lister uploads car photos" on storage.objects;
create policy "lister uploads car photos" on storage.objects for insert to authenticated
  with check (bucket_id = 'car-photos' and public.is_lister());
