-- Sheets under one stored weekly report.
-- article and barcode: our sums. Returns are subtracted.
-- detail: one page of the WB lines as stored, 100 rows.
-- A return stays positive there; the document type says it is a return.
-- Piece price, first match: supply, then this report, then all reports.
-- Supply is the WB supply number. No number: the KIZ finds that supply.
-- A supply without a saved price falls through.
-- Buyout is sales divided by deliveries to the buyer.
-- Buyout and return amounts are the retail price with the agreed discount. Sale lines for buyout, return lines for the return.
-- Revenue is that same price, sales minus returns, so the SPP is still inside the sum.
-- Acquiring is the payment-service fee: sales added, returns subtracted, document type only.
-- deliveryAmount lives on the logistics lines. A return document is not that denominator.
-- Voluntary return compensation stays inside sales pieces and for-pay. The sheet also returns its own pieces and money.
-- Paid acceptance is paidAcceptance on the same stored detail rows. The article and barcode sheets sum it.

drop function if exists public.wb_finance_report_sheet(uuid, text, text);

create or replace function public.wb_finance_report_sheet(
  p_store_id uuid,
  p_report_id text,
  p_sheet text,
  p_limit integer default null,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  allowed boolean;
  result jsonb;
begin
  if p_sheet not in ('article', 'barcode', 'detail') then
    raise exception 'Неизвестный вид отчёта';
  end if;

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

  if p_sheet = 'detail' then
    select jsonb_build_object(
      'total', count(*),
      'rows', coalesce((
        select jsonb_agg(page.raw order by page.sale_dt, page.rrd_id)
        from (
          select row.raw, coalesce(row.raw->>'saleDt', '') as sale_dt, row.rrd_id
          from public.wb_finance_document_rows row
          where row.store_id = p_store_id and row.report_id = p_report_id
          order by 2, 3
          limit least(coalesce(p_limit, 100), 100)
          offset greatest(coalesce(p_offset, 0), 0)
        ) page
      ), '[]'::jsonb)
    )
    into result
    from public.wb_finance_document_rows row
    where row.store_id = p_store_id and row.report_id = p_report_id;
    return result;
  end if;

  with base as (
    select
      nullif(btrim(raw->>'nmId'), '') as nm_id,
      nullif(btrim(raw->>'sku'), '') as barcode,
      nullif(btrim(raw->>'techSize'), '') as tech_size,
      coalesce(nullif(btrim(raw->>'vendorCode'), ''), nullif(btrim(raw->>'title'), ''), nullif(btrim(raw->>'nmId'), '')) as article,
      nullif(btrim(raw->>'title'), '') as title,
      case when raw->>'docTypeName' = 'Продажа' then abs(coalesce(nullif(raw->>'quantity', ''), '0')::numeric) else 0 end as sold_qty,
      case
        when raw->>'sellerOperName' = 'Добровольная компенсация при возврате'
          then abs(coalesce(nullif(raw->>'quantity', ''), '0')::numeric)
        else 0
      end as compensation_qty,
      case
        when raw->>'sellerOperName' = 'Добровольная компенсация при возврате'
          then public.wb_money_cents(raw->>'forPay')
        else 0
      end as compensation_cents,
      case
        when raw->>'docTypeName' = 'Продажа' and coalesce(raw->>'sellerOperName', '') = 'Продажа'
          then jsonb_build_object(
            'size', nullif(btrim(raw->>'techSize'), ''),
            'price', public.wb_money_cents(raw->>'retailPriceWithDisc'),
            'sale_dt', coalesce(raw->>'saleDt', ''),
            'rrd_id', rrd_id
          )
        else null
      end as sale_line,
      case when raw->>'docTypeName' = 'Возврат' then abs(coalesce(nullif(raw->>'quantity', ''), '0')::numeric) else 0 end as return_qty,
      case
        when raw->>'docTypeName' = 'Продажа' then public.wb_money_cents(raw->>'retailPriceWithDisc')
        when raw->>'docTypeName' = 'Возврат' then -public.wb_money_cents(raw->>'retailPriceWithDisc')
        else 0
      end as retail_cents,
      case
        when coalesce(raw->>'docTypeName', '') = 'Возврат' or coalesce(raw->>'sellerOperName', '') = 'Возврат'
          then -abs(public.wb_money_cents(raw->>'forPay'))
        else public.wb_money_cents(raw->>'forPay')
      end as for_pay_cents,
      public.wb_money_cents(raw->>'deliveryService') as logistics_cents,
      case
        when coalesce(raw->>'bonusTypeName', '') like 'От клиента%'
          or coalesce(raw->>'bonusTypeName', '') = 'Возврат брака (К продавцу)'
          then public.wb_money_cents(raw->>'deliveryService')
        else 0
      end as logistics_from_cents,
      case
        when coalesce(raw->>'bonusTypeName', '') like 'К клиенту%'
          then public.wb_money_cents(raw->>'deliveryService')
        else 0
      end as logistics_to_cents,
      case
        when coalesce(raw->>'bonusTypeName', '') like 'От клиента%'
          then abs(coalesce(nullif(raw->>'returnAmount', ''), '0')::numeric)
        when coalesce(raw->>'bonusTypeName', '') = 'Возврат брака (К продавцу)'
          then abs(coalesce(nullif(raw->>'deliveryAmount', ''), '0')::numeric)
        else 0
      end as logistics_from_qty,
      case
        when coalesce(raw->>'bonusTypeName', '') like 'К клиенту%'
          then abs(coalesce(nullif(raw->>'deliveryAmount', ''), '0')::numeric)
        else 0
      end as logistics_to_qty,
      case
        when raw->>'docTypeName' = 'Возврат' then -abs(public.wb_money_cents(raw->>'acquiringFee'))
        when raw->>'docTypeName' = 'Продажа' then public.wb_money_cents(raw->>'acquiringFee')
        else 0
      end as acquiring_cents,
      case
        when raw->>'docTypeName' = 'Продажа' then public.wb_money_cents(raw->>'retailPriceWithDisc')
        else 0
      end as sold_amount_cents,
      case
        when raw->>'docTypeName' = 'Возврат' then public.wb_money_cents(raw->>'retailPriceWithDisc')
        else 0
      end as return_amount_cents,
      public.wb_money_cents(raw->>'penalty') as penalty_cents,
      public.wb_money_cents(raw->>'paidAcceptance') as acceptance_cents,
      coalesce(nullif(btrim(raw->>'bonusTypeName'), ''), nullif(btrim(raw->>'sellerOperName'), ''), 'Штраф') as penalty_reason,
      rrd_id,
      coalesce(nullif(raw->>'deliveryAmount', ''), '0')::numeric as delivery_qty,
      case
        when raw->>'docTypeName' = 'Продажа' then abs(coalesce(nullif(raw->>'quantity', ''), '0')::numeric)
        when raw->>'docTypeName' = 'Возврат' then -abs(coalesce(nullif(raw->>'quantity', ''), '0')::numeric)
        else 0
      end as piece_qty,
      nullif(btrim(raw->>'giId'), '') as gi_id,
      nullif(btrim(raw->>'kiz'), '') as kiz
    from public.wb_finance_document_rows
    where store_id = p_store_id and report_id = p_report_id
  ),
  line_price as (
    select
      base.*,
      case
        when supply_cost.cost_price is not null then supply_cost.cost_price
        when override.nm_id is not null then override.cost_price
        else product.cost_price
      end as unit_price,
      case
        when supply_cost.cost_price is not null then 'supply'
        when override.nm_id is not null and override.cost_price is not null then 'report'
        when product.cost_price is not null then 'catalog'
        else null
      end as cost_layer
    from base
    left join public.wb_finance_supply_costs supply_cost
      on supply_cost.store_id = p_store_id
     and supply_cost.supply_id = public.wb_finance_resolved_supply(p_store_id, base.gi_id, base.kiz)
     and supply_cost.nm_id::text = base.nm_id
    left join public.wb_finance_report_costs override
      on override.store_id = p_store_id
     and override.report_id = p_report_id
     and override.nm_id::text = base.nm_id
    left join public.products product
      on product.store_id = p_store_id
     and product.nm_id::text = base.nm_id
  ),
  grouped as (
    select
      case when p_sheet = 'barcode' then coalesce(barcode, '') else nm_id end as group_key,
      nm_id,
      case when p_sheet = 'barcode' then barcode else null end as barcode,
      case when p_sheet = 'barcode' then (array_agg(tech_size) filter (where tech_size is not null))[1] else null end as tech_size,
      (array_agg(article) filter (where article is not null))[1] as article,
      (array_agg(title) filter (where title is not null))[1] as title,
      coalesce(sum(sold_qty), 0) as sold_qty,
      coalesce(sum(return_qty), 0) as return_qty,
      coalesce(sum(compensation_qty), 0) as compensation_qty,
      coalesce(sum(compensation_cents), 0) as compensation_cents,
      coalesce(
        jsonb_agg(jsonb_build_object(
          'size', nullif(btrim(tech_size), ''),
          'qty', compensation_qty,
          'cents', compensation_cents
        )) filter (where compensation_qty > 0),
        '[]'::jsonb
      ) as compensation_raw,
      coalesce(
        jsonb_agg(
          jsonb_build_object('size', sale_line->>'size', 'price', sale_line->>'price')
          order by sale_line->>'sale_dt', sale_line->>'rrd_id'
        ) filter (where sale_line is not null),
        '[]'::jsonb
      ) as sale_lines,
      coalesce(sum(retail_cents), 0) as retail_cents,
      coalesce(sum(for_pay_cents), 0) as for_pay_cents,
      coalesce(sum(logistics_cents), 0) as logistics_cents,
      coalesce(sum(logistics_from_cents), 0) as logistics_from_cents,
      coalesce(sum(logistics_to_cents), 0) as logistics_to_cents,
      coalesce(sum(logistics_from_qty), 0) as logistics_from_qty,
      coalesce(sum(logistics_to_qty), 0) as logistics_to_qty,
      coalesce(sum(acquiring_cents), 0) as acquiring_cents,
      coalesce(sum(sold_amount_cents), 0) as sold_amount_cents,
      coalesce(sum(return_amount_cents), 0) as return_amount_cents,
      coalesce(sum(penalty_cents), 0) as penalty_cents,
      coalesce(sum(acceptance_cents), 0) as acceptance_cents,
      coalesce(
        jsonb_agg(
          jsonb_build_object(
            'reason', penalty_reason,
            'cents', penalty_cents
          )
          order by rrd_id
        ) filter (where penalty_cents <> 0),
        '[]'::jsonb
      ) as penalty_lines,
      coalesce(sum(delivery_qty), 0) as delivery_qty,
      sum(round(unit_price * 100) * piece_qty) filter (where unit_price is not null) as cost_cents,
      coalesce(
        jsonb_agg(
          jsonb_build_object(
            'price', unit_price,
            'qty', piece_qty,
            'layer', cost_layer
          )
        ) filter (where unit_price is not null and piece_qty <> 0),
        '[]'::jsonb
      ) as cost_raw
    from line_price
    where nm_id is not null or (p_sheet = 'barcode' and barcode is not null)
    group by
      case when p_sheet = 'barcode' then coalesce(barcode, '') else nm_id end,
      nm_id,
      case when p_sheet = 'barcode' then barcode else null end
  ),
  with_lines as (
    select
      grouped.*,
      (
        select coalesce(jsonb_agg(jsonb_build_object(
          'size', nullif(item.size, ''),
          'qty', item.qty::bigint::text,
          'cents', item.cents::bigint::text
        ) order by item.size nulls last), '[]'::jsonb)
        from (
          select
            line->>'size' as size,
            sum((line->>'qty')::numeric) as qty,
            sum((line->>'cents')::numeric) as cents
          from jsonb_array_elements(grouped.compensation_raw) line
          group by line->>'size'
        ) item
      ) as compensation_lines,
      (
        select coalesce(jsonb_agg(jsonb_build_object(
          'qty', item.qty::bigint::text,
          'cents', item.cents::bigint::text,
          'layer', item.layer
        ) order by item.cents), '[]'::jsonb)
        from (
          select
            round((line->>'price')::numeric * 100) as cents,
            sum((line->>'qty')::numeric) as qty,
            case
              when bool_or(line->>'layer' = 'supply') then 'supply'
              when bool_or(line->>'layer' = 'report') then 'report'
              else 'catalog'
            end as layer
          from jsonb_array_elements(grouped.cost_raw) line
          group by round((line->>'price')::numeric * 100)
          having sum((line->>'qty')::numeric) <> 0
        ) item
      ) as cost_lines
    from grouped
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'article', article,
    'title', title,
    'nm_id', nm_id,
    'barcode', barcode,
    'tech_size', tech_size,
    'sold_qty', sold_qty::bigint::text,
    'return_qty', return_qty::bigint::text,
    'compensation_qty', compensation_qty::bigint::text,
    'compensation_cents', compensation_cents::bigint::text,
    'compensation_lines', compensation_lines,
    'sale_lines', sale_lines,
    'sold_amount_cents', sold_amount_cents::bigint::text,
    'return_amount_cents', return_amount_cents::bigint::text,
    'net_qty', (sold_qty - return_qty)::bigint::text,
    'retail_cents', retail_cents::bigint::text,
    'for_pay_cents', for_pay_cents::bigint::text,
    'logistics_cents', logistics_cents::bigint::text,
    'logistics_from_cents', logistics_from_cents::bigint::text,
    'logistics_to_cents', logistics_to_cents::bigint::text,
    'logistics_from_qty', logistics_from_qty::bigint::text,
    'logistics_to_qty', logistics_to_qty::bigint::text,
    'acquiring_cents', acquiring_cents::bigint::text,
    'after_logistics_cents', (for_pay_cents - logistics_cents)::bigint::text,
    'acceptance_cents', acceptance_cents::bigint::text,
    'penalty_cents', penalty_cents::bigint::text,
    'penalty_lines', penalty_lines,
    'delivery_qty', delivery_qty::bigint::text,
    'buyout_pct', case
      when delivery_qty = 0 then null
      else round(sold_qty * 100 / delivery_qty)::bigint::text
    end,
    'cost_cents', cost_cents::bigint::text,
    'cost_lines', cost_lines,
    'profit_cents', case when cost_cents is null then null else (for_pay_cents - logistics_cents - cost_cents)::bigint::text end,
    'profit_per_cents', case
      when cost_cents is null or sold_qty = return_qty then null
      else round((for_pay_cents - logistics_cents - cost_cents) / (sold_qty - return_qty))::bigint::text
    end,
    'logistics_per_cents', case
      when sold_qty = return_qty then null
      else round(logistics_cents / (sold_qty - return_qty))::bigint::text
    end
  ) order by article, tech_size, barcode), '[]'::jsonb)
  into result
  from with_lines;

  return result;
end;
$$;

revoke all on function public.wb_finance_report_sheet(uuid, text, text, integer, integer) from public, anon;
grant execute on function public.wb_finance_report_sheet(uuid, text, text, integer, integer) to authenticated, service_role;

notify pgrst, 'reload schema';
