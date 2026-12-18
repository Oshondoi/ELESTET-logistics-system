-- Paid-storage weights for one finance report.
-- warehousePrice from the WB nomenclature report is stored scaled by 1e8.
-- The sheet turns those ruble weights into the report currency using the
-- summary storage line. The payout formula is not changed here.

create table if not exists public.wb_finance_report_storage_fetches (
  store_id uuid not null references public.stores(id) on delete cascade,
  report_id text not null,
  date_from date not null,
  date_to date not null,
  fetched_at timestamptz not null default now(),
  primary key (store_id, report_id)
);

create table if not exists public.wb_finance_report_storage (
  store_id uuid not null references public.stores(id) on delete cascade,
  report_id text not null,
  nm_id bigint not null,
  barcode text not null default '',
  weight text not null,
  primary key (store_id, report_id, nm_id, barcode)
);

alter table public.wb_finance_report_storage_fetches enable row level security;
alter table public.wb_finance_report_storage enable row level security;

drop policy if exists wb_finance_report_storage_fetches_member on public.wb_finance_report_storage_fetches;
create policy wb_finance_report_storage_fetches_member on public.wb_finance_report_storage_fetches
for all to authenticated
using (
  exists (
    select 1
    from public.stores s
    join public.account_members am on am.account_id = s.account_id and am.user_id = auth.uid()
    where s.id = wb_finance_report_storage_fetches.store_id and s.deleted_at is null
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
    where s.id = wb_finance_report_storage_fetches.store_id and s.deleted_at is null
  )
  or exists (
    select 1 from public.profiles p
    where p.user_id = auth.uid() and p.platform_role in ('admin', 'superadmin')
  )
);

drop policy if exists wb_finance_report_storage_member on public.wb_finance_report_storage;
create policy wb_finance_report_storage_member on public.wb_finance_report_storage
for all to authenticated
using (
  exists (
    select 1
    from public.stores s
    join public.account_members am on am.account_id = s.account_id and am.user_id = auth.uid()
    where s.id = wb_finance_report_storage.store_id and s.deleted_at is null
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
    where s.id = wb_finance_report_storage.store_id and s.deleted_at is null
  )
  or exists (
    select 1 from public.profiles p
    where p.user_id = auth.uid() and p.platform_role in ('admin', 'superadmin')
  )
);

grant select, insert, update, delete on public.wb_finance_report_storage_fetches to authenticated;
grant select, insert, update, delete on public.wb_finance_report_storage to authenticated;
