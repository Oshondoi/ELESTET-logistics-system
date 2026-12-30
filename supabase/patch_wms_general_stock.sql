-- Общий остаток склада по баркоду. Ведётся отдельно от остатков в коробах.

create table if not exists public.wms_general_stock (
  warehouse_id uuid not null references public.wms_warehouses(id) on delete cascade,
  barcode text not null check (char_length(barcode) between 1 and 200),
  account_id uuid not null references public.accounts(id) on delete cascade,
  quantity integer not null default 0 check (quantity >= 0),
  updated_at timestamptz not null default now(),
  primary key (warehouse_id, barcode)
);
create index if not exists wms_general_stock_account_idx on public.wms_general_stock(account_id, barcode);

create table if not exists public.wms_general_stock_sources (
  box_item_id uuid primary key,
  box_id uuid not null,
  supply_id uuid not null,
  batch_id uuid not null,
  warehouse_id uuid not null,
  barcode text not null,
  quantity integer not null
);
create index if not exists wms_general_stock_sources_box_idx on public.wms_general_stock_sources(box_id);
create index if not exists wms_general_stock_sources_supply_idx on public.wms_general_stock_sources(supply_id);
create index if not exists wms_general_stock_sources_batch_idx on public.wms_general_stock_sources(batch_id);

create table if not exists public.wms_general_stock_history (
  id bigint generated always as identity primary key,
  occurred_at timestamptz not null default now(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  warehouse_id uuid not null references public.wms_warehouses(id) on delete cascade,
  barcode text not null,
  event_type text not null,
  old_quantity integer not null,
  new_quantity integer not null,
  actor_user_id uuid,
  actor_name text,
  device_name text,
  timezone text,
  details jsonb not null default '{}'::jsonb
);
create index if not exists wms_general_stock_history_wh_idx on public.wms_general_stock_history(warehouse_id, occurred_at desc);

alter table public.wms_general_stock enable row level security;
alter table public.wms_general_stock_sources enable row level security;
alter table public.wms_general_stock_history enable row level security;

drop policy if exists wms_general_stock_read on public.wms_general_stock;
create policy wms_general_stock_read on public.wms_general_stock for select to authenticated
  using (exists (select 1 from public.account_members m where m.account_id = wms_general_stock.account_id and m.user_id = auth.uid()));

revoke all on public.wms_general_stock, public.wms_general_stock_sources, public.wms_general_stock_history from anon, authenticated;
grant select on public.wms_general_stock to authenticated;

do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'wms_general_stock') then
    alter publication supabase_realtime add table public.wms_general_stock;
  end if;
end $$;

-- Источник: тот же расчёт остатков в коробах, что и в «Остатках FBS».
create or replace view public.wms_general_stock_box_view as
select item.id as box_item_id,
  box.id as box_id,
  supply.id as supply_id,
  batch.id as batch_id,
  coalesce(placement.warehouse_id, batch.wms_warehouse_id) as warehouse_id,
  btrim(item.barcode) as barcode,
  greatest(coalesce(item.qty, 0), 0)::integer as quantity
from public.fulfillment_box_items item
join public.fulfillment_boxes box on box.id = item.box_id
join public.fulfillment_supplies supply on supply.id = box.supply_id
join public.fulfillment_batches batch on batch.id = supply.batch_id
left join lateral (
  select warehouse.id as warehouse_id
  from public.wms_cell_items cell_item
  join public.wms_cells cell on cell.id = cell_item.cell_id
  join public.wms_zones zone on zone.id = cell.zone_id
  join public.wms_warehouses warehouse on warehouse.id = zone.warehouse_id
  where cell_item.fulfillment_box_id = box.id
  order by cell_item.updated_at desc, cell_item.created_at desc
  limit 1
) placement on true
where batch.deleted_at is null
  and batch.status <> 'cancelled'
  and coalesce(placement.warehouse_id, batch.wms_warehouse_id) is not null
  and char_length(btrim(coalesce(item.barcode, ''))) between 1 and 200
  and not exists (
    select 1 from public.trip_lines shipped_line
    where shipped_line.fulfillment_supply_id = supply.id
      and shipped_line.status = 'Отгружен'
  );
