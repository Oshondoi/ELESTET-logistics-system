-- One WB weekly realization document, stored as WB sent it.
-- The check compares the detail to the header. It does not rewrite either.

create or replace function public.wb_money_cents(p_value text)
returns bigint
language plpgsql
immutable
as $$
declare
  s text;
  neg boolean;
  whole text;
  frac text;
  cents int;
begin
  if p_value is null or btrim(p_value) = '' then return 0; end if;
  s := replace(replace(btrim(p_value), ' ', ''), ',', '.');
  neg := left(s, 1) = '-';
  if neg then s := substr(s, 2); end if;
  if s !~ '^[0-9]+(\.[0-9]+)?$' then return null; end if;
  whole := split_part(s, '.', 1);
  frac := split_part(s, '.', 2) || '000';
  cents := substr(frac, 1, 2)::int;
  if substr(frac, 3, 1)::int >= 5 then cents := cents + 1; end if;
  if cents = 100 then
    whole := (whole::bigint + 1)::text;
    cents := 0;
  end if;
  return (case when neg then -1 else 1 end) * (whole::bigint * 100 + cents);
end;
$$;

revoke all on function public.wb_money_cents(text) from public, anon, authenticated;
grant execute on function public.wb_money_cents(text) to service_role;

create table if not exists public.wb_finance_documents (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  store_id uuid not null references public.stores(id) on delete cascade,
  report_id text not null,
  raw jsonb not null,
  rows_complete boolean not null default false,
  last_rrd_id text not null default '0',
  row_count integer not null default 0,
  fetched_at timestamptz not null default now(),
  unique (store_id, report_id)
);

create table if not exists public.wb_finance_document_rows (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.wb_finance_documents(id) on delete cascade,
  store_id uuid not null,
  report_id text not null,
  rrd_id text not null,
  raw jsonb not null,
  unique (store_id, report_id, rrd_id)
);

create index if not exists wb_finance_document_rows_document_idx
  on public.wb_finance_document_rows (document_id);

alter table public.wb_finance_documents enable row level security;
alter table public.wb_finance_document_rows enable row level security;

drop policy if exists wb_finance_documents_select on public.wb_finance_documents;
create policy wb_finance_documents_select on public.wb_finance_documents
  for select using (
    exists (
      select 1 from public.account_members am
      where am.account_id = wb_finance_documents.account_id and am.user_id = auth.uid()
    )
  );

