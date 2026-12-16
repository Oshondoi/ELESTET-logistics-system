-- Net cost of a stored weekly report: sale quantity times the piece
-- cost, minus return quantity times the same cost. Logistics, storage,
-- penalties and deductions are not pieces of goods. One article price
-- covers every size. A missing price is counted, not treated as zero.
--
-- Price of one piece, first match wins:
-- 1. Supply. The WB supply number on the line, or, when that number is
--    missing, the supply found by the line KIZ. No saved price falls through.
-- 2. A price saved for this report. It ignores the price for all reports.
-- 3. The price saved for all reports, on the article.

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
      nullif(btrim(raw->>'giId'), '') as gi_id,
      nullif(btrim(raw->>'kiz'), '') as kiz,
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
        when supply_cost.cost_price is not null then supply_cost.cost_price
        when override.nm_id is not null then override.cost_price
        else product.cost_price
      end as price
    from (select lines.nm_id as nm_id, lines.gi_id as gi_id, lines.kiz as kiz) src
    left join public.wb_finance_supply_costs supply_cost
      on supply_cost.store_id = p_store_id
     and supply_cost.supply_id = public.wb_finance_resolved_supply(p_store_id, src.gi_id, src.kiz)
     and supply_cost.nm_id::text = src.nm_id
    left join public.wb_finance_report_costs override
      on override.store_id = p_store_id
     and override.report_id = p_report_id
     and override.nm_id::text = src.nm_id
    left join public.products product
      on product.store_id = p_store_id
     and product.nm_id::text = src.nm_id
    limit 1
  ) cost on true;

  return jsonb_build_object(
    'cost_cents', cost_cents::text,
    'missing_qty', missing_qty::text
  );
end;
$$;

revoke all on function public.wb_finance_report_profit(uuid, text) from public, anon;
grant execute on function public.wb_finance_report_profit(uuid, text) to authenticated, service_role;