revoke all on public.wms_general_stock_box_view from anon, authenticated;

create or replace function public.wms_general_stock_apply(
  p_warehouse_id uuid,
  p_barcode text,
  p_delta integer,
  p_event text,
  p_details jsonb default '{}'::jsonb,
  p_actor uuid default null,
  p_device text default null,
  p_timezone text default null,
  p_replace integer default null
) returns table(before_qty integer, after_qty integer)
language plpgsql security definer set search_path = public as $$
declare
  v_account uuid;
  v_before integer;
  v_after integer;
  v_actor uuid := coalesce(p_actor, auth.uid());
begin
  select w.account_id into v_account from public.wms_warehouses w where w.id = p_warehouse_id;
  if v_account is null or not exists (select 1 from public.accounts a where a.id = v_account) then
    return query select 0, 0;
    return;
  end if;
  insert into public.wms_general_stock(warehouse_id, barcode, account_id, quantity)
  values (p_warehouse_id, p_barcode, v_account, 0)
  on conflict (warehouse_id, barcode) do nothing;
  select s.quantity into v_before from public.wms_general_stock s
  where s.warehouse_id = p_warehouse_id and s.barcode = p_barcode for update;
  v_after := greatest(0, coalesce(p_replace, v_before + coalesce(p_delta, 0)));
  if v_after <> v_before then
    update public.wms_general_stock s set quantity = v_after, updated_at = now()
    where s.warehouse_id = p_warehouse_id and s.barcode = p_barcode;
  end if;
  if v_after <> v_before or p_event in ('manual_add', 'manual_replace', 'fbs_scan', 'fbs_return') then
    insert into public.wms_general_stock_history(
      account_id, warehouse_id, barcode, event_type, old_quantity, new_quantity,
      actor_user_id, actor_name, device_name, timezone, details
    ) values (
      v_account, p_warehouse_id, p_barcode, p_event, v_before, v_after,
      v_actor,
      (select coalesce(nullif(btrim(p.full_name), ''), u.email::text) from auth.users u left join public.profiles p on p.user_id = u.id where u.id = v_actor),
      p_device, p_timezone, coalesce(p_details, '{}'::jsonb)
    );
  end if;
  return query select v_before, v_after;
end $$;
revoke all on function public.wms_general_stock_apply(uuid, text, integer, text, jsonb, uuid, text, text, integer) from public, anon, authenticated;

create or replace function public.wms_general_stock_sync_item(p_item_id uuid, p_event text, p_silent boolean default false)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_old public.wms_general_stock_sources%rowtype;
  v_new public.wms_general_stock_sources%rowtype;
  v_has_old boolean;
  v_has_new boolean;
  v_details jsonb;
