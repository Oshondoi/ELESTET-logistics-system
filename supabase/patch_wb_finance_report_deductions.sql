-- Lines inside «Прочие удержания» for one stored report.
-- The header keeps one total. These are the detail rows that make it.

create or replace function public.wb_finance_report_deductions(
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
    'label', label,
    'cents', cents::text
  ) order by cents desc, label), '[]'::jsonb)
  into result
  from (
    select
      coalesce(nullif(btrim(raw->>'bonusTypeName'), ''), nullif(btrim(raw->>'sellerOperName'), ''), 'Удержание') as label,
      coalesce(sum(public.wb_money_cents(raw->>'deduction')), 0)::bigint as cents
    from public.wb_finance_document_rows
    where store_id = p_store_id
      and report_id = p_report_id
      and coalesce(public.wb_money_cents(raw->>'deduction'), 0) <> 0
    group by 1
  ) line;

  return result;
end;
$$;

revoke all on function public.wb_finance_report_deductions(uuid, text) from public, anon;
grant execute on function public.wb_finance_report_deductions(uuid, text) to authenticated, service_role;

notify pgrst, 'reload schema';
