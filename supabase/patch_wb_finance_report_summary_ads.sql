-- Summary ad spend for one finance report.
-- The megaphone reads WB promotion document numbers from the report deductions,
-- fetches those charges (report start minus one day through the report end),
-- and stores the article split here. The summary column reads this table.

create table if not exists public.wb_finance_report_summary_ad_fetches (
  store_id uuid not null references public.stores(id) on delete cascade,
  report_id text not null,
  date_from date not null,
  date_to date not null,
  document_cents bigint not null default 0,
  charged_cents bigint not null default 0,
  unsplit_cents bigint not null default 0,
  fetched_at timestamptz not null default now(),
  primary key (store_id, report_id)
);

create table if not exists public.wb_finance_report_summary_ads (
  store_id uuid not null references public.stores(id) on delete cascade,
  report_id text not null,
  nm_id bigint not null,
  ad_cents bigint not null,
  primary key (store_id, report_id, nm_id)
);

alter table public.wb_finance_report_summary_ad_fetches enable row level security;
alter table public.wb_finance_report_summary_ads enable row level security;

drop policy if exists wb_finance_report_summary_ad_fetches_member on public.wb_finance_report_summary_ad_fetches;
create policy wb_finance_report_summary_ad_fetches_member on public.wb_finance_report_summary_ad_fetches
for all to authenticated
using (
  exists (
    select 1
    from public.stores s
    join public.account_members am on am.account_id = s.account_id and am.user_id = auth.uid()
    where s.id = wb_finance_report_summary_ad_fetches.store_id and s.deleted_at is null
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
    where s.id = wb_finance_report_summary_ad_fetches.store_id and s.deleted_at is null
  )
  or exists (
    select 1 from public.profiles p
    where p.user_id = auth.uid() and p.platform_role in ('admin', 'superadmin')
  )
);

drop policy if exists wb_finance_report_summary_ads_member on public.wb_finance_report_summary_ads;
create policy wb_finance_report_summary_ads_member on public.wb_finance_report_summary_ads
for all to authenticated
using (
  exists (
    select 1
    from public.stores s
    join public.account_members am on am.account_id = s.account_id and am.user_id = auth.uid()
    where s.id = wb_finance_report_summary_ads.store_id and s.deleted_at is null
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
    where s.id = wb_finance_report_summary_ads.store_id and s.deleted_at is null
  )
  or exists (
    select 1 from public.profiles p
    where p.user_id = auth.uid() and p.platform_role in ('admin', 'superadmin')
  )
);

grant select, insert, update, delete on public.wb_finance_report_summary_ad_fetches to authenticated;
grant select, insert, update, delete on public.wb_finance_report_summary_ads to authenticated;
