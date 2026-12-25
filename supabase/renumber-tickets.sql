-- Gives tickets with runaway numbers (7 or more digits) normal numbers again, continuing
-- from the highest ordinary ticket, oldest first. Run once in the Supabase SQL Editor.
-- The query at the end shows old and new numbers, so printed copies can be corrected.
create temp table ticket_renumber as
with top as (
  select coalesce(max((substring(num from '(\d+)$'))::int), 1000) as n
  from public.shop_tickets
  where substring(num from '(\d+)$') ~ '^\d{1,6}$'
)
select t.id, t.num as old_num, 'T-' || (top.n + row_number() over (order by t.ticket_date, t.num)) as new_num
from public.shop_tickets t, top
where t.num ~ '\d{7,}';

update public.shop_tickets t set num = r.new_num from ticket_renumber r where t.id = r.id;

select old_num, new_num from ticket_renumber order by new_num;