begin
  select * into v_old from public.wms_general_stock_sources where box_item_id = p_item_id for update;
  v_has_old := found;
  select * into v_new from public.wms_general_stock_box_view where box_item_id = p_item_id;
  v_has_new := found;

  if v_has_old and v_has_new and v_old.warehouse_id = v_new.warehouse_id and v_old.barcode = v_new.barcode then
    if v_old.quantity = v_new.quantity and v_old.box_id = v_new.box_id and v_old.supply_id = v_new.supply_id and v_old.batch_id = v_new.batch_id then
      return;
    end if;
    if not p_silent and v_old.quantity <> v_new.quantity then
      perform public.wms_general_stock_apply(v_new.warehouse_id, v_new.barcode, v_new.quantity - v_old.quantity, p_event,
        jsonb_build_object('box_id', v_new.box_id, 'batch_id', v_new.batch_id));
    end if;
  elsif not p_silent then
    if v_has_old and v_old.quantity <> 0 then
      v_details := jsonb_build_object('box_id', v_old.box_id, 'batch_id', v_old.batch_id);
      perform public.wms_general_stock_apply(v_old.warehouse_id, v_old.barcode, -v_old.quantity, p_event, v_details);
    end if;
    if v_has_new and v_new.quantity <> 0 then
      v_details := jsonb_build_object('box_id', v_new.box_id, 'batch_id', v_new.batch_id);
      perform public.wms_general_stock_apply(v_new.warehouse_id, v_new.barcode, v_new.quantity, p_event, v_details);
    end if;
  end if;

  if v_has_new then
    insert into public.wms_general_stock_sources(box_item_id, box_id, supply_id, batch_id, warehouse_id, barcode, quantity)
    values (v_new.box_item_id, v_new.box_id, v_new.supply_id, v_new.batch_id, v_new.warehouse_id, v_new.barcode, v_new.quantity)
    on conflict (box_item_id) do update set
      box_id = excluded.box_id, supply_id = excluded.supply_id, batch_id = excluded.batch_id,
      warehouse_id = excluded.warehouse_id, barcode = excluded.barcode, quantity = excluded.quantity;
  elsif v_has_old then
    delete from public.wms_general_stock_sources where box_item_id = p_item_id;
  end if;
end $$;
revoke all on function public.wms_general_stock_sync_item(uuid, text, boolean) from public, anon, authenticated;

create or replace function public.wms_general_stock_sync_scope(p_kind text, p_id uuid, p_event text)
returns void language plpgsql security definer set search_path = public as $$
declare v_item uuid;
begin
  if p_id is null then return; end if;
  for v_item in
    select ids.id from (
      select s.box_item_id as id from public.wms_general_stock_sources s where p_kind = 'box' and s.box_id = p_id
      union select s.box_item_id from public.wms_general_stock_sources s where p_kind = 'supply' and s.supply_id = p_id
      union select s.box_item_id from public.wms_general_stock_sources s where p_kind = 'batch' and s.batch_id = p_id
      union select i.id from public.fulfillment_box_items i where p_kind = 'box' and i.box_id = p_id
      union select i.id from public.fulfillment_boxes b join public.fulfillment_box_items i on i.box_id = b.id
        where p_kind = 'supply' and b.supply_id = p_id
      union select i.id from public.fulfillment_supplies su join public.fulfillment_boxes b on b.supply_id = su.id
        join public.fulfillment_box_items i on i.box_id = b.id
        where p_kind = 'batch' and su.batch_id = p_id
    ) ids order by ids.id
  loop
    perform public.wms_general_stock_sync_item(v_item, p_event, false);
  end loop;
end $$;
revoke all on function public.wms_general_stock_sync_scope(text, uuid, text) from public, anon, authenticated;

