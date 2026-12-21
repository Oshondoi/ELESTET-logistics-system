-- Копия документа трансграна: новый черновик с теми же КИЗами и ID поставки.
-- Исходный отклонённый или отменённый документ остаётся как есть.
-- В Teksher копия ничего не отправляет.

begin;

create or replace function public.copy_transgran_shipment(p_shipment_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_source public.transgran_shipments;
  v_copy uuid;
  v_part integer;
  v_count integer;
begin
  select * into v_source
    from public.transgran_shipments
   where id = p_shipment_id
   for update;

  if not found then
    raise exception 'Документ не найден';
  end if;

  perform public.transgran_assert_member(v_source.account_id);

  if v_source.archived_at is not null then
    raise exception 'Архивный документ нельзя скопировать';
  end if;

  if v_source.status not in ('rejected', 'cancelled') then
    raise exception 'Копию можно создать после отклонения или отмены документа';
  end if;

  select count(*) into v_count
    from public.transgran_items
   where shipment_id = v_source.id;

  if v_count = 0 then
    raise exception 'В документе нет КИЗов';
  end if;

  if exists (
    select 1
      from public.transgran_items source_item
      join public.transgran_items other_item
        on other_item.kiz_normalized = source_item.kiz_normalized
      join public.transgran_shipments other_shipment
        on other_shipment.id = other_item.shipment_id
     where source_item.shipment_id = v_source.id
       and other_shipment.store_id = v_source.store_id
       and other_shipment.id <> v_source.id
       and other_shipment.archived_at is null
       and other_shipment.status not in ('cancelled', 'rejected')
  ) then
    raise exception 'Эти КИЗы уже входят в другой документ трансграна';
  end if;

  if v_source.source_kind = 'fulfillment_supply' then
    select coalesce(max(part_number), 0) + 1 into v_part
      from public.transgran_shipments
     where fulfillment_supply_id = v_source.fulfillment_supply_id
       and product_group_alias = v_source.product_group_alias;
  elsif v_source.source_kind = 'fbs_supply' then
    select coalesce(max(part_number), 0) + 1 into v_part
      from public.transgran_shipments
     where store_id = v_source.store_id
       and scheme = 'fbs'
       and wb_supply_id = v_source.wb_supply_id
       and product_group_alias = v_source.product_group_alias;
  else
    select coalesce(max(part_number), 0) + 1 into v_part
      from public.transgran_shipments
     where store_id = v_source.store_id
       and source_kind = 'operation'
       and product_group_alias = v_source.product_group_alias
       and document_number is not distinct from v_source.document_number;
  end if;

  insert into public.transgran_shipments(
    account_id, store_id, scheme, source_kind, fulfillment_supply_id, wb_supply_id,
    document_number, document_date, shipment_date, operation_country_code,
    recipient_name, recipient_inn, recipient_kpp, destination_city, destination_name,
    movement_kind, physical_status, product_group_id, product_group_code,
    product_group_alias, product_group_name, products_payload, status,
    part_number, group_locked, source_snapshot
  ) values (
    v_source.account_id, v_source.store_id, v_source.scheme, v_source.source_kind,
    v_source.fulfillment_supply_id, v_source.wb_supply_id, v_source.document_number,
    v_source.document_date, v_source.shipment_date, v_source.operation_country_code,
    v_source.recipient_name, v_source.recipient_inn, v_source.recipient_kpp,
    v_source.destination_city, v_source.destination_name, v_source.movement_kind,
    'preparing', v_source.product_group_id, v_source.product_group_code,
    v_source.product_group_alias, v_source.product_group_name, v_source.products_payload,
    'draft', v_part, v_source.group_locked,
    coalesce(v_source.source_snapshot, '{}'::jsonb) || jsonb_build_object('copied_from', v_source.id)
  ) returning id into v_copy;

  insert into public.transgran_items(
    shipment_id, account_id, store_id, source_pair_kind, source_pair_id, wb_order_id,
    barcode, kiz_raw, kiz_normalized, gtin, serial_number, product_snapshot, source_snapshot
  )
  select
    v_copy, item.account_id, item.store_id, item.source_pair_kind, item.source_pair_id, item.wb_order_id,
    item.barcode, item.kiz_raw, item.kiz_normalized, item.gtin, item.serial_number,
    item.product_snapshot, item.source_snapshot
  from public.transgran_items item
  where item.shipment_id = v_source.id
  order by item.created_at;

  insert into public.transgran_events(shipment_id, account_id, event_type, new_status, details)
  values (
    v_copy, v_source.account_id, 'copied', 'draft',
    jsonb_build_object(
      'copied_from', v_source.id,
      'document_number', v_source.document_number,
      'wb_supply_id', v_source.wb_supply_id,
      'kiz_count', v_count,
      'part_number', v_part
    )
  );

  return v_copy;
end;
$$;

revoke all on function public.copy_transgran_shipment(uuid) from public, anon;
grant execute on function public.copy_transgran_shipment(uuid) to authenticated;

commit;
