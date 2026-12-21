-- ============================================================
-- Capital Auto Sales — database setup
-- Paste this whole file into Supabase -> SQL Editor -> Run.
-- Safe to run once on a brand new project.
-- ============================================================

-- ---------- team roles: admin (you) vs partner (everyone else) ----------
-- Partners get the exact same data access as admin everywhere else in this
-- file (cars, sales, documents, test drives, costs all stay "any
-- authenticated user" on purpose) — the only thing gated by role is this
-- table itself, i.e. who can see/change who's admin vs partner.
create table if not exists public.profiles (
  id         uuid primary key references auth.users (id) on delete cascade,
  email      text        default '',
  role       text        not null default 'partner', -- 'admin' | 'partner'
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

-- security definer so this can read public.profiles without re-triggering
-- RLS on itself (a policy that queries profiles from inside a profiles
-- policy would recurse) — the standard Supabase pattern for a role check.
create or replace function public.is_admin()
returns boolean
language sql
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles where id = auth.uid() and role = 'admin'
  );
$$;

-- New sign-ups default to 'partner'. You promote yourself to 'admin' with
-- the one-time backfill below (run once, right after this creates the
-- table — see the UPDATE statement a few lines down).
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, role)
  values (new.id, new.email, 'partner')
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- One-time backfill for accounts that already existed before this table
-- did — today that's just you, so this makes you 'admin'. Any partner you
-- add after this point gets 'partner' automatically via the trigger above.
insert into public.profiles (id, email, role)
select id, email, 'admin' from auth.users
on conflict (id) do nothing;

drop policy if exists "anyone reads profiles" on public.profiles;
drop policy if exists "admin updates profiles" on public.profiles;
create policy "anyone reads profiles"
  on public.profiles for select
  to authenticated
  using (true);
create policy "admin updates profiles"
  on public.profiles for update
  to authenticated
  using (is_admin()) with check (is_admin());

-- ---------- inventory ----------
create table if not exists public.cars (
  id          uuid primary key default gen_random_uuid(),
  year        int          not null,
  make        text         not null,
  model       text         not null,
  trim        text         default '',
  price       numeric      not null default 0,
  mileage     int          not null default 0,
  condition   text         not null default 'Good',
  description text         default '',
  vin         text         default '',
  published   boolean      not null default false,
  sold        boolean      not null default false,
  pending     boolean      not null default false,
  featured    boolean      not null default false,
  cover_url   text         default '',
  photos      jsonb        not null default '[]'::jsonb,
  created_at  timestamptz  not null default now()
);

-- ---------- customer requests ----------
create table if not exists public.leads (
  id         uuid primary key default gen_random_uuid(),
  name       text        not null,
  phone      text        not null,
  note       text        default '',
  car_id     uuid        references public.cars (id) on delete set null,
  car_label  text        default '',
  price      numeric     default 0,
  handled    boolean     not null default false,
  created_at timestamptz not null default now()
);

-- ---------- what each car cost you (never public) ----------
create table if not exists public.car_costs (
  car_id     uuid        primary key references public.cars (id) on delete cascade,
  cost       numeric     not null default 0,
  expenses   jsonb       not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);

-- ---------- buyer's orders / sales records (never public) ----------
create table if not exists public.sales (
  id           uuid primary key default gen_random_uuid(),
  car_id       uuid references public.cars (id) on delete set null,
  sale_date    date        not null default current_date,
  stock_number text        default '',

  vehicle       jsonb not null default '{}'::jsonb,
  buyer         jsonb not null default '{}'::jsonb,
  co_buyer_name text  default '',
  trade_in      jsonb not null default '{}'::jsonb,
  insurance     jsonb not null default '{}'::jsonb,
  lien_holder   jsonb not null default '{}'::jsonb,
  remarks       text  default '',
  salesperson   text  default '',

  vehicle_price         numeric not null default 0,
  processing_fee        numeric not null default 0,
  gross_trade_allowance numeric not null default 0,
  trade_payoff          numeric not null default 0,
  sales_tax             numeric not null default 0,
  license_fee           numeric not null default 0,
  title_fee             numeric not null default 0,
  registration_fee      numeric not null default 0,
  highway_use_fee       numeric not null default 0,
  dealer_biz_tax        numeric not null default 0,
  online_filing_fee     numeric not null default 0,
  other_charges         jsonb   not null default '[]'::jsonb,
  deposit               numeric not null default 0,
  down_payment          numeric not null default 0,
  payment_type          text    not null default 'cash',

  car_cost     numeric not null default 0,
  car_expenses jsonb   not null default '[]'::jsonb,

  finalized  boolean     not null default false,
  created_at timestamptz not null default now()
);

