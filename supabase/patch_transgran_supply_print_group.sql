-- Группа поставки берётся из операции, которая напечатала этот КИЗ.
-- Новые документы без явного КПП получают 5074010012. Старые строки не меняются.

alter table public.transgran_shipments
  alter column recipient_kpp set default '5074010012';

-- Трансгран: одна операция Teksher = одна группа и не больше 30 000 КИЗ.
-- Новые коды после уже отправленного документа становятся отдельным черновиком.
-- Старые функции сохраняют возврат uuid, чтобы прежний экран открывал первый документ.

begin;

alter table public.transgran_shipments
  add column if not exists part_number integer not null default 1;
alter table public.transgran_shipments
  add column if not exists group_locked boolean not null default false;
alter table public.transgran_shipments
  drop constraint if exists transgran_shipments_part_number_check;
alter table public.transgran_shipments
  add constraint transgran_shipments_part_number_check check (part_number >= 1);

drop index if exists public.transgran_active_fbo_source_uidx;
create unique index transgran_active_fbo_source_uidx
  on public.transgran_shipments(fulfillment_supply_id, product_group_alias, part_number)
  where archived_at is null
    and status in ('draft', 'checking', 'ready', 'submitting', 'waiting', 'progress', 'cancel_requested', 'error');

drop index if exists public.transgran_active_fbs_source_uidx;
create unique index transgran_active_fbs_source_uidx
  on public.transgran_shipments(store_id, wb_supply_id, product_group_alias, part_number)
  where scheme = 'fbs' and archived_at is null
    and status in ('draft', 'checking', 'ready', 'submitting', 'waiting', 'progress', 'cancel_requested', 'error');

