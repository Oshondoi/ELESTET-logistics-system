-- Daily ruble weights from the paid-storage report.
-- The som amount of a day is the detailed row «Хранение» (paidStorage), not the penalty
-- «Платное хранение возвратов на ПВЗ». The sheet turns each day's rubles into that day's soms.
-- Old rows stay without a date and keep the previous weekly split until the button is pressed again.

alter table public.wb_finance_report_storage
  add column if not exists storage_date date;

alter table public.wb_finance_report_storage
  drop constraint if exists wb_finance_report_storage_pkey;

create unique index if not exists wb_finance_report_storage_day_key
  on public.wb_finance_report_storage (store_id, report_id, storage_date, nm_id, barcode);

create or replace function public.wb_finance_storage_days(
  p_store_id uuid,
  p_report_id text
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

  select coalesce(jsonb_agg(jsonb_build_object(
    'date', rr_date,
    'cents', cents::text
  ) order by rr_date), '[]'::jsonb)
  into result
  from (
    select
      left(coalesce(raw->>'rrDate', ''), 10) as rr_date,
      coalesce(sum(public.wb_money_cents(raw->>'paidStorage')), 0)::bigint as cents
    from public.wb_finance_document_rows
    where store_id = p_store_id
      and report_id = p_report_id
      and raw->>'sellerOperName' = 'Хранение'
    group by 1
  ) line
  where rr_date ~ '^\d{4}-\d{2}-\d{2}$';

  return result;
end;
$$;

revoke all on function public.wb_finance_storage_days(uuid, text) from public, anon;
grant execute on function public.wb_finance_storage_days(uuid, text) to authenticated, service_role;

notify pgrst, 'reload schema';