create or replace function public.wms_general_stock_track()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_ctx text;
begin
  if tg_table_name = 'fulfillment_box_items' then
    get diagnostics v_ctx = pg_context;
    -- Списание и возврат из короба обычным режимом FBS общий остаток не меняют.
    perform public.wms_general_stock_sync_item(
      case when tg_op = 'DELETE' then old.id else new.id end,
      'box_item',
      v_ctx ~ '(reserve_fbs_order_from_box|receive_fbs_order_bound_stock)\('
    );
  elsif tg_table_name = 'fulfillment_boxes' then
    perform public.wms_general_stock_sync_scope('box', new.id, 'box_move');
  elsif tg_table_name = 'fulfillment_supplies' then
    perform public.wms_general_stock_sync_scope('supply', new.id, 'box_move');
  elsif tg_table_name = 'fulfillment_batches' then
    perform public.wms_general_stock_sync_scope('batch', new.id,
      case when new.status = 'cancelled' or new.deleted_at is not null then 'batch_cancel' else 'batch_warehouse' end);
  elsif tg_table_name = 'wms_cell_items' then
    if tg_op <> 'INSERT' and old.fulfillment_box_id is not null then
      perform public.wms_general_stock_sync_scope('box', old.fulfillment_box_id, 'box_move');
    end if;
    if tg_op <> 'DELETE' and new.fulfillment_box_id is not null
       and (tg_op = 'INSERT' or new.fulfillment_box_id is distinct from old.fulfillment_box_id) then
      perform public.wms_general_stock_sync_scope('box', new.fulfillment_box_id, 'box_move');
    end if;
  elsif tg_table_name = 'trip_lines' then
    if tg_op <> 'INSERT' and old.fulfillment_supply_id is not null then
      perform public.wms_general_stock_sync_scope('supply', old.fulfillment_supply_id, 'shipment');
    end if;
    if tg_op <> 'DELETE' and new.fulfillment_supply_id is not null
       and (tg_op = 'INSERT' or new.fulfillment_supply_id is distinct from old.fulfillment_supply_id) then
      perform public.wms_general_stock_sync_scope('supply', new.fulfillment_supply_id, 'shipment');
    end if;
  end if;
  return null;
end $$;
revoke all on function public.wms_general_stock_track() from public, anon, authenticated;

-- Начальное значение: текущая сумма по коробам.
do $$ begin
  if not exists (select 1 from pg_trigger where tgname = 'zz_wms_general_stock_box_items') then
    lock table public.fulfillment_box_items in share row exclusive mode;
    insert into public.wms_general_stock_sources(box_item_id, box_id, supply_id, batch_id, warehouse_id, barcode, quantity)
    select box_item_id, box_id, supply_id, batch_id, warehouse_id, barcode, quantity from public.wms_general_stock_box_view
    on conflict (box_item_id) do nothing;
    insert into public.wms_general_stock(warehouse_id, barcode, account_id, quantity)
    select s.warehouse_id, s.barcode, w.account_id, sum(s.quantity)::integer
    from public.wms_general_stock_sources s
    join public.wms_warehouses w on w.id = s.warehouse_id
    group by s.warehouse_id, s.barcode, w.account_id
    on conflict (warehouse_id, barcode) do nothing;
  end if;
end $$;

drop trigger if exists zz_wms_general_stock_box_items on public.fulfillment_box_items;
create trigger zz_wms_general_stock_box_items after insert or delete or update of qty, barcode, box_id
  on public.fulfillment_box_items for each row execute function public.wms_general_stock_track();

drop trigger if exists zz_wms_general_stock_boxes on public.fulfillment_boxes;
create trigger zz_wms_general_stock_boxes after update of supply_id on public.fulfillment_boxes
  for each row when (old.supply_id is distinct from new.supply_id) execute function public.wms_general_stock_track();

drop trigger if exists zz_wms_general_stock_supplies on public.fulfillment_supplies;
create trigger zz_wms_general_stock_supplies after update of batch_id on public.fulfillment_supplies
  for each row when (old.batch_id is distinct from new.batch_id) execute function public.wms_general_stock_track();

drop trigger if exists zz_wms_general_stock_batches on public.fulfillment_batches;
create trigger zz_wms_general_stock_batches after update of status, deleted_at, wms_warehouse_id on public.fulfillment_batches
  for each row when (old.status is distinct from new.status or old.deleted_at is distinct from new.deleted_at
    or old.wms_warehouse_id is distinct from new.wms_warehouse_id)
  execute function public.wms_general_stock_track();

drop trigger if exists zz_wms_general_stock_cells on public.wms_cell_items;
create trigger zz_wms_general_stock_cells after insert or delete or update of cell_id, fulfillment_box_id on public.wms_cell_items
  for each row execute function public.wms_general_stock_track();

drop trigger if exists zz_wms_general_stock_trips on public.trip_lines;
create trigger zz_wms_general_stock_trips after insert or delete or update of status, fulfillment_supply_id on public.trip_lines
  for each row execute function public.wms_general_stock_track();