-- ---------- lifecycle stage + warranty disclosure + inspection, added to
-- the already-existing cars/sales tables. Uses ALTER ... ADD COLUMN IF NOT
-- EXISTS rather than the CREATE TABLE blocks above, since those only run on
-- a brand-new table and this dealer's cars/sales tables already exist.
--
-- stage tracks the pre-listing workflow (buy -> recon -> ready -> listed);
-- published/pending/sold keep driving "is this for sale / sold" exactly as
-- they already did, nothing about that changes.
alter table public.cars add column if not exists stage text not null default 'intake';
-- 'intake' | 'recon' | 'ready' | 'listed' (kept in sync with published) | 'sold' (kept in sync)

-- Virginia law requires every vehicle be safety-inspected between intake and
-- retail sale, with a written disclosure to the buyer if it wasn't. This is
-- what gates a car out of 'recon' into 'ready'.
alter table public.cars add column if not exists safety_inspected      boolean not null default false;
alter table public.cars add column if not exists safety_inspected_date date;

-- Warranty terms disclosed while the car is listed (what the printed Buyer's
-- Guide on the vehicle says) — copied onto the sale record at time of sale
-- so historical sales keep the terms that actually applied, even if the
-- car's own listing terms are later changed for the next buyer.
alter table public.cars add column if not exists warranty_type        text    not null default 'as_is';
-- 'as_is' | 'dealer_full' | 'dealer_limited' | 'implied_only'
alter table public.cars add column if not exists warranty_systems     text    default '';
alter table public.cars add column if not exists warranty_duration    text    default '';
alter table public.cars add column if not exists warranty_pct_labor   numeric default 0;
alter table public.cars add column if not exists warranty_pct_parts   numeric default 0;

alter table public.sales add column if not exists warranty_type              text    not null default 'as_is';
alter table public.sales add column if not exists warranty_systems           text    default '';
alter table public.sales add column if not exists warranty_duration         text    default '';
alter table public.sales add column if not exists warranty_pct_labor        numeric default 0;
alter table public.sales add column if not exists warranty_pct_parts        numeric default 0;
-- MVDB-44 (rev. 2012) lists this as a required line item, from when VA let
-- a driver pay $500 at registration instead of carrying insurance. That
-- option was repealed effective July 1, 2024 — insurance is now mandatory,
-- so this no longer applies to a normal sale. Column kept (always 0, no
-- longer shown in the UI or printed order) rather than dropped, in case a
-- historical record ever needs it.
alter table public.sales add column if not exists uninsured_motor_vehicle_fee numeric not null default 0;
-- Code of Virginia requires the Buyer's Guide be signed/dated by the buyer
-- and incorporated into the buyer's order — this tracks that the signed
-- paper copy has actually been collected, not just printed.
alter table public.sales add column if not exists buyers_guide_signed       boolean not null default false;
-- Cross-checked against a real VIADA buyer's order (VIA 7B REV. 7/13) —
-- these two line items (accessories priced separately from base price, and
-- a service contract with its own line and tax) were the only settlement
-- figures missing. Everything else on that reference form (vehicle/trade/
-- insurance detail fields) lives in the vehicle/trade_in/insurance jsonb
-- columns already, so no migration needed for those.
alter table public.sales add column if not exists accessories              numeric not null default 0;
alter table public.sales add column if not exists service_contract_amount  numeric not null default 0;

