-- Трансгран из операций Teksher.
-- Один документ = одна товарная группа и один номер поставки, не больше 30 000 КИЗ.
-- Коды берутся из уже сохранённого печатного CSV. Повторная загрузка из Teksher не нужна.
-- Номер поставки только предлагается и остаётся редактируемым.

begin;

alter table public.transgran_shipments
  alter column product_group_alias set default '';

do $$
declare
  v_name text;
begin
  for v_name in
    select con.conname
    from pg_constraint con
    where con.conrelid = 'public.transgran_shipments'::regclass
      and con.contype = 'c'
      and pg_get_constraintdef(con.oid) ilike '%source_kind%'
  loop
    execute format('alter table public.transgran_shipments drop constraint %I', v_name);
  end loop;

  for v_name in
    select con.conname
    from pg_constraint con
    where con.conrelid = 'public.transgran_items'::regclass
      and con.contype = 'c'
      and pg_get_constraintdef(con.oid) ilike '%source_pair_kind%'
  loop
    execute format('alter table public.transgran_items drop constraint %I', v_name);
  end loop;
end $$;

alter table public.transgran_shipments
  add constraint transgran_shipments_source_kind_check
  check (source_kind in ('fulfillment_supply', 'fbs_supply', 'operation'));

alter table public.transgran_shipments
  add constraint transgran_shipments_source_link_check
  check (
    (scheme = 'fbo' and source_kind = 'fulfillment_supply' and fulfillment_supply_id is not null)
    or (scheme = 'fbs' and source_kind = 'fbs_supply' and wb_supply_id is not null)
    or (source_kind = 'operation' and scheme in ('fbo', 'fbs'))
  );

alter table public.transgran_items
  alter column source_pair_id drop not null;

alter table public.transgran_items
  add constraint transgran_items_source_pair_kind_check
  check (source_pair_kind in ('fulfillment', 'fbs', 'operation'));

alter table public.transgran_items
  add constraint transgran_items_source_pair_link_check
  check (
    (source_pair_kind in ('fulfillment', 'fbs') and source_pair_id is not null)
    or source_pair_kind = 'operation'
  );