create or replace function public.wb_finance_document_check(p_store_id uuid, p_report_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  doc public.wb_finance_documents%rowtype;
  header_for_pay bigint;
  header_retail bigint;
  header_delivery bigint;
  header_storage bigint;
  header_acceptance bigint;
  header_deduction bigint;
  header_penalty bigint;
  header_additional bigint;
  header_cashback bigint;
  header_loyalty_fee bigint;
  header_bank bigint;
  detail_for_pay bigint;
  detail_retail bigint;
  detail_retail_before_spp bigint;
  detail_return_before_spp bigint;
  detail_acquiring_cents bigint;
  detail_sale_qty bigint;
  detail_delivery bigint;
  detail_storage bigint;
  detail_acceptance bigint;
  detail_deduction bigint;
  detail_penalty bigint;
  detail_additional bigint;
  detail_cashback bigint;
  detail_loyalty_fee bigint;
  detail_bank bigint;
  header_bank_formula bigint;
begin
  if auth.role() <> 'service_role' then
    raise exception 'Server-only operation';
  end if;

  select * into doc
  from public.wb_finance_documents
  where store_id = p_store_id and report_id = p_report_id;

  if not found then
    return jsonb_build_object('found', false);
  end if;

  header_for_pay := public.wb_money_cents(doc.raw->>'forPaySum');
  header_retail := public.wb_money_cents(doc.raw->>'retailAmountSum');
  header_delivery := public.wb_money_cents(doc.raw->>'deliveryServiceSum');
  header_storage := public.wb_money_cents(doc.raw->>'paidStorageSum');
  header_acceptance := public.wb_money_cents(doc.raw->>'paidAcceptanceSum');
  header_deduction := public.wb_money_cents(doc.raw->>'deductionSum');
  header_penalty := public.wb_money_cents(doc.raw->>'penaltySum');
  header_additional := public.wb_money_cents(doc.raw->>'additionalPaymentSum');
  header_cashback := public.wb_money_cents(doc.raw->>'cashbackAmountSum');
  header_loyalty_fee := public.wb_money_cents(doc.raw->>'cashbackCommissionChangeSum');
  header_bank := public.wb_money_cents(doc.raw->>'bankPaymentSum');

  select
    coalesce(sum(case
      when coalesce(raw->>'docTypeName', '') = 'Возврат' or coalesce(raw->>'sellerOperName', '') = 'Возврат'
        then -abs(public.wb_money_cents(raw->>'forPay'))
      else public.wb_money_cents(raw->>'forPay')
    end), 0),
    coalesce(sum(case
      when coalesce(raw->>'docTypeName', '') = 'Возврат' or coalesce(raw->>'sellerOperName', '') = 'Возврат'
        then -abs(public.wb_money_cents(raw->>'retailAmount'))
      else public.wb_money_cents(raw->>'retailAmount')
    end), 0),
    coalesce(sum(public.wb_money_cents(raw->>'retailPriceWithDisc')) filter (
      where raw->>'docTypeName' = 'Продажа'
    ), 0),
    coalesce(sum(public.wb_money_cents(raw->>'retailPriceWithDisc')) filter (
      where raw->>'docTypeName' = 'Возврат'
    ), 0),
    coalesce(sum(case
      when raw->>'docTypeName' = 'Возврат' then -abs(public.wb_money_cents(raw->>'acquiringFee'))
      when raw->>'docTypeName' = 'Продажа' then public.wb_money_cents(raw->>'acquiringFee')
      else 0
    end), 0),
    coalesce(sum(public.wb_money_cents(raw->>'deliveryService')), 0),
    coalesce(sum(public.wb_money_cents(raw->>'paidStorage')), 0),
    coalesce(sum(public.wb_money_cents(raw->>'paidAcceptance')), 0),
    coalesce(sum(public.wb_money_cents(raw->>'deduction')), 0),
    coalesce(sum(public.wb_money_cents(raw->>'penalty')), 0),
    coalesce(sum(public.wb_money_cents(raw->>'additionalPayment')), 0),
    coalesce(sum(public.wb_money_cents(raw->>'cashbackAmount')), 0),
    coalesce(sum(public.wb_money_cents(raw->>'cashbackCommissionChange')), 0),
    coalesce(sum(case
      when raw->>'docTypeName' = 'Продажа' then abs(coalesce(nullif(raw->>'quantity', ''), '0')::numeric)
      when raw->>'docTypeName' = 'Возврат' then -abs(coalesce(nullif(raw->>'quantity', ''), '0')::numeric)
      else 0
    end), 0)::bigint
  into
    detail_for_pay, detail_retail, detail_retail_before_spp, detail_return_before_spp, detail_acquiring_cents, detail_delivery, detail_storage, detail_acceptance,
    detail_deduction, detail_penalty, detail_additional, detail_cashback, detail_loyalty_fee, detail_sale_qty
  from public.wb_finance_document_rows
  where document_id = doc.id;

  detail_bank := detail_for_pay
    - detail_delivery - detail_storage - detail_acceptance
    - detail_deduction - detail_penalty - detail_additional
    - detail_cashback - detail_loyalty_fee;

  header_bank_formula := header_for_pay
    - header_delivery - header_storage - header_acceptance
    - header_deduction - header_penalty - header_additional
    - header_cashback - header_loyalty_fee;

  return jsonb_build_object(
    'found', true,
    'rows_complete', doc.rows_complete,
    'row_count', doc.row_count,
    'currency', doc.raw->>'currency',
    'seller', doc.raw->>'sellerFinanceName',
    'period_from', doc.raw->>'dateFrom',
    'period_to', doc.raw->>'dateTo',
    'created', doc.raw->>'createDate',
    'report_type', doc.raw->>'reportType',
    'payment_schedule', doc.raw->>'paymentSchedule',
    'cashback_discount', public.wb_money_cents(doc.raw->>'cashbackDiscountSum')::text,
    'retail_before_spp', detail_retail_before_spp::text,
    'return_before_spp', detail_return_before_spp::text,
    'acquiring_cents', detail_acquiring_cents::text,
    'sale_qty', detail_sale_qty::text,
    'header_formula', header_bank_formula::text,
    'header', jsonb_build_object(
      'retail', header_retail::text,
      'for_pay', header_for_pay::text,
      'delivery', header_delivery::text,
      'storage', header_storage::text,
      'acceptance', header_acceptance::text,
      'deduction', header_deduction::text,
      'penalty', header_penalty::text,
      'additional', header_additional::text,
      'cashback', header_cashback::text,
      'loyalty_fee', header_loyalty_fee::text,
      'bank', header_bank::text
    ),
    'detail', jsonb_build_object(
      'retail', detail_retail::text,
      'for_pay', detail_for_pay::text,
      'delivery', detail_delivery::text,
      'storage', detail_storage::text,
      'acceptance', detail_acceptance::text,
      'deduction', detail_deduction::text,
      'penalty', detail_penalty::text,
      'additional', detail_additional::text,
      'cashback', detail_cashback::text,
      'loyalty_fee', detail_loyalty_fee::text,
      'bank', detail_bank::text
    ),
    'diff', jsonb_build_object(
      'retail', (detail_retail - header_retail)::text,
      'for_pay', (detail_for_pay - header_for_pay)::text,
      'delivery', (detail_delivery - header_delivery)::text,
      'storage', (detail_storage - header_storage)::text,
      'acceptance', (detail_acceptance - header_acceptance)::text,
      'deduction', (detail_deduction - header_deduction)::text,
      'penalty', (detail_penalty - header_penalty)::text,
      'additional', (detail_additional - header_additional)::text,
      'cashback', (detail_cashback - header_cashback)::text,
      'loyalty_fee', (detail_loyalty_fee - header_loyalty_fee)::text,
      'bank', (detail_bank - header_bank)::text
    )
  );
end;
$$;

revoke all on function public.wb_finance_document_check(uuid, text) from public, anon, authenticated;
grant execute on function public.wb_finance_document_check(uuid, text) to service_role;