-- ---------- dealer-tag test drive log: who drove which vehicle, under which
-- dealer plate, and when — a record for each vehicle in case of an accident
-- or liability question while out on dealer tags. Unlike documents, a
-- correction (fixing a mistyped license number, logging the return time) is
-- a normal thing to need here, so update is allowed; delete still isn't.
--
-- Modeled on DMV form DSD 27 ("Permission for Use of Dealer's License
-- Plates"), which is only required when the CUSTOMER (or another
-- non-employee) is the one operating the vehicle on dealer plates, not when
-- a salesperson is driving with the customer along for the ride — that's
-- covered by the dealer's own general inventory-use authorization, no
-- per-trip form needed. DSD 27 itself asks for name/address/contact info
-- and which of its three operator categories applies, not a license number
-- or insurance proof, so this mirrors that rather than inventing fields the
-- real form doesn't have. DMV requires the dealer's copy be kept 5 years.
create table if not exists public.test_drives (
  id              uuid primary key default gen_random_uuid(),
  car_id          uuid references public.cars (id) on delete set null,
  vin             text        default '',
  vehicle         text        default '',
  -- 'prospective_purchaser' | 'dealer_authorized_individual' (both need a
  -- DSD 27) | 'salesperson_driving' (customer's a passenger, no DSD 27)
  operator_type   text        not null default 'prospective_purchaser',
  driver_name     text        not null default '',
  driver_address  text        default '',
  driver_city     text        default '',
  driver_state    text        default 'VA',
  driver_zip      text        default '',
  driver_phone    text        default '',
  driver_email    text        default '',
  -- Kept as optional extras for the dealer's own records, even though
  -- they're not fields on the official DSD 27.
  driver_license  text        default '',
  driver_license_state text   default 'VA',
  buyer_name      text        default '',
  dealer_tag      text        default '',
  salesperson     text        default '',
  notes           text        default '',
  out_at          timestamptz not null default now(),
  -- Plate authorization expiry per DSD 27: up to 24 hours for a dealer
  -- authorized individual, up to 5 days for a prospective purchaser. Null
  -- for salesperson_driving, since no DSD 27 applies.
  expires_at      timestamptz,
  in_at           timestamptz,
  created_at      timestamptz not null default now()
);

alter table public.test_drives add column if not exists operator_type text not null default 'prospective_purchaser';
alter table public.test_drives add column if not exists driver_address text default '';
alter table public.test_drives add column if not exists driver_city    text default '';
alter table public.test_drives add column if not exists driver_state   text default 'VA';
alter table public.test_drives add column if not exists driver_zip     text default '';
alter table public.test_drives add column if not exists driver_email   text default '';
alter table public.test_drives add column if not exists expires_at     timestamptz;

create index if not exists test_drives_car_id_idx on public.test_drives (car_id);

alter table public.test_drives enable row level security;

drop policy if exists "dealer reads test drives" on public.test_drives;
drop policy if exists "dealer logs test drives" on public.test_drives;
drop policy if exists "dealer updates test drives" on public.test_drives;
create policy "dealer reads test drives"
  on public.test_drives for select
  to authenticated
  using (true);
create policy "dealer logs test drives"
  on public.test_drives for insert
  to authenticated
  with check (true);
create policy "dealer updates test drives"
  on public.test_drives for update
  to authenticated
  using (true) with check (true);

-- ---------- compliance documents: bill of sale, title, repair receipts,
-- buyer's orders, condition reports — whatever a dealer-board inquiry might
-- ask for. car_id/sale_id are "on delete set null" (not cascade) and vin/
-- vehicle are captured at upload time, so a record stays identifiable and
-- retrievable even if the car listing itself is later deleted.
create table if not exists public.documents (
  id          uuid primary key default gen_random_uuid(),
  car_id      uuid references public.cars (id) on delete set null,
  sale_id     uuid references public.sales (id) on delete set null,
  category    text        not null default 'other', -- 'intake' | 'repair' | 'sale' | 'other'
  label       text        default '',
  vin         text        default '',
  vehicle     text        default '',
  file_name   text        default '',
  path        text        not null,
  uploaded_by text        default '',
  created_at  timestamptz not null default now()
);

create index if not exists documents_car_id_idx   on public.documents (car_id);
create index if not exists documents_sale_id_idx  on public.documents (sale_id);
create index if not exists documents_category_idx on public.documents (category);
create index if not exists documents_vin_idx      on public.documents (vin);

alter table public.cars       enable row level security;
alter table public.leads      enable row level security;
alter table public.car_costs  enable row level security;
alter table public.sales      enable row level security;
alter table public.documents  enable row level security;

-- ---------- who can do what ----------
-- Anyone (a visitor) can read cars you have published.
drop policy if exists "public reads published cars" on public.cars;
create policy "public reads published cars"
  on public.cars for select
  to anon
  using (published = true);

-- You, signed in, can read and change everything.
drop policy if exists "dealer manages cars" on public.cars;
create policy "dealer manages cars"
  on public.cars for all
  to authenticated
  using (true) with check (true);

-- Anyone can send you a request, but only you can read them.
drop policy if exists "public creates leads" on public.leads;
create policy "public creates leads"
  on public.leads for insert
  to anon
  with check (true);

drop policy if exists "dealer manages leads" on public.leads;
create policy "dealer manages leads"
  on public.leads for all
  to authenticated
  using (true) with check (true);

-- Only you can ever see what a car cost you or read a sale record —
-- no policy at all for anon means the public API always gets nothing back.
drop policy if exists "dealer manages car costs" on public.car_costs;
create policy "dealer manages car costs"
  on public.car_costs for all
  to authenticated
  using (true) with check (true);

drop policy if exists "dealer manages sales" on public.sales;
create policy "dealer manages sales"
  on public.sales for all
  to authenticated
  using (true) with check (true);

-- Compliance documents are never public — same "no anon policy at all" rule
-- as car_costs/sales above. Deliberately no DELETE policy at all (and no
-- UPDATE either, so a row can't be edited after the fact): once a document
-- is on file, it stays on file for a dealer-board inquiry. Insert/select
-- only.
drop policy if exists "dealer manages documents" on public.documents;
drop policy if exists "dealer reads documents" on public.documents;
drop policy if exists "dealer adds documents" on public.documents;
create policy "dealer reads documents"
  on public.documents for select
  to authenticated
  using (true);
create policy "dealer adds documents"
  on public.documents for insert
  to authenticated
  with check (true);

-- ---------- photo storage ----------
insert into storage.buckets (id, name, public)
values ('car-photos', 'car-photos', true)
on conflict (id) do nothing;

drop policy if exists "public views car photos" on storage.objects;
create policy "public views car photos"
  on storage.objects for select
  to anon
  using (bucket_id = 'car-photos');

drop policy if exists "dealer uploads car photos" on storage.objects;
create policy "dealer uploads car photos"
  on storage.objects for all
  to authenticated
  using (bucket_id = 'car-photos') with check (bucket_id = 'car-photos');

-- ---------- compliance document storage (private — unlike car-photos, this
-- bucket is never public; documents can hold buyer names, signatures, and
-- other info that has no business being world-readable) ----------
insert into storage.buckets (id, name, public)
values ('car-documents', 'car-documents', false)
on conflict (id) do nothing;

-- Same immutability rule as the documents table: select/insert only, no
-- delete or overwrite once a file is uploaded.
drop policy if exists "dealer manages document storage" on storage.objects;
drop policy if exists "dealer reads document storage" on storage.objects;
drop policy if exists "dealer adds document storage" on storage.objects;
create policy "dealer reads document storage"
  on storage.objects for select
  to authenticated
  using (bucket_id = 'car-documents');
create policy "dealer adds document storage"
  on storage.objects for insert
  to authenticated
  with check (bucket_id = 'car-documents');

-- ---------- "last updated by / at" + live sync across users ----------
-- Set server-side from the authenticated session, not whatever the client
-- sends — this trigger overwrites updated_by/updated_at unconditionally on
-- every UPDATE, so it can't be spoofed by a buggy or malicious client.
alter table public.cars  add column if not exists updated_at timestamptz not null default now();
alter table public.cars  add column if not exists updated_by text        default '';
alter table public.sales add column if not exists updated_at timestamptz not null default now();
alter table public.sales add column if not exists updated_by text        default '';

create or replace function public.stamp_updated_by()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  new.updated_at := now();
  new.updated_by := coalesce((select email from public.profiles where id = auth.uid()), '');
  return new;
end;
$$;

drop trigger if exists cars_stamp_updated on public.cars;
-- INSERT as well as UPDATE: a car that is added and never edited still needs
-- to show who added it.
create trigger cars_stamp_updated
  before insert or update on public.cars
  for each row execute function public.stamp_updated_by();

drop trigger if exists sales_stamp_updated on public.sales;
create trigger sales_stamp_updated
  before insert or update on public.sales
  for each row execute function public.stamp_updated_by();

-- Realtime: push live INSERT/UPDATE/DELETE on cars and sales to every
-- connected admin/partner session, so two people working inventory at the
-- same time see each other's changes without refreshing. Wrapped in a
-- not-already-a-member check since "alter publication ... add table" has
-- no built-in "if not exists" and errors on a second run otherwise.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'cars'
  ) then
    alter publication supabase_realtime add table public.cars;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'sales'
  ) then
    alter publication supabase_realtime add table public.sales;
  end if;
