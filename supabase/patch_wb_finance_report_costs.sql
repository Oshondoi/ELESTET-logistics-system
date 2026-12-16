-- Price of one piece, first match wins:
-- 1. Supply. Not stored yet. A finance row with a supply id uses that
--    supply's cost when the supply exists and has a price. No id, or no
--    price on that supply, falls through.
-- 2. A price saved for this report. It ignores the price for all reports.
-- 3. The price saved for all reports, on the article.

create table if not exists public.wb_finance_report_costs (
  store_id uuid not null references public.stores(id) on delete cascade,
  report_id text not null,
  nm_id bigint not null,
  cost_price numeric,
  primary key (store_id, report_id, nm_id)
);

alter table public.wb_finance_report_costs enable row level security;

drop policy if exists wb_finance_report_costs_member on public.wb_finance_report_costs;
create policy wb_finance_report_costs_member on public.wb_finance_report_costs
for all to authenticated
using (
  exists (
    select 1
    from public.stores s
    join public.account_members am on am.account_id = s.account_id and am.user_id = auth.uid()
    where s.id = wb_finance_report_costs.store_id and s.deleted_at is null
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
    where s.id = wb_finance_report_costs.store_id and s.deleted_at is null
  )
  or exists (
    select 1 from public.profiles p
    where p.user_id = auth.uid() and p.platform_role in ('admin', 'superadmin')
  )
);

grant select, insert, update, delete on public.wb_finance_report_costs to authenticated;

create or replace function public.wb_finance_report_profit(p_store_id uuid, p_report_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  allowed boolean;
  cost_cents bigint;
  missing_qty bigint;
begin
  if auth.role() <> 'service_role' then
    select
      exists (
        select 1
        from public.stores s
        join public.account_members am on am.account_id = s.account_id and am.user_id = auth.uid()
        where s.id = p_store_id and s.deleted_at is null
      )
      or exists (
        select 1 from public.profiles p
        where p.user_id = auth.uid() and p.platform_role in ('admin', 'superadmin')
      )
    into allowed;
    if not coalesce(allowed, false) then
      raise exception 'Нет права на магазин';
    end if;
  end if;

  select
    coalesce(sum(round(cost.price * 100) * lines.qty) filter (where cost.price is not null), 0)::bigint,
    coalesce(sum(lines.qty) filter (where cost.price is null), 0)::bigint
  into cost_cents, missing_qty
  from (
    select
      nullif(btrim(raw->>'nmId'), '') as nm_id,
      case
        when raw->>'docTypeName' = 'Возврат' then -abs(coalesce(nullif(raw->>'quantity', ''), '0')::numeric)
        when raw->>'docTypeName' = 'Продажа' then abs(coalesce(nullif(raw->>'quantity', ''), '0')::numeric)
        else 0
      end as qty
    from public.wb_finance_document_rows
    where store_id = p_store_id
      and report_id = p_report_id
      and raw->>'docTypeName' in ('Продажа', 'Возврат')
  ) lines
  left join lateral (
    select
      case
        when override.nm_id is not null then override.cost_price
        else product.cost_price
      end as price
    from (select lines.nm_id as nm_id) src
    left join public.wb_finance_report_costs override
      on override.store_id = p_store_id
     and override.report_id = p_report_id
     and override.nm_id::text = src.nm_id
    left join public.products product
      on override.nm_id is null
     and product.store_id = p_store_id
     and product.nm_id::text = src.nm_id
    limit 1
  ) cost on true;

  return jsonb_build_object(
    'cost_cents', cost_cents::text,
    'missing_qty', missing_qty::text
  );
end;
$$;
