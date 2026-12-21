-- Fixes "record "old" has no field "finalized"" when deleting a car listing.
-- The delete-protection function checks fields from three tables in one condition and
-- Postgres evaluates them all, so a car (which has no "finalized") errors out.
-- This version only looks at a field after it knows which table it is on.
-- Run once in the Supabase SQL Editor. Safe to run again. Same rules as before:
--   a finalized sale and a sold car can't be deleted; a closed repair ticket only by an admin.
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