create or replace function public.wms_general_stock_can_manage(p_account_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.account_members m
    where m.account_id = p_account_id and m.user_id = auth.uid()
      and (m.role in ('owner', 'admin') or exists (
        select 1 from public.role_assignments ra join public.roles r on r.id = ra.role_id
        where ra.account_id = p_account_id and ra.user_id = auth.uid()
          and coalesce((r.permissions->>'wms_general_stock_manage')::boolean, false)
      ))
  );
$$;

create or replace function public.get_wms_general_stock(p_warehouse_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_account uuid;
begin
  select account_id into v_account from public.wms_warehouses where id = p_warehouse_id;
  if v_account is null or not exists (select 1 from public.account_members m where m.account_id = v_account and m.user_id = auth.uid()) then
    raise exception 'Нет доступа к общему остатку этого склада';
  end if;
  return jsonb_build_object(
    'can_manage', public.wms_general_stock_can_manage(v_account),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object('barcode', s.barcode, 'quantity', s.quantity, 'updated_at', s.updated_at) order by s.barcode)
      from public.wms_general_stock s where s.warehouse_id = p_warehouse_id
    ), '[]'::jsonb),
    'catalog', coalesce((
      select jsonb_agg(c.product order by c.name, c.id)
      from (
        select p.id, coalesce(p.name, '') as name, jsonb_build_object(
          'id', p.id, 'store_id', p.store_id, 'store_name', st.name, 'nm_id', p.nm_id,
          'name', p.name, 'vendor_code', p.vendor_code, 'brand', p.brand, 'color', p.color,
          'photo_url', case when jsonb_typeof(p.photos) = 'array' and jsonb_array_length(p.photos) > 0
            then coalesce(p.photos->0->>'c246x328', p.photos->0->>'big') end,
          'sizes', coalesce((
            select jsonb_agg(jsonb_build_object(
              'size', coalesce(nullif(sz->>'techSize', ''), '-'),
              'skus', sz->'skus'
            ))
            from jsonb_array_elements(case when jsonb_typeof(p.sizes) = 'array' then p.sizes else '[]'::jsonb end) sz
            where jsonb_typeof(sz->'skus') = 'array' and jsonb_array_length(sz->'skus') > 0
          ), '[]'::jsonb)
        ) as product
        from public.products p
        join public.stores st on st.id = p.store_id and st.deleted_at is null
        where p.account_id = v_account
      ) c
    ), '[]'::jsonb)
  );
end $$;

create or replace function public.update_wms_general_stock(
  p_warehouse_id uuid, p_mode text, p_items jsonb, p_source text default 'catalog',
  p_device_name text default null, p_timezone text default null
) returns integer language plpgsql security definer set search_path = public as $$
declare
  v_account uuid;
  v_row record;
  v_count integer := 0;
begin
  select account_id into v_account from public.wms_warehouses where id = p_warehouse_id;
  if v_account is null or not public.wms_general_stock_can_manage(v_account) then
    raise exception 'Нет права изменять общий остаток склада';
  end if;
  if p_mode not in ('add', 'replace') then raise exception 'Неизвестное действие'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'Нет строк для сохранения'; end if;
  if exists (
    select 1 from jsonb_array_elements(p_items) e
    where char_length(btrim(coalesce(e->>'barcode', ''))) not between 1 and 200
       or coalesce(e->>'quantity', '') !~ '^[0-9]{1,7}$'
  ) then raise exception 'Проверьте баркоды и количество'; end if;
  if p_mode = 'replace' and (
    select count(*) <> count(distinct btrim(e->>'barcode')) from jsonb_array_elements(p_items) e
  ) then raise exception 'Для замены каждый баркод укажите один раз'; end if;

  for v_row in
    select btrim(e->>'barcode') as barcode, sum((e->>'quantity')::integer)::integer as qty
    from jsonb_array_elements(p_items) e group by 1 order by 1
  loop
    perform public.wms_general_stock_apply(
      p_warehouse_id, v_row.barcode,
      case when p_mode = 'add' then v_row.qty else 0 end,
      case when p_mode = 'add' then 'manual_add' else 'manual_replace' end,
      jsonb_build_object('source', left(coalesce(p_source, ''), 20), 'input', v_row.qty),
      auth.uid(), left(p_device_name, 80), left(p_timezone, 80),
      case when p_mode = 'replace' then v_row.qty end
    );
    v_count := v_count + 1;
  end loop;
  return v_count;