end $$;


-- ---------- vehicle color (shown on the car's page, carried onto the buyer's
-- order). The app still saves cars if this hasn't been run yet — it just
-- can't keep the color until it has.
alter table public.cars add column if not exists color text default '';

-- ---------- records that must be kept ----------
-- Va. Code § 46.2-1529: dealer records — sales, purchases, titles, odometer
-- statements, inspections — are preserved for five years. The site hides the
-- Delete button for these, and this makes the database itself refuse: a
-- finalized sale (the buyer's order) and a sold car can't be deleted, even
-- by a mistaken click or a script. (Documents and the test-drive log already
-- have no delete.) To remove one for a real reason, e.g. a test entry, do it
-- deliberately in the Supabase table editor after turning the trigger off.
create or replace function public.protect_kept_records()
returns trigger
language plpgsql
as $$
begin
  if tg_table_name = 'sales' and old.finalized then
    raise exception 'A finalized sale must be kept for 5 years (Va. Code 46.2-1529) and cannot be deleted.';
  end if;
  if tg_table_name = 'cars' and old.sold then
    raise exception 'A sold car must be kept for 5 years (Va. Code 46.2-1529) and cannot be deleted.';
  end if;
  return old;
end;
$$;

drop trigger if exists sales_protect_kept on public.sales;
create trigger sales_protect_kept
  before delete on public.sales
  for each row execute function public.protect_kept_records();

drop trigger if exists cars_protect_kept on public.cars;
create trigger cars_protect_kept
  before delete on public.cars
  for each row execute function public.protect_kept_records();


-- ---------- repair shops: work tickets, shop money in/out, shop setup ----------
-- Dealer-inventory tickets point at a car (car_id) so the real recon cost can
-- follow that car into its sale profit. Outside-customer tickets are income.
-- Never public: no anon policy at all.
create table if not exists public.shop_tickets (
  id             uuid primary key default gen_random_uuid(),
  num            text        not null,
  ticket_date    date        not null default current_date,
  shop           text        not null,
  source         text        not null default 'outside',  -- 'dealer' | 'outside'
  status         text        not null default 'open',
  car_id         uuid        references public.cars (id) on delete set null,
  customer_name  text        default '',
  customer_phone text        default '',
  vehicle        jsonb       not null default '{}'::jsonb,
  concern        text        default '',
  services       jsonb       not null default '[]'::jsonb,
  tech           text        default '',
  lines          jsonb       not null default '[]'::jsonb,
  tax_rate       numeric     not null default 0,
  paid_amount    numeric     not null default 0,
  paid_method    text        default '',
  notes          text        default '',
  closed_at      timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  updated_by     text        default ''
);
create table if not exists public.shop_ledger (
  id         uuid primary key default gen_random_uuid(),
  kind       text        not null default 'expense',     -- 'expense' | 'income'
  entry_date date        not null default current_date,
  shop       text        not null,
  category   text        default '',
  amount     numeric     not null default 0,
  method     text        default '',
  vendor     text        default '',
  note       text        default '',
  created_at timestamptz not null default now()
);
create table if not exists public.shop_settings (
  id   text  primary key,
  data jsonb not null default '{}'::jsonb
);

alter table public.shop_tickets  enable row level security;
alter table public.shop_ledger   enable row level security;
alter table public.shop_settings enable row level security;

drop policy if exists "dealer manages shop tickets" on public.shop_tickets;
create policy "dealer manages shop tickets" on public.shop_tickets for all to authenticated using (true) with check (true);
drop policy if exists "dealer manages shop ledger" on public.shop_ledger;
create policy "dealer manages shop ledger" on public.shop_ledger for all to authenticated using (true) with check (true);
drop policy if exists "dealer manages shop settings" on public.shop_settings;
create policy "dealer manages shop settings" on public.shop_settings for all to authenticated using (true) with check (true);

drop trigger if exists shop_tickets_stamp_updated on public.shop_tickets;
create trigger shop_tickets_stamp_updated
  before insert or update on public.shop_tickets
  for each row execute function public.stamp_updated_by();

-- A closed repair ticket is a service record — keep it (mark it Void instead).
create or replace function public.protect_kept_records()
returns trigger
language plpgsql
as $$
begin
  if tg_table_name = 'sales' then
    if (to_jsonb(old) ->> 'finalized') = 'true' then
      raise exception 'A finalized sale must be kept for 5 years (Va. Code 46.2-1529) and cannot be deleted.';
    end if;
  elsif tg_table_name = 'cars' then
    if (to_jsonb(old) ->> 'sold') = 'true' then
      raise exception 'A sold car must be kept for 5 years (Va. Code 46.2-1529) and cannot be deleted.';
    end if;
  elsif tg_table_name = 'shop_tickets' then
    -- An admin may delete one on purpose (a test or a mistake); everyone else marks it Void.
    if (to_jsonb(old) ->> 'status') = 'closed' and not public.is_admin() then
      raise exception 'A closed repair ticket is a service record and cannot be deleted by a non-admin. Mark it Void instead.';
    end if;
  end if;
  return old;
end;
$$;
drop trigger if exists shop_tickets_protect_kept on public.shop_tickets;
create trigger shop_tickets_protect_kept
  before delete on public.shop_tickets
  for each row execute function public.protect_kept_records();
