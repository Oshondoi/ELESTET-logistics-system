-- The paid-storage report is its own place. It keeps the received ruble weights
-- and does not belong to a finance report number. A finance report asks for a period.
-- The box button on a finance report refreshes only that report's dates.
-- A later button can refresh any period through the same tables.

create table if not exists public.wb_paid_storage_days (
  store_id uuid not null references public.stores(id) on delete cascade,
  storage_date date not null,
  fetched_at timestamptz not null default now(),
  primary key (store_id, storage_date)
);

create table if not exists public.wb_paid_storage (
  store_id uuid not null references public.stores(id) on delete cascade,
  storage_date date not null,
  nm_id bigint not null,
  barcode text not null default '',
  weight text not null,
  primary key (store_id, storage_date, nm_id, barcode)
);

alter table public.wb_paid_storage_days enable row level security;
alter table public.wb_paid_storage enable row level security;

drop policy if exists wb_paid_storage_days_member on public.wb_paid_storage_days;
create policy wb_paid_storage_days_member on public.wb_paid_storage_days
for all to authenticated
using (
  exists (
    select 1
    from public.stores s
    join public.account_members am on am.account_id = s.account_id and am.user_id = auth.uid()
    where s.id = wb_paid_storage_days.store_id and s.deleted_at is null
  )
  or exists (
    select 1 from public.profiles p
    where p.user_id = auth.uid() and p.platform_role in ('admin', 'superadmin')
  )
)
with check (
  exists (
    select 1
    from public.stores s
    join public.account_members am on am.account_id = s.account_id and am.user_id = auth.uid()
    where s.id = wb_paid_storage_days.store_id and s.deleted_at is null
  )
  or exists (
    select 1 from public.profiles p
    where p.user_id = auth.uid() and p.platform_role in ('admin', 'superadmin')
  )
);

drop policy if exists wb_paid_storage_member on public.wb_paid_storage;
create policy wb_paid_storage_member on public.wb_paid_storage
for all to authenticated
using (
  exists (
    select 1
    from public.stores s
    join public.account_members am on am.account_id = s.account_id and am.user_id = auth.uid()
    where s.id = wb_paid_storage.store_id and s.deleted_at is null
  )
  or exists (
    select 1 from public.profiles p
    where p.user_id = auth.uid() and p.platform_role in ('admin', 'superadmin')
  )
)
with check (
  exists (
    select 1
    from public.stores s
    join public.account_members am on am.account_id = s.account_id and am.user_id = auth.uid()
    where s.id = wb_paid_storage.store_id and s.deleted_at is null
  )
  or exists (
    select 1 from public.profiles p
    where p.user_id = auth.uid() and p.platform_role in ('admin', 'superadmin')
  )
);

grant select, insert, update, delete on public.wb_paid_storage_days to authenticated;
grant select, insert, update, delete on public.wb_paid_storage to authenticated;

insert into public.wb_paid_storage (store_id, storage_date, nm_id, barcode, weight)
select store_id, storage_date, nm_id, barcode, weight
from public.wb_finance_report_storage
where storage_date is not null
on conflict (store_id, storage_date, nm_id, barcode) do update
set weight = excluded.weight;

insert into public.wb_paid_storage_days (store_id, storage_date, fetched_at)
select store_id, storage_date, now()
from public.wb_finance_report_storage
where storage_date is not null
group by store_id, storage_date
on conflict (store_id, storage_date) do nothing;

insert into public.wb_paid_storage_days (store_id, storage_date, fetched_at)
select header.store_id, span.day::date, header.fetched_at
from public.wb_finance_report_storage_fetches header
cross join lateral generate_series(header.date_from, header.date_to, interval '1 day') as span(day)
where exists (
  select 1
  from public.wb_finance_report_storage old_row
  where old_row.store_id = header.store_id
    and old_row.report_id = header.report_id
    and old_row.storage_date is not null
)
on conflict (store_id, storage_date) do nothing;

notify pgrst, 'reload schema';