end $$;

create or replace function public.get_wms_general_stock_history(p_warehouse_id uuid, p_from timestamptz, p_to timestamptz)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_account uuid;
begin
  select account_id into v_account from public.wms_warehouses where id = p_warehouse_id;
  if v_account is null or not exists (select 1 from public.account_members m where m.account_id = v_account and m.user_id = auth.uid()) then
    raise exception 'Нет доступа к архиву общего остатка';
  end if;
  return coalesce((
    select jsonb_agg(to_jsonb(h) order by h.occurred_at desc, h.id desc)
    from (
      select * from public.wms_general_stock_history
      where warehouse_id = p_warehouse_id and occurred_at >= p_from and occurred_at < p_to
      order by occurred_at desc, id desc limit 1000
    ) h
  ), '[]'::jsonb);
end $$;

create or replace function public.get_fbs_general_stock(p_account_id uuid, p_store_id uuid, p_wms_warehouse_id uuid)
returns table(chrt_id bigint, quantity integer)
language plpgsql stable security definer set search_path = public as $$
begin
  if not exists (select 1 from public.stores st where st.id = p_store_id and st.account_id = p_account_id
      and public.fbs_can_access_store(st.id, 'fbs_view')) then
    raise exception 'Нет доступа к FBS-остаткам этого магазина';
  end if;
  if not exists (select 1 from public.wms_warehouses w where w.id = p_wms_warehouse_id and w.account_id = p_account_id) then
    raise exception 'Склад ELESTET не найден';
  end if;
  return query
  select nullif(coalesce(sz->>'chrtID', sz->>'chrtId'), '')::bigint,
    coalesce((
      select sum(s.quantity)::integer from public.wms_general_stock s
      where s.warehouse_id = p_wms_warehouse_id
        and s.barcode in (select jsonb_array_elements_text(case when jsonb_typeof(sz->'skus') = 'array' then sz->'skus' else '[]'::jsonb end))
    ), 0)
  from public.products p
  cross join lateral jsonb_array_elements(case when jsonb_typeof(p.sizes) = 'array' then p.sizes else '[]'::jsonb end) sz
  where p.account_id = p_account_id and p.store_id = p_store_id
    and nullif(coalesce(sz->>'chrtID', sz->>'chrtId'), '') is not null;
end $$;

revoke all on function public.wms_general_stock_can_manage(uuid) from public, anon;
revoke all on function public.get_wms_general_stock(uuid) from public, anon;
revoke all on function public.update_wms_general_stock(uuid, text, jsonb, text, text, text) from public, anon;
revoke all on function public.get_wms_general_stock_history(uuid, timestamptz, timestamptz) from public, anon;
revoke all on function public.get_fbs_general_stock(uuid, uuid, uuid) from public, anon;
grant execute on function public.wms_general_stock_can_manage(uuid) to authenticated;
grant execute on function public.get_wms_general_stock(uuid) to authenticated;
grant execute on function public.update_wms_general_stock(uuid, text, jsonb, text, text, text) to authenticated;
grant execute on function public.get_wms_general_stock_history(uuid, timestamptz, timestamptz) to authenticated;
grant execute on function public.get_fbs_general_stock(uuid, uuid, uuid) to authenticated;