create or replace function public.prepare_transgran_from_fbo(p_supply_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_source record;
  v_alias text;
  v_group_name text;
  v_draft uuid;
  v_count integer;
  v_room integer;
  v_part integer;
  v_wb text;
  v_created integer := 0;
  v_added integer := 0;
  v_ids uuid[] := '{}';
  v_open jsonb;
begin
  select supply.*, batch.store_id, batch.short_id as batch_short_id,
         line.status as logistics_status, line.shipment_number
  into v_source
  from public.fulfillment_supplies supply
  join public.fulfillment_batches batch on batch.id = supply.batch_id
  left join public.trip_lines line on line.id = supply.trip_line_id and line.deleted_at is null
  where supply.id = p_supply_id;
  if not found then raise exception 'FBO-поставка не найдена'; end if;
  perform public.transgran_assert_member(v_source.account_id);
  if v_source.store_id is null then raise exception 'У партии не выбран магазин WB'; end if;
  if v_source.destination_type <> 'fbo' then raise exception 'Выбрана не FBO-поставка'; end if;
  v_wb := nullif(btrim(v_source.wb_supply_id), '');
  if v_wb is not null and v_wb !~ '^[0-9]+$' then v_wb := null; end if;
  if not exists (
    select 1 from public.fulfillment_kiz_pairs pair
    where pair.supply_id = p_supply_id and pair.status = 'committed'
  ) then
    raise exception 'В поставке нет подтверждённых КИЗ. Приём товара в партию сам по себе не создаёт состав трансграна';
  end if;

  create temp table _free_kiz (
    pair_id uuid primary key,
    alias text not null,
    group_name text,
    barcode text,
    kiz_raw text,
    kiz_normalized text,
    gtin text,
    serial_number text,
    product_snapshot jsonb,
    source_snapshot jsonb,
    account_id uuid,
    created_at timestamptz
  ) on commit drop;

  insert into _free_kiz
  select pair.id,
         coalesce(nullif(lower(btrim(emission.extension)), ''), ''),
         emission.product_group_name,
         pair.barcode, pair.kiz_raw, pair.kiz_normalized, pair.gtin, pair.serial_number,
         pair.product_snapshot,
         pair.hierarchy_snapshot || jsonb_build_object('box_id', pair.box_id, 'box_item_id', pair.box_item_id),
         pair.account_id, pair.created_at
  from public.fulfillment_kiz_pairs pair
  left join lateral (
    select coalesce(nullif(lower(btrim(operation.extension)), ''), nullif(lower(btrim(cached.group_alias)), '')) as extension,
           coalesce(operation.product_group_name, cached.group_name) as product_group_name
    from public.kiz_print_codes printed
    left join public.teksher_emission_operations operation
      on operation.store_id = printed.store_id
     and operation.operation_id = printed.operation_id
    left join lateral (
      select cached_row.product_group_marking->>'alias' as group_alias,
             cached_row.product_group_marking->>'name' as group_name
      from public.teksher_operations cached_row
      where cached_row.store_id = printed.store_id
        and cached_row.operation_id = printed.operation_id
      order by cached_row.synced_at desc
      limit 1
    ) cached on true
    where printed.store_id = v_source.store_id
      and public.normalize_fbs_kiz(printed.code) = pair.kiz_normalized
    order by printed.updated_at desc
    limit 1
  ) emission on true
  where pair.supply_id = p_supply_id
    and pair.status = 'committed'
    and not exists (
      select 1
      from public.transgran_items item
      join public.transgran_shipments shipment on shipment.id = item.shipment_id
      where shipment.fulfillment_supply_id = p_supply_id
        and shipment.archived_at is null
        and shipment.status not in ('cancelled', 'rejected')
        and item.kiz_normalized = pair.kiz_normalized
    );

  if not exists (select 1 from _free_kiz) then
    select coalesce(jsonb_agg(open_row.id order by open_row.created_at desc), '[]'::jsonb)
    into v_open
    from public.transgran_shipments open_row
    where open_row.fulfillment_supply_id = p_supply_id
      and open_row.archived_at is null
      and open_row.teksher_operation_id is null
      and open_row.status in ('draft', 'checking', 'ready', 'error');
    if v_open = '[]'::jsonb then
      raise exception 'Все подтверждённые КИЗы этой поставки уже входят в отправленный документ. Новых кодов нет.';
    end if;
    return jsonb_build_object('ids', v_open, 'created', 0, 'added', 0, 'message', 'Новых КИЗов нет. Открыт текущий черновик.');
  end if;

  for v_alias, v_group_name in
    select alias, max(group_name) from _free_kiz group by alias
  loop
    while exists (select 1 from _free_kiz where alias = v_alias) loop
      v_draft := null;
      v_count := 0;
      select shipment.id, item_count.total
      into v_draft, v_count
      from public.transgran_shipments shipment
      cross join lateral (select count(*)::integer as total from public.transgran_items item where item.shipment_id = shipment.id) item_count
      where shipment.fulfillment_supply_id = p_supply_id
        and shipment.product_group_alias = v_alias
        and shipment.group_locked
        and shipment.teksher_operation_id is null
        and shipment.archived_at is null
        and shipment.status in ('draft', 'checking', 'ready', 'error')
        and item_count.total < 30000
      order by shipment.part_number
      limit 1;

      if v_draft is null then
        select coalesce(max(part_number), 0) + 1 into v_part
        from public.transgran_shipments
        where fulfillment_supply_id = p_supply_id and product_group_alias = v_alias;
        insert into public.transgran_shipments(
          account_id, store_id, scheme, source_kind, fulfillment_supply_id, wb_supply_id,
          document_number, destination_name, physical_status, product_group_alias,
          product_group_name, part_number, group_locked, source_snapshot
        ) values (
          v_source.account_id, v_source.store_id, 'fbo', 'fulfillment_supply', v_source.id, v_wb, v_wb,
          v_source.warehouse_name,
          case v_source.logistics_status
            when 'Ожидает отправки' then 'awaiting_departure'
            when 'В пути' then 'in_transit'
            when 'Прибыл' then 'in_russia'
            when 'Отгружен' then 'handed_to_wb'
            else 'preparing'
          end,
          v_alias, v_group_name, v_part, true,
          jsonb_build_object(
            'batch_id', v_source.batch_id, 'batch_short_id', v_source.batch_short_id,
            'supply_number', v_source.supply_number, 'warehouse_name', v_source.warehouse_name,
            'logistics_status', v_source.logistics_status, 'shipment_number', v_source.shipment_number,
            'part_number', v_part
          )
        ) returning id into v_draft;
        v_count := 0;
        v_created := v_created + 1;
        insert into public.transgran_events(shipment_id, account_id, event_type, new_status, details)
        values (v_draft, v_source.account_id, 'created_from_fbo', 'draft', jsonb_build_object('part_number', v_part, 'group', v_alias));
      end if;

      v_room := 30000 - v_count;
      with moved as (
        select pair_id from _free_kiz where alias = v_alias order by created_at limit v_room
      ), inserted as (
        insert into public.transgran_items(
          shipment_id, account_id, store_id, source_pair_kind, source_pair_id,
          barcode, kiz_raw, kiz_normalized, gtin, serial_number, product_snapshot, source_snapshot
        )
        select v_draft, free_row.account_id, v_source.store_id, 'fulfillment', free_row.pair_id,
               free_row.barcode, free_row.kiz_raw, free_row.kiz_normalized, free_row.gtin, free_row.serial_number,
               free_row.product_snapshot, free_row.source_snapshot
        from _free_kiz free_row
        join moved on moved.pair_id = free_row.pair_id
        returning source_pair_id
      )
      delete from _free_kiz using inserted where _free_kiz.pair_id = inserted.source_pair_id;
      get diagnostics v_room = row_count;
      if v_room = 0 then raise exception 'Не удалось разложить КИЗы по документам трансграна'; end if;
      v_added := v_added + v_room;
      if not v_draft = any(v_ids) then v_ids := v_ids || v_draft; end if;
    end loop;
  end loop;

  return jsonb_build_object(
    'ids', to_jsonb(v_ids), 'created', v_created, 'added', v_added,
    'message', case
      when v_created > 1 then format('Создано документов: %s. Каждая группа и каждые 30 000 КИЗ лежат отдельно.', v_created)
      when v_created = 1 then 'Черновик трансграна создан.'
      else format('В текущий черновик добавлено КИЗов: %s.', v_added)
    end
  );
end;
$$;

create or replace function public.prepare_transgran_from_fbs(p_store_id uuid, p_wb_supply_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_source record;
  v_supply_id text := nullif(btrim(p_wb_supply_id), '');
  v_alias text;
  v_group_name text;
  v_draft uuid;
  v_count integer;
  v_room integer;
  v_part integer;
  v_created integer := 0;
  v_added integer := 0;
  v_ids uuid[] := '{}';
  v_open jsonb;
begin
  if v_supply_id is null then raise exception 'ID FBS-поставки обязателен'; end if;
  select supply.*, store.account_id into v_source
  from public.fbs_supplies supply
  join public.stores store on store.id = supply.store_id and store.account_id = supply.account_id
  where supply.store_id = p_store_id and supply.wb_supply_id = v_supply_id;
  if not found then raise exception 'FBS-поставка не найдена. Сначала синхронизируйте FBS'; end if;
  perform public.transgran_assert_member(v_source.account_id);
  if not exists (
    select 1
    from public.fbs_marking_pairs pair
    join public.fbs_orders order_row on order_row.store_id = pair.store_id and order_row.wb_order_id = pair.order_id
    where pair.store_id = p_store_id and order_row.supply_id = v_supply_id
  ) then
    raise exception 'В FBS-поставке пока нет считанных КИЗ. Одного наличия сборочных заданий недостаточно';
  end if;

  create temp table _free_kiz (
    pair_id uuid primary key,
    alias text not null,
    group_name text,
    wb_order_id text,
    barcode text,
    kiz_raw text,
    kiz_normalized text,
    gtin text,
    serial_number text,
    product_snapshot jsonb,
    source_snapshot jsonb,
    account_id uuid,
    store_id uuid,
    pair_status text,
    pair_error text,
    created_at timestamptz
  ) on commit drop;

  insert into _free_kiz
  select pair.id,
         coalesce(nullif(lower(btrim(emission.extension)), ''), ''),
         emission.product_group_name,
         pair.order_id,
         coalesce(order_row.skus->>0, pair.product_snapshot->>'barcode'),
         pair.sgtin, pair.sgtin,
         case when pair.sgtin like '01%' then substring(pair.sgtin from 3 for 14) else null end,
         case when pair.sgtin like '01%' then split_part(substring(pair.sgtin from 19), chr(29), 1) else null end,
         pair.product_snapshot,
         jsonb_build_object('pair_status', pair.status, 'pair_error', pair.error, 'wb_status', order_row.wb_status,
           'supplier_status', order_row.supplier_status, 'supply_id', order_row.supply_id),
         pair.account_id, pair.store_id, pair.status, pair.error, pair.created_at
  from public.fbs_marking_pairs pair
  join public.fbs_orders order_row on order_row.store_id = pair.store_id and order_row.wb_order_id = pair.order_id
  left join lateral (
    select coalesce(nullif(lower(btrim(operation.extension)), ''), nullif(lower(btrim(cached.group_alias)), '')) as extension,
           coalesce(operation.product_group_name, cached.group_name) as product_group_name
    from public.kiz_print_codes printed
    left join public.teksher_emission_operations operation
      on operation.store_id = printed.store_id
     and operation.operation_id = printed.operation_id
    left join lateral (
      select cached_row.product_group_marking->>'alias' as group_alias,
             cached_row.product_group_marking->>'name' as group_name
      from public.teksher_operations cached_row
      where cached_row.store_id = printed.store_id
        and cached_row.operation_id = printed.operation_id
      order by cached_row.synced_at desc
      limit 1
    ) cached on true
    where printed.store_id = p_store_id
      and public.normalize_fbs_kiz(printed.code) = public.normalize_fbs_kiz(pair.sgtin)
    order by printed.updated_at desc
    limit 1
  ) emission on true
  where pair.store_id = p_store_id
    and order_row.supply_id = v_supply_id
    and not exists (
      select 1
      from public.transgran_items item
      join public.transgran_shipments shipment on shipment.id = item.shipment_id
      where shipment.store_id = p_store_id
        and shipment.scheme = 'fbs'
        and shipment.wb_supply_id = v_supply_id
        and shipment.archived_at is null
        and shipment.status not in ('cancelled', 'rejected')
        and item.kiz_normalized = pair.sgtin
    );

  if not exists (select 1 from _free_kiz) then
    select coalesce(jsonb_agg(open_row.id order by open_row.created_at desc), '[]'::jsonb)
    into v_open
    from public.transgran_shipments open_row
    where open_row.store_id = p_store_id
      and open_row.scheme = 'fbs'
      and open_row.wb_supply_id = v_supply_id
      and open_row.archived_at is null
      and open_row.teksher_operation_id is null
      and open_row.status in ('draft', 'checking', 'ready', 'error');
    if v_open = '[]'::jsonb then
      raise exception 'Все считанные КИЗы этой FBS-поставки уже входят в отправленный документ. Новых кодов нет.';
    end if;
    return jsonb_build_object('ids', v_open, 'created', 0, 'added', 0, 'message', 'Новых КИЗов нет. Открыт текущий черновик.');
  end if;

  for v_alias, v_group_name in
    select alias, max(group_name) from _free_kiz group by alias
  loop
    while exists (select 1 from _free_kiz where alias = v_alias) loop
      v_draft := null;
      select shipment.id, item_count.total
      into v_draft, v_count
      from public.transgran_shipments shipment
      cross join lateral (select count(*)::integer as total from public.transgran_items item where item.shipment_id = shipment.id) item_count
      where shipment.store_id = p_store_id
        and shipment.scheme = 'fbs'
        and shipment.wb_supply_id = v_supply_id
        and shipment.product_group_alias = v_alias
        and shipment.group_locked
        and shipment.teksher_operation_id is null
        and shipment.archived_at is null
        and shipment.status in ('draft', 'checking', 'ready', 'error')
        and item_count.total < 30000
      order by shipment.part_number
      limit 1;

      if v_draft is null then
        select coalesce(max(part_number), 0) + 1 into v_part
        from public.transgran_shipments
        where store_id = p_store_id and scheme = 'fbs' and wb_supply_id = v_supply_id and product_group_alias = v_alias;
        insert into public.transgran_shipments(
          account_id, store_id, scheme, source_kind, wb_supply_id, document_number,
          destination_name, physical_status, product_group_alias, product_group_name,
          part_number, group_locked, source_snapshot
        ) values (
          v_source.account_id, p_store_id, 'fbs', 'fbs_supply', v_supply_id, v_supply_id,
          coalesce(v_source.raw_data->>'destinationOfficeName', v_source.raw_data->>'destinationName'),
          'preparing', v_alias, v_group_name, v_part, true,
          jsonb_build_object(
            'name', v_source.name, 'done', v_source.done, 'created_at', v_source.wb_created_at,
            'closed_at', v_source.wb_closed_at, 'scan_at', v_source.wb_scan_at,
            'destination_office_id', v_source.destination_office_id,
            'cross_border_type', v_source.cross_border_type, 'part_number', v_part
          )
        ) returning id into v_draft;
        v_count := 0;
        v_created := v_created + 1;
        insert into public.transgran_events(shipment_id, account_id, event_type, new_status, details)
        values (v_draft, v_source.account_id, 'created_from_fbs', 'draft', jsonb_build_object('part_number', v_part, 'group', v_alias));
      end if;

      v_room := 30000 - coalesce(v_count, 0);
      with moved as (
        select pair_id from _free_kiz where alias = v_alias order by created_at limit v_room
      ), inserted as (
        insert into public.transgran_items(
          shipment_id, account_id, store_id, source_pair_kind, source_pair_id, wb_order_id,
          barcode, kiz_raw, kiz_normalized, gtin, serial_number, product_snapshot, source_snapshot,
          validation_level, issues
        )
        select v_draft, free_row.account_id, free_row.store_id, 'fbs', free_row.pair_id, free_row.wb_order_id,
               free_row.barcode, free_row.kiz_raw, free_row.kiz_normalized, free_row.gtin, free_row.serial_number,
               free_row.product_snapshot, free_row.source_snapshot,
               case when free_row.pair_status = 'error' then 'warning' else 'unchecked' end,
               case when free_row.pair_status = 'error'
                 then jsonb_build_array(jsonb_build_object('code', 'fbs_send_error', 'level', 'warning', 'message', coalesce(free_row.pair_error, 'КИЗ не передан в WB')))
                 else '[]'::jsonb end
        from _free_kiz free_row
        join moved on moved.pair_id = free_row.pair_id
        returning source_pair_id
      )
      delete from _free_kiz using inserted where _free_kiz.pair_id = inserted.source_pair_id;
      get diagnostics v_room = row_count;
      if v_room = 0 then raise exception 'Не удалось разложить КИЗы по документам трансграна'; end if;
      v_added := v_added + v_room;
      if not v_draft = any(v_ids) then v_ids := v_ids || v_draft; end if;
    end loop;
  end loop;

  if v_added = 0 then
    raise exception 'В FBS-поставке пока нет считанных КИЗ. Одного наличия сборочных заданий недостаточно';
  end if;

  return jsonb_build_object(
    'ids', to_jsonb(v_ids), 'created', v_created, 'added', v_added,
    'message', case
      when v_created > 1 then format('Создано документов: %s. Каждая группа и каждые 30 000 КИЗ лежат отдельно.', v_created)
      when v_created = 1 then 'Черновик трансграна создан.'
      else format('В текущий черновик добавлено КИЗов: %s.', v_added)
    end
  );
end;
$$;

create or replace function public.create_transgran_from_fbo(p_supply_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare v jsonb;
begin
  v := public.prepare_transgran_from_fbo(p_supply_id);
  return (v->'ids'->>0)::uuid;
end;
$$;

create or replace function public.create_transgran_from_fbs(p_store_id uuid, p_wb_supply_id text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v jsonb;
begin
  v := public.prepare_transgran_from_fbs(p_store_id, p_wb_supply_id);
  return (v->'ids'->>0)::uuid;
end;
$$;

revoke all on function public.prepare_transgran_from_fbo(uuid) from public, anon;
revoke all on function public.prepare_transgran_from_fbs(uuid, text) from public, anon;
grant execute on function public.prepare_transgran_from_fbo(uuid) to authenticated;
grant execute on function public.prepare_transgran_from_fbs(uuid, text) to authenticated;

commit;
