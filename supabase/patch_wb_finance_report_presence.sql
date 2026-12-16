create or replace function public.wb_finance_report_presence(p_store_id uuid, p_report_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  allowed boolean;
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

  return jsonb_build_object(
    'barcodes', coalesce((
      select jsonb_agg(distinct barcode)
      from (
        select nullif(btrim(raw->>'barcode'), '') as barcode
        from public.wb_finance_document_rows
        where store_id = p_store_id and report_id = p_report_id
      ) rows
      where barcode is not null
    ), '[]'::jsonb),
    'nm_ids', coalesce((
      select jsonb_agg(distinct nm_id)
      from (
        select nullif(btrim(raw->>'nmId'), '') as nm_id
        from public.wb_finance_document_rows
        where store_id = p_store_id and report_id = p_report_id
      ) rows
      where nm_id is not null
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.wb_finance_report_presence(uuid, text) from public, anon;
grant execute on function public.wb_finance_report_presence(uuid, text) to authenticated, service_role;
