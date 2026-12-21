-- Lets an ADMIN delete a wrongly added vehicle document, and keeps a log of every
-- removal (who, when, why, and what the document was) so the removal itself stays
-- on record for a dealer-board inquiry. Run once in the Supabase SQL Editor.
-- Needs supabase/mechanic-role.sql (is_staff) and the base schema (is_admin).

create table if not exists public.document_log (
  id           uuid primary key default gen_random_uuid(),
  removed_at   timestamptz not null default now(),
  removed_by   text not null default '',
  reason       text not null default '',
  doc_id       uuid,
  car_id       uuid,
  sale_id      uuid,
  category     text,
  label        text,
  file_name    text,
  vin          text,
  vehicle      text,
  path         text,
  uploaded_by  text,
  uploaded_at  timestamptz
);
alter table public.document_log enable row level security;

drop policy if exists "staff read document log" on public.document_log;
create policy "staff read document log" on public.document_log for select to authenticated
  using (public.is_staff());
drop policy if exists "admin writes document log" on public.document_log;
create policy "admin writes document log" on public.document_log for insert to authenticated
  with check (public.is_admin());

drop policy if exists "admin deletes documents" on public.documents;
create policy "admin deletes documents" on public.documents for delete to authenticated
  using (public.is_admin());

drop policy if exists "admin deletes document files" on storage.objects;
create policy "admin deletes document files" on storage.objects for delete to authenticated
  using (bucket_id = 'car-documents' and public.is_admin());