create or replace function public.list_transgran_print_operations(p_store_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_account uuid;
  v_rows jsonb;
  v_has_applied boolean;
begin
  select store.account_id into v_account from public.stores store where store.id = p_store_id;
  if v_account is null then raise exception 'Магазин не найден'; end if;
  perform public.transgran_assert_member(v_account);

  -- Completed «Нанесение» is enough. The code catalog often has no APPLIED row yet.
  -- The catalog scan runs only when such rows exist, otherwise the list never returns.
  drop table if exists _transgran_eligible;
  create temp table _transgran_eligible (
    operation_id text primary key
  ) on commit drop;

  insert into _transgran_eligible (operation_id)
  select operation.operation_id
  from public.teksher_operations operation
  where operation.store_id = p_store_id
    and (
      upper(btrim(coalesce(operation.operation_type, ''))) in ('MARKING', 'UTILISATION')
      or upper(btrim(coalesce(operation.type, ''))) in ('MARKING', 'UTILISATION')
    )
    and upper(btrim(coalesce(operation.status, ''))) in ('ACCEPTED', 'COMPLETED');

  select exists (
    select 1
    from public.teksher_codes applied
    where applied.store_id = p_store_id
      and upper(btrim(coalesce(applied.status, ''))) = 'APPLIED'
  ) into v_has_applied;

  if v_has_applied then
    drop table if exists _transgran_applied;
    create temp table _transgran_applied (
      gtin text,
      serial text,
      kiz text
    ) on commit drop;
    insert into _transgran_applied (gtin, serial, kiz)
    select
      regexp_replace(coalesce(applied.gtin, ''), '\D', '', 'g'),
      btrim(coalesce(applied.serial_number, '')),
      public.normalize_fbs_kiz(coalesce(applied.code, ''))
    from public.teksher_codes applied
    where applied.store_id = p_store_id
      and upper(btrim(coalesce(applied.status, ''))) = 'APPLIED';

    insert into _transgran_eligible (operation_id)
    select distinct codes.operation_id
    from public.kiz_print_codes codes
    where codes.store_id = p_store_id
      and nullif(btrim(codes.operation_id), '') is not null
      and nullif(btrim(codes.code), '') is not null
      and exists (
        select 1
        from _transgran_applied applied
        where (
          applied.gtin = regexp_replace(coalesce(codes.gtin, ''), '\D', '', 'g')
          and applied.serial <> ''
          and applied.serial = btrim(codes.serial)
        )
        or (
          applied.kiz <> ''
          and applied.kiz = public.normalize_fbs_kiz(codes.code)
        )
      )
    on conflict do nothing;
  end if;

  select coalesce(jsonb_agg(to_jsonb(src) order by src.created_at desc nulls last), '[]'::jsonb)
  into v_rows
  from (
    select
      codes.operation_id,
      count(*)::integer as code_count,
      coalesce(nullif(lower(btrim(emission.extension)), ''), nullif(lower(btrim(op.group_alias)), ''), '') as extension,
      coalesce(emission.product_group_name, op.group_name) as product_group_name,
      op.operation_type,
      op.created_at,
      op.gtin
    from public.kiz_print_codes codes
    join _transgran_eligible eligible on eligible.operation_id = codes.operation_id
    left join public.teksher_emission_operations emission
      on emission.store_id = codes.store_id
     and emission.operation_id = codes.operation_id
    left join lateral (
      select
        operation.operation_type,
        operation.created_at_teksher as created_at,
        operation.gtin,
        operation.product_group_marking->>'alias' as group_alias,
        operation.product_group_marking->>'name' as group_name
      from public.teksher_operations operation
      where operation.store_id = codes.store_id
        and operation.operation_id = codes.operation_id
      order by operation.synced_at desc
      limit 1
    ) op on true
    where codes.store_id = p_store_id
      and nullif(btrim(codes.operation_id), '') is not null
      and nullif(btrim(codes.code), '') is not null
    group by codes.operation_id, emission.extension, emission.product_group_name,
             op.group_alias, op.group_name, op.operation_type, op.created_at, op.gtin
    order by op.created_at desc nulls last
    limit 300
  ) src;

  return v_rows;
end;
$$;

create or replace function public.prepare_transgran_from_operations(
  p_store_id uuid,
  p_operation_ids text[],
  p_document_date date default null,
  p_shipment_date date default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_account uuid;
  v_today date := (timezone('Asia/Bishkek', now()))::date;
  v_seen integer := 0;
  v_alias text;
  v_group_name text;
  v_number text;
  v_scheme text;
  v_draft uuid;
  v_count integer;
  v_room integer;
  v_part integer;
  v_created integer := 0;
  v_added integer := 0;
  v_without_number integer := 0;
  v_ids uuid[] := '{}';
  v_has_applied boolean;
begin
  if p_operation_ids is null or cardinality(p_operation_ids) = 0 then
    raise exception 'Выберите хотя бы одну операцию';
  end if;
  if p_document_date is not null and p_document_date > v_today then
    raise exception 'Дата документа не может быть позже сегодня';
  end if;
  if p_shipment_date is not null and p_shipment_date > v_today then
    raise exception 'Дата отгрузки не может быть позже сегодня';
  end if;

  select store.account_id into v_account from public.stores store where store.id = p_store_id;
  if v_account is null then raise exception 'Магазин не найден'; end if;
  perform public.transgran_assert_member(v_account);

  select exists (
    select 1
    from public.teksher_codes applied
    where applied.store_id = p_store_id
      and upper(btrim(coalesce(applied.status, ''))) = 'APPLIED'
  ) into v_has_applied;

  select count(*) into v_seen
  from public.kiz_print_codes codes
  where codes.store_id = p_store_id
    and codes.operation_id = any(p_operation_ids)
    and nullif(btrim(codes.code), '') is not null
    and (
    (
      v_has_applied
      and exists (
      select 1
      from public.teksher_codes applied
      where applied.store_id = codes.store_id
        and upper(btrim(coalesce(applied.status, ''))) = 'APPLIED'
        and (
          (
            regexp_replace(coalesce(applied.gtin, ''), '\D', '', 'g') = regexp_replace(coalesce(codes.gtin, ''), '\D', '', 'g')
            and btrim(coalesce(applied.serial_number, '')) = btrim(codes.serial)
          )
          or public.normalize_fbs_kiz(coalesce(applied.code, '')) = public.normalize_fbs_kiz(codes.code)
        )
    )
    )
    or exists (
      select 1
      from public.teksher_operations marking
      where marking.store_id = codes.store_id
        and marking.operation_id = codes.operation_id
        and (
          upper(btrim(coalesce(marking.operation_type, ''))) in ('MARKING', 'UTILISATION')
          or upper(btrim(coalesce(marking.type, ''))) in ('MARKING', 'UTILISATION')
        )
        and upper(btrim(coalesce(marking.status, ''))) in ('ACCEPTED', 'COMPLETED')
    )
    );
  if v_seen = 0 then
    raise exception 'В выбранных операциях нет КИЗов в статусе «Нанесен». Заказ на эмиссию без нанесения сюда не берётся';
  end if;

  create temp table _op_kiz (
    row_id uuid primary key default gen_random_uuid(),
    operation_id text not null,
    alias text not null,
    group_name text,
    doc_number text,
    scheme text not null,
    pair_kind text not null,
    pair_id uuid,
    barcode text,
    kiz_raw text not null,
    kiz_normalized text not null,
    gtin text,
    serial_number text,
    created_at timestamptz not null
  ) on commit drop;

  insert into _op_kiz (
    operation_id, alias, group_name, doc_number, scheme, pair_kind, pair_id,
    barcode, kiz_raw, kiz_normalized, gtin, serial_number, created_at
  )
  select distinct on (normalized.kiz)
    codes.operation_id,
    coalesce(nullif(lower(btrim(emission.extension)), ''), nullif(lower(btrim(op.group_alias)), ''), ''),
    coalesce(emission.product_group_name, op.group_name),
    case
      when box.destination_type = 'fbo' and box.wb_supply_id ~ '^[0-9]+$' then box.wb_supply_id
      when box.destination_type = 'fbo' then null
      when box.pair_id is not null and box.wb_supply_id is not null then box.wb_supply_id
      else nullif(btrim(fbs.supply_id), '')
    end,
    case
      when box.destination_type = 'fbo' and box.wb_supply_id ~ '^[0-9]+$' then 'fbo'
      when box.destination_type = 'fbo' then 'fbo'
      when box.pair_id is not null and box.wb_supply_id is not null then
        case when box.wb_supply_id ~ '^[0-9]+$' then 'fbo' else 'fbs' end
      when nullif(btrim(fbs.supply_id), '') is not null then 'fbs'
      else 'fbo'
    end,
    case
      when box.pair_id is not null then 'fulfillment'
      when fbs.pair_id is not null then 'fbs'
      else 'operation'
    end,
    coalesce(box.pair_id, fbs.pair_id),
    coalesce(box.barcode, fbs.barcode),
    codes.code,
    normalized.kiz,
    substring(normalized.kiz from 3 for 14),
    split_part(substring(normalized.kiz from 19), chr(29), 1),
    codes.updated_at
  from public.kiz_print_codes codes
  cross join lateral (select public.normalize_fbs_kiz(codes.code) as kiz) normalized
  left join public.teksher_emission_operations emission
    on emission.store_id = codes.store_id
   and emission.operation_id = codes.operation_id
  left join lateral (
    select operation.product_group_marking->>'alias' as group_alias,
           operation.product_group_marking->>'name' as group_name
    from public.teksher_operations operation
    where operation.store_id = codes.store_id
      and operation.operation_id = codes.operation_id
    order by operation.synced_at desc
    limit 1
  ) op on true
  left join lateral (
    select pair.id as pair_id, pair.barcode, supply.destination_type,
           nullif(btrim(supply.wb_supply_id), '') as wb_supply_id
    from public.fulfillment_kiz_pairs pair
    join public.fulfillment_supplies supply on supply.id = pair.supply_id
    where pair.account_id = v_account
      and pair.status = 'committed'
      and pair.kiz_normalized = normalized.kiz
    limit 1
  ) box on true
  left join lateral (
    select pair.id as pair_id, nullif(btrim(order_row.supply_id), '') as supply_id,
           coalesce(order_row.skus->>0, pair.product_snapshot->>'barcode') as barcode
    from public.fbs_marking_pairs pair
    join public.fbs_orders order_row
      on order_row.store_id = pair.store_id
     and order_row.wb_order_id = pair.order_id
    where pair.store_id = p_store_id
      and pair.sgtin = normalized.kiz
    limit 1
  ) fbs on true
  where codes.store_id = p_store_id
    and codes.operation_id = any(p_operation_ids)
    and public.is_valid_fbs_kiz(codes.code)
    and (
    (
      v_has_applied
      and exists (
      select 1
      from public.teksher_codes applied
      where applied.store_id = codes.store_id
        and upper(btrim(coalesce(applied.status, ''))) = 'APPLIED'
        and (
          (
            regexp_replace(coalesce(applied.gtin, ''), '\D', '', 'g') = regexp_replace(coalesce(codes.gtin, ''), '\D', '', 'g')
            and btrim(coalesce(applied.serial_number, '')) = btrim(codes.serial)
          )
          or public.normalize_fbs_kiz(coalesce(applied.code, '')) = public.normalize_fbs_kiz(codes.code)
        )
    )
    )
    or exists (
      select 1
      from public.teksher_operations marking
      where marking.store_id = codes.store_id
        and marking.operation_id = codes.operation_id
        and (
          upper(btrim(coalesce(marking.operation_type, ''))) in ('MARKING', 'UTILISATION')
          or upper(btrim(coalesce(marking.type, ''))) in ('MARKING', 'UTILISATION')
        )
        and upper(btrim(coalesce(marking.status, ''))) in ('ACCEPTED', 'COMPLETED')
    )
    )
    and not exists (
      select 1
      from public.transgran_items item
      join public.transgran_shipments shipment on shipment.id = item.shipment_id
      where shipment.store_id = p_store_id
        and shipment.archived_at is null
        and shipment.status not in ('cancelled', 'rejected')
        and item.kiz_normalized = normalized.kiz
    )
  order by normalized.kiz, codes.updated_at desc;

  if not exists (select 1 from _op_kiz) then
    raise exception 'Новых КИЗов нет: они уже входят в документы трансграна или не распознаны как КИЗ';
  end if;

  select count(*) into v_without_number from _op_kiz where doc_number is null;

  for v_alias, v_number, v_scheme, v_group_name in
    select alias, doc_number, max(scheme), max(group_name)
    from _op_kiz
    group by alias, doc_number
  loop
    while exists (
      select 1 from _op_kiz
      where alias = v_alias and doc_number is not distinct from v_number
    ) loop
      -- Each press of «Создать документ» starts a new draft.
      -- A previous open draft of the same group stays untouched.
      select coalesce(max(part_number), 0) + 1 into v_part
      from public.transgran_shipments
      where store_id = p_store_id
        and source_kind = 'operation'
        and product_group_alias = v_alias
        and document_number is not distinct from v_number;

      insert into public.transgran_shipments(
        account_id, store_id, scheme, source_kind, document_number,
        document_date, shipment_date, recipient_name, recipient_inn, recipient_kpp,
        physical_status, product_group_alias, product_group_name,
        part_number, group_locked, source_snapshot
      ) values (
        v_account, p_store_id, v_scheme, 'operation', v_number,
        p_document_date, p_shipment_date, 'ООО «РВБ»', '9714053621', '5074010012',
        'preparing', v_alias, v_group_name, v_part, true,
        jsonb_build_object(
          'operation_ids', p_operation_ids,
          'suggested_document_number', v_number,
          'part_number', v_part
        )
      ) returning id into v_draft;
      v_count := 0;
      v_created := v_created + 1;
      insert into public.transgran_events(shipment_id, account_id, event_type, new_status, details)
      values (
        v_draft, v_account, 'created_from_operations', 'draft',
        jsonb_build_object('part_number', v_part, 'group', v_alias, 'document_number', v_number)
      );

      v_room := 30000 - coalesce(v_count, 0);
      with moved as (
        select row_id
        from _op_kiz
        where alias = v_alias and doc_number is not distinct from v_number
        order by created_at
        limit v_room
      ), inserted as (
        insert into public.transgran_items(
          shipment_id, account_id, store_id, source_pair_kind, source_pair_id,
          barcode, kiz_raw, kiz_normalized, gtin, serial_number, source_snapshot
        )
        select v_draft, v_account, p_store_id, free_row.pair_kind, free_row.pair_id,
               free_row.barcode, free_row.kiz_raw, free_row.kiz_normalized, free_row.gtin,
               free_row.serial_number,
               jsonb_build_object('operation_id', free_row.operation_id, 'suggested_document_number', free_row.doc_number)
        from _op_kiz free_row
        join moved on moved.row_id = free_row.row_id
        returning kiz_normalized
      )
      delete from _op_kiz using inserted where _op_kiz.kiz_normalized = inserted.kiz_normalized;
      get diagnostics v_room = row_count;
      if v_room = 0 then raise exception 'Не удалось разложить КИЗы по документам трансграна'; end if;
      v_added := v_added + v_room;
      if not v_draft = any(v_ids) then v_ids := v_ids || v_draft; end if;
    end loop;
  end loop;

  return jsonb_build_object(
    'ids', to_jsonb(v_ids),
    'created', v_created,
    'added', v_added,
    'without_number', v_without_number,
    'message', format(
      'Собрано документов: %s, КИЗов: %s. Без номера поставки: %s — их номер нужно вписать вручную.',
      v_created, v_added, v_without_number
    )
  );
end;
$$;

revoke all on function public.list_transgran_print_operations(uuid) from public, anon;
revoke all on function public.prepare_transgran_from_operations(uuid, text[], date, date) from public, anon;
grant execute on function public.list_transgran_print_operations(uuid) to authenticated;
grant execute on function public.prepare_transgran_from_operations(uuid, text[], date, date) to authenticated;

commit;
