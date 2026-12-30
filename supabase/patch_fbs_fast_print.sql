-- FBS: режим «Быстрая печать», правила работы и архив работ сканера.

alter table public.fbs_marking_sessions
  add column if not exists last_activity_at timestamptz,
  add column if not exists released_at timestamptz,
  add column if not exists released_by uuid,
  add column if not exists released_user_id uuid,
  add column if not exists released_device_id text,
  add column if not exists pending_fast_print boolean not null default false,
  add column if not exists timezone text;

update public.fbs_marking_sessions set last_activity_at = coalesce(last_seen_at, started_at) where last_activity_at is null;
alter table public.fbs_marking_sessions alter column last_activity_at set default now();

alter table public.fbs_marking_pairs
  add column if not exists source text not null default 'elestet',
  add column if not exists fast_print boolean not null default false,
  add column if not exists local_only boolean not null default false,
  add column if not exists replace_sgtin text,
  add column if not exists printed_at timestamptz,
  add column if not exists print_count integer not null default 0,
  add column if not exists stock_warehouse_id uuid,
  add column if not exists stock_warehouse_name text,
  add column if not exists stock_barcode text,
  add column if not exists stock_before integer,
  add column if not exists stock_after integer,
  add column if not exists device_name text;

alter table public.fbs_marking_pairs drop constraint if exists fbs_marking_pairs_source_check;
alter table public.fbs_marking_pairs add constraint fbs_marking_pairs_source_check check (source in ('elestet', 'wb'));
create index if not exists fbs_marking_pairs_account_sgtin_idx on public.fbs_marking_pairs(account_id, sgtin) where status <> 'cancelled';

-- КИЗ, привязанные в кабинете WB.
create table if not exists public.fbs_wb_kiz_pairs (
  account_id uuid not null references public.accounts(id) on delete cascade,
  store_id uuid not null references public.stores(id) on delete cascade,
  order_id text not null,
  sgtin text not null,
  source text not null default 'wb' check (source = 'wb'),
  observed_at timestamptz not null default now(),
  primary key (store_id, order_id)
);
create index if not exists fbs_wb_kiz_pairs_sgtin_idx on public.fbs_wb_kiz_pairs(account_id, sgtin);
alter table public.fbs_wb_kiz_pairs enable row level security;
drop policy if exists fbs_wb_kiz_pairs_read on public.fbs_wb_kiz_pairs;
create policy fbs_wb_kiz_pairs_read on public.fbs_wb_kiz_pairs for select to authenticated
  using (public.fbs_can_access_store(store_id, 'fbs_view'));
revoke all on public.fbs_wb_kiz_pairs from anon, authenticated;
grant select on public.fbs_wb_kiz_pairs to authenticated;

create or replace function public.record_fbs_wb_kiz_pairs(p_account_id uuid, p_store_id uuid, p_rows jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  insert into public.fbs_wb_kiz_pairs(account_id, store_id, order_id, sgtin, observed_at)
  select p_account_id, p_store_id, r.order_id, public.normalize_fbs_kiz(r.sgtin), now()
  from jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb)) as r(order_id text, sgtin text)
  where coalesce(r.order_id, '') <> '' and coalesce(r.sgtin, '') <> ''
    and not exists (
      select 1 from public.fbs_marking_pairs p
      where p.store_id = p_store_id and p.order_id = r.order_id and p.status <> 'cancelled'
    )
  on conflict (store_id, order_id) do update set sgtin = excluded.sgtin, observed_at = excluded.observed_at
  where fbs_wb_kiz_pairs.sgtin is distinct from excluded.sgtin;
end $$;
revoke all on function public.record_fbs_wb_kiz_pairs(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.record_fbs_wb_kiz_pairs(uuid, uuid, jsonb) to service_role;

-- Настройки сканера за аккаунтом пользователя.
create table if not exists public.fbs_scanner_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  settings jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.fbs_scanner_settings enable row level security;
revoke all on public.fbs_scanner_settings from anon, authenticated;

alter table public.fbs_outsource_access
  add column if not exists general_stock_warehouse_id uuid references public.wms_warehouses(id) on delete set null;

create or replace function public.fbs_fast_print_cancelled(p_supplier text, p_wb text)
returns boolean language sql immutable as $$
  select coalesce(lower(p_supplier), '') in ('cancel', 'canceled', 'cancelled', 'cancel_carrier')
    or coalesce(lower(p_wb), '') in ('canceled', 'cancelled', 'declined_by_client', 'canceled_by_client', 'canceled_by_carrier');
$$;

create or replace function public.fbs_user_label(p_user_id uuid)
returns text language sql stable security definer set search_path = public as $$
  select coalesce(nullif(btrim(p.full_name), ''), u.email::text, 'Сотрудник')
  from auth.users u left join public.profiles p on p.user_id = u.id where u.id = p_user_id;
$$;
revoke all on function public.fbs_user_label(uuid) from public, anon, authenticated;

create or replace function public.fbs_can_release_work(p_store_id uuid)
returns boolean language plpgsql stable security definer set search_path = public as $$
declare v_account uuid; v_role text;
begin
  if auth.uid() is null then return false; end if;
  select account_id into v_account from public.stores where id = p_store_id;
  if v_account is null then return false; end if;
  if exists (select 1 from public.profiles p where p.user_id = auth.uid() and p.platform_role in ('support', 'admin', 'superadmin')) then
    return true;
  end if;
  select m.role into v_role from public.account_members m where m.account_id = v_account and m.user_id = auth.uid() limit 1;
  if v_role in ('owner', 'admin') then return true; end if;
  return v_role is not null and exists (
    select 1 from public.role_assignments ra join public.roles r on r.id = ra.role_id
    where ra.account_id = v_account and ra.user_id = auth.uid()
      and coalesce((r.permissions->>'fbs_work_release')::boolean, false)
      and (r.fbs_store_ids is null or p_store_id = any(r.fbs_store_ids))
  );
end $$;

-- Склад ELESTET для списания: свои сотрудники выбирают сами, аутсорсу задаёт владелец.
create or replace function public.fbs_fast_print_stock_context(p_user_id uuid, p_store_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_account uuid;
  v_outsource boolean := false;
  v_warehouse uuid;
  v_name text;
  v_choice text;
begin
  select account_id into v_account from public.stores where id = p_store_id;
  if exists (select 1 from public.account_members m where m.account_id = v_account and m.user_id = p_user_id) then
    select s.settings->'stock_warehouses'->>v_account::text into v_choice
    from public.fbs_scanner_settings s where s.user_id = p_user_id;
    if v_choice ~ '^[0-9a-f-]{36}$' then v_warehouse := v_choice::uuid; end if;
  else
    v_outsource := true;
    select a.general_stock_warehouse_id into v_warehouse
    from public.fbs_outsource_access a
    join public.outsource_partners c on c.id = a.connection_id and c.status = 'accepted'
    join public.account_members m on m.account_id = a.executor_account_id and m.user_id = p_user_id
    where a.client_account_id = v_account and a.enabled and p_store_id = any(a.store_ids)
    order by a.updated_at desc limit 1;
  end if;
  select w.name into v_name from public.wms_warehouses w where w.id = v_warehouse and w.account_id = v_account;
  if v_name is null then v_warehouse := null; end if;
  return jsonb_build_object('outsource', v_outsource, 'warehouse_id', v_warehouse, 'warehouse_name', v_name);
end $$;
revoke all on function public.fbs_fast_print_stock_context(uuid, uuid) from public, anon, authenticated;

create or replace function public.get_fbs_scanner_settings(p_store_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_account uuid; v_stock jsonb;
begin
  if not public.fbs_can_access_store(p_store_id, 'fbs_assembly') then raise exception 'Нет доступа к сканированию этого магазина'; end if;
  select account_id into v_account from public.stores where id = p_store_id;
  v_stock := public.fbs_fast_print_stock_context(auth.uid(), p_store_id);
  return jsonb_build_object(
    'settings', coalesce((select settings from public.fbs_scanner_settings where user_id = auth.uid()), '{}'::jsonb),
    'stock', v_stock,
    'warehouses', case when (v_stock->>'outsource')::boolean then '[]'::jsonb else coalesce((
      select jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name) order by w.name)
      from public.wms_warehouses w where w.account_id = v_account
    ), '[]'::jsonb) end,
    'can_release', public.fbs_can_release_work(p_store_id),
    'user_id', auth.uid()
  );
end $$;

create or replace function public.save_fbs_scanner_settings(p_store_id uuid, p_patch jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_account uuid;
  v_cur jsonb;
  v_store jsonb;
  v_key text;
  v_val jsonb;
begin
  if not public.fbs_can_access_store(p_store_id, 'fbs_assembly') then raise exception 'Нет доступа к сканированию этого магазина'; end if;
  if jsonb_typeof(p_patch) <> 'object' then raise exception 'Некорректные настройки'; end if;
  select account_id into v_account from public.stores where id = p_store_id;
  insert into public.fbs_scanner_settings(user_id) values (auth.uid()) on conflict (user_id) do nothing;
  select settings into v_cur from public.fbs_scanner_settings where user_id = auth.uid() for update;

  if p_patch ? 'scanner_mode' and p_patch->>'scanner_mode' in ('classic', 'fast') then
    v_cur := v_cur || jsonb_build_object('scanner_mode', p_patch->>'scanner_mode');
  end if;
  if p_patch ? 'print_mode' and p_patch->>'print_mode' in ('button', 'auto') then
    v_cur := v_cur || jsonb_build_object('print_mode', p_patch->>'print_mode');
  end if;
  if p_patch ? 'stock_warehouse' then
    if not exists (select 1 from public.account_members m where m.account_id = v_account and m.user_id = auth.uid()) then
      raise exception 'Склад учёта задаёт владелец компании';
    end if;
    v_key := coalesce(p_patch->>'stock_warehouse', 'none');
    if v_key <> 'none' and not exists (select 1 from public.wms_warehouses w where w.id::text = v_key and w.account_id = v_account) then
      raise exception 'Склад ELESTET не найден';
    end if;
    v_cur := v_cur || jsonb_build_object('stock_warehouses',
      coalesce(v_cur->'stock_warehouses', '{}'::jsonb) || jsonb_build_object(v_account::text, v_key));
  end if;

  v_store := coalesce(v_cur->'stores'->p_store_id::text, '{}'::jsonb);
  if p_patch ? 'include_new' then v_store := v_store || jsonb_build_object('include_new', coalesce((p_patch->>'include_new')::boolean, true)); end if;
  if p_patch ? 'supply_id' then v_store := v_store || jsonb_build_object('supply_id', left(coalesce(p_patch->>'supply_id', ''), 100)); end if;
  if p_patch ? 'wb_warehouse_id' then v_store := v_store || jsonb_build_object('wb_warehouse_id', left(coalesce(p_patch->>'wb_warehouse_id', ''), 30)); end if;
  if p_patch ? 'last_supply' then
    v_val := p_patch->'last_supply';
    v_store := v_store || jsonb_build_object('last_supplies',
      coalesce(v_store->'last_supplies', '{}'::jsonb) || jsonb_build_object(left(v_val->>'warehouse_id', 30), left(v_val->>'supply_id', 100)));
  end if;
  v_cur := v_cur || jsonb_build_object('stores', coalesce(v_cur->'stores', '{}'::jsonb) || jsonb_build_object(p_store_id::text, v_store));

  update public.fbs_scanner_settings set settings = v_cur, updated_at = now() where user_id = auth.uid();
  return public.get_fbs_scanner_settings(p_store_id);
end $$;

-- Аутсорс: склад списания.
create or replace function public.get_fbs_outsource_stock(p_connection_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_conn public.outsource_partners%rowtype;
begin
  select * into v_conn from public.outsource_partners where id = p_connection_id;
  if not found or not exists (select 1 from public.account_members m where m.account_id = v_conn.requester_id and m.user_id = auth.uid()) then
    raise exception 'Нет доступа';
  end if;
  return jsonb_build_object(
    'warehouse_id', (select a.general_stock_warehouse_id from public.fbs_outsource_access a where a.connection_id = p_connection_id),
    'warehouses', coalesce((select jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name) order by w.name)
      from public.wms_warehouses w where w.account_id = v_conn.requester_id), '[]'::jsonb)
  );
end $$;

create or replace function public.save_fbs_outsource_stock(p_connection_id uuid, p_warehouse_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_conn public.outsource_partners%rowtype;
begin
  select * into v_conn from public.outsource_partners where id = p_connection_id;
  if not found or not exists (select 1 from public.account_members m where m.account_id = v_conn.requester_id
      and m.user_id = auth.uid() and m.role in ('owner', 'admin')) then
    raise exception 'Настраивать аутсорс-доступ может только владелец или администратор';
  end if;
  if p_warehouse_id is not null and not exists (select 1 from public.wms_warehouses w where w.id = p_warehouse_id and w.account_id = v_conn.requester_id) then
    raise exception 'Склад ELESTET не найден';
  end if;
  update public.fbs_outsource_access set general_stock_warehouse_id = p_warehouse_id, updated_at = now()
  where connection_id = p_connection_id;
  if not found then raise exception 'Сначала сохраните доступ к FBS'; end if;
end $$;

-- Триггеры сессий и пар.
create or replace function public.fbs_marking_session_activity()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.pending_order_id is null then new.pending_fast_print := false; end if;
  if new.pending_order_id is distinct from old.pending_order_id
     or new.pending_product_barcode is distinct from old.pending_product_barcode
     or new.active_box_id is distinct from old.active_box_id
     or new.status is distinct from old.status
     or new.created_by is distinct from old.created_by
     or new.device_id is distinct from old.device_id then
    new.last_activity_at := now();
  end if;
  return new;
end $$;
drop trigger if exists fbs_marking_session_activity_trigger on public.fbs_marking_sessions;
create trigger fbs_marking_session_activity_trigger before update on public.fbs_marking_sessions
  for each row execute function public.fbs_marking_session_activity();

create or replace function public.fbs_marking_pair_activity()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('app.fbs_system_change', true), '') = '1' then return null; end if;
  update public.fbs_marking_sessions set last_activity_at = now()
  where id = case when tg_op = 'DELETE' then old.session_id else new.session_id end;
  return null;
end $$;
drop trigger if exists fbs_marking_pair_activity_trigger on public.fbs_marking_pairs;
create trigger fbs_marking_pair_activity_trigger after insert or update or delete on public.fbs_marking_pairs
  for each row execute function public.fbs_marking_pair_activity();

create or replace function public.fbs_marking_pair_defaults()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.device_name is null then
    select s.device_name into new.device_name from public.fbs_marking_sessions s where s.id = new.session_id;
  end if;
  return new;
end $$;
drop trigger if exists fbs_marking_pair_defaults_trigger on public.fbs_marking_pairs;
create trigger fbs_marking_pair_defaults_trigger before insert on public.fbs_marking_pairs
  for each row execute function public.fbs_marking_pair_defaults();

create or replace function public.fbs_marking_history_timezone()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_tz text;
begin
  if new.session_id is not null and not (coalesce(new.event_data, '{}'::jsonb) ? 'timezone') then
    select s.timezone into v_tz from public.fbs_marking_sessions s where s.id = new.session_id;
    if v_tz is not null then new.event_data := coalesce(new.event_data, '{}'::jsonb) || jsonb_build_object('timezone', v_tz); end if;
  end if;
  return new;
end $$;
drop trigger if exists fbs_marking_history_timezone_trigger on public.fbs_marking_history;
create trigger fbs_marking_history_timezone_trigger before insert on public.fbs_marking_history
  for each row execute function public.fbs_marking_history_timezone();

create or replace function public.set_fbs_marking_timezone(p_session_id uuid, p_device_id text, p_timezone text)
returns void language sql security definer set search_path = public as $$
  update public.fbs_marking_sessions set timezone = left(nullif(btrim(p_timezone), ''), 80)
  where id = p_session_id and created_by = auth.uid() and device_id = p_device_id
    and timezone is distinct from left(nullif(btrim(p_timezone), ''), 80);
$$;

-- Возврат остатка при отмене пары.
create or replace function public.fbs_fast_print_return_stock()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_res record; v_session public.fbs_marking_sessions%rowtype;
begin
  if old.replace_sgtin is not null and coalesce(current_setting('app.fbs_wb_cleared', true), '') <> '1' then
    raise exception 'Пара заказа №% уже была отправлена в WB. Отмените её в режиме «Быстрая печать»', old.order_id;
  end if;
  if old.fast_print and old.status <> 'cancelled' and old.stock_warehouse_id is not null
     and coalesce(old.stock_before, 0) > coalesce(old.stock_after, 0) then
    select * into v_session from public.fbs_marking_sessions where id = old.session_id;
    select * into v_res from public.wms_general_stock_apply(old.stock_warehouse_id, old.stock_barcode, 1, 'fbs_return',
      jsonb_build_object('order_id', old.order_id, 'pair_id', old.id),
      coalesce(auth.uid(), nullif(current_setting('app.fbs_actor', true), '')::uuid, v_session.created_by),
      v_session.device_name, v_session.timezone);
    perform public.fbs_append_marking_history('stock_returned', jsonb_build_object(
      'account_id', old.account_id, 'store_id', old.store_id, 'session_id', old.session_id,
      'pair_id', old.id, 'order_id', old.order_id,
      'actor_user_id', coalesce(auth.uid(), nullif(current_setting('app.fbs_actor', true), '')::uuid, v_session.created_by),
      'event_data', jsonb_build_object('warehouse_name', old.stock_warehouse_name, 'barcode', old.stock_barcode,
        'stock_before', v_res.before_qty, 'stock_after', v_res.after_qty)));
  end if;
  return old;
end $$;
drop trigger if exists fbs_fast_print_return_stock_trigger on public.fbs_marking_pairs;
create trigger fbs_fast_print_return_stock_trigger after delete on public.fbs_marking_pairs
  for each row execute function public.fbs_fast_print_return_stock();

-- Отмена заказа освобождает КИЗ пары быстрой печати.
create or replace function public.fbs_fast_print_order_cancelled()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_pair public.fbs_marking_pairs%rowtype;
begin
  select * into v_pair from public.fbs_marking_pairs p
  where p.store_id = new.store_id and p.order_id = new.wb_order_id and p.fast_print
    and p.status in ('draft', 'error', 'sent')
  for update;
  if v_pair.id is null then return null; end if;
  perform set_config('app.fbs_system_change', '1', true);
  update public.fbs_marking_pairs
  set status = 'cancelled', error = 'Заказ отменён. КИЗ освобождён.', updated_at = now()
  where id = v_pair.id;
  perform public.fbs_append_marking_history('kiz_released_on_cancel', jsonb_build_object(
    'session_id', v_pair.session_id, 'pair_id', v_pair.id, 'order_id', v_pair.order_id,
    'event_data', jsonb_build_object('sgtin', v_pair.sgtin, 'previous_status', v_pair.status,
      'supplier_status', new.supplier_status, 'wb_status', new.wb_system_status, 'wb_changed', false)));
  perform set_config('app.fbs_system_change', '', true);
  return null;
end $$;
drop trigger if exists fbs_fast_print_order_cancelled_trigger on public.fbs_orders;
create trigger fbs_fast_print_order_cancelled_trigger after update of supplier_status, wb_system_status on public.fbs_orders
  for each row when (
    (old.supplier_status is distinct from new.supplier_status or old.wb_system_status is distinct from new.wb_system_status)
    and public.fbs_fast_print_cancelled(new.supplier_status, new.wb_system_status)
    and not public.fbs_fast_print_cancelled(old.supplier_status, old.wb_system_status)
    and coalesce(old.wb_system_status, 'waiting') in ('waiting', 'new', '')
  ) execute function public.fbs_fast_print_order_cancelled();

-- Вспомогательная проверка своей сессии.
create or replace function public.fbs_own_marking_session(p_session_id uuid, p_device_id text)
returns public.fbs_marking_sessions language plpgsql security definer set search_path = public as $$
declare v_session public.fbs_marking_sessions%rowtype;
begin
  select * into v_session from public.fbs_marking_sessions
  where id = p_session_id and created_by = auth.uid() and device_id = p_device_id and released_at is null
  for update;
  if v_session.id is null or v_session.status not in ('active', 'partial') then
    raise exception 'Работа этого устройства не найдена или уже передана';
  end if;
  if not public.fbs_can_access_store(v_session.store_id, 'fbs_assembly') then
    raise exception 'Нет доступа к сканированию этого магазина';
  end if;
  if v_session.device_identity_required and not v_session.device_named then
    raise exception 'Сначала присвойте имя устройству';
  end if;
  return v_session;
end $$;
revoke all on function public.fbs_own_marking_session(uuid, text) from public, anon, authenticated;

create or replace function public.fbs_fast_print_order_json(o public.fbs_orders)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'order_id', o.wb_order_id, 'supplier_status', o.supplier_status, 'supply_id', o.supply_id,
    'supply_name', (select s.name from public.fbs_supplies s where s.store_id = o.store_id and s.wb_supply_id = o.supply_id),
    'warehouse_id', o.warehouse_id, 'office_id', o.data->>'officeId',
    'cargo_type', o.data->>'cargoType', 'cross_border_type', o.data->>'crossBorderType',
    'is_b2b', coalesce(o.data->'options'->>'isB2B', o.data->>'isB2b'),
    'article', o.article, 'nm_id', o.nm_id, 'created_at', o.created_at
  );
$$;
revoke all on function public.fbs_fast_print_order_json(public.fbs_orders) from public, anon, authenticated;

-- Шаг 1: баркод.
create or replace function public.scan_fbs_fast_print_barcode(
  p_session_id uuid, p_device_id text, p_barcodes text[],
  p_include_new boolean default true, p_supply_id text default null,
  p_wb_warehouse_id integer default null, p_chosen_warehouse_id integer default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_session public.fbs_marking_sessions%rowtype;
  v_order public.fbs_orders%rowtype;
  v_barcode text;
  v_stage text;
  v_wh integer := coalesce(p_wb_warehouse_id, p_chosen_warehouse_id);
  v_warehouses jsonb;
  v_qr text;
  v_stock jsonb;
  v_qty integer;
  v_supply text := nullif(btrim(coalesce(p_supply_id, '')), '');
begin
  v_session := public.fbs_own_marking_session(p_session_id, p_device_id);
  if v_session.pending_order_id is not null or v_session.pending_product_barcode is not null then
    raise exception 'Сначала завершите или сбросьте текущую пару';
  end if;
  -- Одна очередь выбора заказа на магазин: два устройства не получат один заказ.
  perform pg_advisory_xact_lock(hashtextextended(v_session.store_id::text || ':fast-print', 0));

  foreach v_stage in array case when coalesce(p_include_new, true) then array['confirm', 'new'] else array['confirm'] end loop
    with candidates as (
      select o.wb_order_id, o.warehouse_id, o.created_at,
        (select b from unnest(p_barcodes) b where o.skus ? b limit 1) as barcode
      from public.fbs_orders o
      where o.store_id = v_session.store_id
        and o.is_in_latest_snapshot
        and o.supplier_status = v_stage
        and coalesce(o.wb_system_status, 'waiting') = 'waiting'
        and jsonb_typeof(o.skus) = 'array' and o.skus ?| p_barcodes
        and (v_wh is null or o.warehouse_id = v_wh)
        and (v_stage = 'new' or v_supply is null or o.supply_id = v_supply)
        and not exists (select 1 from public.fbs_marking_pairs p
          where p.store_id = o.store_id and p.order_id = o.wb_order_id and p.status <> 'cancelled')
        and not exists (select 1 from public.fbs_kiz_order_states k
          where k.store_id = o.store_id and k.order_id = o.wb_order_id and k.sent_to_wb)
        and not exists (select 1 from public.fbs_wb_kiz_pairs w
          where w.store_id = o.store_id and w.order_id = o.wb_order_id)
        and not exists (select 1 from public.fbs_marking_sessions s
          where s.store_id = o.store_id and s.id <> v_session.id and s.status in ('active', 'partial')
            and s.pending_order_id = o.wb_order_id and s.pending_locked_until > now())
    )
    select coalesce(jsonb_agg(jsonb_build_object('warehouse_id', c.warehouse_id, 'count', c.n) order by c.warehouse_id), '[]'::jsonb)
    into v_warehouses
    from (select warehouse_id, count(*) n from candidates group by warehouse_id) c;

    if jsonb_array_length(v_warehouses) = 0 then continue; end if;
    if v_wh is null and jsonb_array_length(v_warehouses) > 1 then
      return jsonb_build_object('result', 'choose_warehouse', 'stage', v_stage, 'warehouses', v_warehouses);
    end if;

    select o.* into v_order
    from public.fbs_orders o
    where o.store_id = v_session.store_id
      and o.is_in_latest_snapshot
      and o.supplier_status = v_stage
      and coalesce(o.wb_system_status, 'waiting') = 'waiting'
      and jsonb_typeof(o.skus) = 'array' and o.skus ?| p_barcodes
      and (v_wh is null or o.warehouse_id = v_wh)
      and (v_stage = 'new' or v_supply is null or o.supply_id = v_supply)
      and not exists (select 1 from public.fbs_marking_pairs p
        where p.store_id = o.store_id and p.order_id = o.wb_order_id and p.status <> 'cancelled')
      and not exists (select 1 from public.fbs_kiz_order_states k
        where k.store_id = o.store_id and k.order_id = o.wb_order_id and k.sent_to_wb)
      and not exists (select 1 from public.fbs_wb_kiz_pairs w
        where w.store_id = o.store_id and w.order_id = o.wb_order_id)
      and not exists (select 1 from public.fbs_marking_sessions s
        where s.store_id = o.store_id and s.id <> v_session.id and s.status in ('active', 'partial')
          and s.pending_order_id = o.wb_order_id and s.pending_locked_until > now())
    order by o.created_at asc nulls last, char_length(o.wb_order_id), o.wb_order_id
    limit 1;
    exit;
  end loop;

  if v_order.id is null then return jsonb_build_object('result', 'not_found'); end if;

  perform pg_advisory_xact_lock(hashtextextended(v_session.store_id::text || ':order:' || v_order.wb_order_id, 0));
  if exists (select 1 from public.fbs_marking_sessions s
      where s.store_id = v_session.store_id and s.id <> v_session.id and s.status in ('active', 'partial')
        and s.pending_order_id = v_order.wb_order_id and s.pending_locked_until > now()) then
    raise exception 'Заказ только что занят другим устройством. Отсканируйте баркод ещё раз';
  end if;

  select b into v_barcode from unnest(p_barcodes) b where v_order.skus ? b limit 1;
  select c.qr_value into v_qr from public.fbs_wb_qr_catalog c where c.store_id = v_session.store_id and c.order_id = v_order.wb_order_id;
  v_qr := coalesce(v_qr, 'fast-print:' || v_order.wb_order_id);

  update public.fbs_marking_sessions
  set pending_fast_print = true, pending_order_id = v_order.wb_order_id, pending_wb_qr = v_qr,
      pending_product_barcode = v_barcode, pending_locked_until = now() + interval '2 minutes',
      last_seen_at = now(), updated_at = now()
  where id = v_session.id;

  v_stock := public.fbs_fast_print_stock_context(auth.uid(), v_session.store_id);
  if v_stock->>'warehouse_id' is not null then
    select coalesce(sum(s.quantity), 0)::integer into v_qty from public.wms_general_stock s
    where s.warehouse_id = (v_stock->>'warehouse_id')::uuid
      and s.barcode in (select jsonb_array_elements_text(v_order.skus));
    v_stock := v_stock || jsonb_build_object('quantity', v_qty);
  end if;

  return jsonb_build_object('result', 'found', 'barcode', v_barcode, 'wb_qr', v_qr,
    'locked_until', now() + interval '2 minutes', 'order', public.fbs_fast_print_order_json(v_order), 'stock', v_stock);
end $$;

create or replace function public.get_fbs_fast_print_pending(p_session_id uuid, p_device_id text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_session public.fbs_marking_sessions%rowtype; v_order public.fbs_orders%rowtype; v_stock jsonb; v_qty integer;
begin
  v_session := public.fbs_own_marking_session(p_session_id, p_device_id);
  if not v_session.pending_fast_print or v_session.pending_order_id is null then return null; end if;
  select * into v_order from public.fbs_orders where store_id = v_session.store_id and wb_order_id = v_session.pending_order_id;
  if v_order.id is null then return null; end if;
  v_stock := public.fbs_fast_print_stock_context(auth.uid(), v_session.store_id);
  if v_stock->>'warehouse_id' is not null then
    select coalesce(sum(s.quantity), 0)::integer into v_qty from public.wms_general_stock s
    where s.warehouse_id = (v_stock->>'warehouse_id')::uuid
      and s.barcode in (select jsonb_array_elements_text(v_order.skus));
    v_stock := v_stock || jsonb_build_object('quantity', v_qty);
  end if;
  return jsonb_build_object('result', 'found', 'barcode', v_session.pending_product_barcode,
    'order', public.fbs_fast_print_order_json(v_order), 'stock', v_stock);
end $$;

create or replace function public.find_fbs_fast_print_kiz(p_store_id uuid, p_sgtin text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_account uuid; v_pair public.fbs_marking_pairs%rowtype; v_order public.fbs_orders%rowtype;
  v_sgtin text := public.normalize_fbs_kiz(coalesce(p_sgtin, ''));
begin
  if not public.fbs_can_access_store(p_store_id, 'fbs_assembly') then raise exception 'Нет доступа к сканированию этого магазина'; end if;
  select account_id into v_account from public.stores where id = p_store_id;
  select * into v_pair from public.fbs_marking_pairs
  where account_id = v_account and sgtin = v_sgtin and status <> 'cancelled' limit 1;
  if v_pair.id is null then return null; end if;
  select * into v_order from public.fbs_orders where store_id = v_pair.store_id and wb_order_id = v_pair.order_id;
  return jsonb_build_object('pair', to_jsonb(v_pair), 'same_store', v_pair.store_id = p_store_id,
    'supplier_status', v_order.supplier_status, 'wb_status', v_order.wb_system_status);
end $$;

-- Шаг 2: КИЗ.
create or replace function public.scan_fbs_fast_print_kiz(p_session_id uuid, p_device_id text, p_sgtin text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_session public.fbs_marking_sessions%rowtype;
  v_order public.fbs_orders%rowtype;
  v_pair public.fbs_marking_pairs%rowtype;
  v_sgtin text := public.normalize_fbs_kiz(coalesce(p_sgtin, ''));
  v_found jsonb;
  v_qr text;
  v_supports boolean;
  v_stock jsonb;
  v_wh uuid;
  v_stock_barcode text;
  v_res record;
  v_before integer;
  v_after integer;
  v_wb_order text;
begin
  if not public.is_valid_fbs_kiz(v_sgtin) then raise exception 'Это не КИЗ: отсканируйте DataMatrix с GTIN и серийным номером'; end if;
  v_session := public.fbs_own_marking_session(p_session_id, p_device_id);
  if not v_session.pending_fast_print or v_session.pending_order_id is null then
    raise exception 'Сначала отсканируйте баркод товара';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_session.account_id::text || ':kiz:' || v_sgtin, 0));
  v_found := public.find_fbs_fast_print_kiz(v_session.store_id, v_sgtin);
  if v_found is not null then return jsonb_build_object('result', 'duplicate') || v_found; end if;
  select w.order_id into v_wb_order from public.fbs_wb_kiz_pairs w
  join public.fbs_orders o on o.store_id = w.store_id and o.wb_order_id = w.order_id
  where w.account_id = v_session.account_id and w.sgtin = v_sgtin
    and not public.fbs_fast_print_cancelled(o.supplier_status, o.wb_system_status) limit 1;
  if v_wb_order is not null then raise exception 'Этот КИЗ уже привязан в кабинете WB к заказу №%', v_wb_order; end if;

  select * into v_order from public.fbs_orders
  where store_id = v_session.store_id and wb_order_id = v_session.pending_order_id for update;
  if v_order.id is null then raise exception 'Заказ WB не найден в актуальных данных магазина'; end if;
  if public.fbs_fast_print_cancelled(v_order.supplier_status, v_order.wb_system_status) then
    update public.fbs_marking_sessions set pending_order_id = null, pending_wb_qr = null,
      pending_product_barcode = null, pending_locked_until = null, updated_at = now() where id = v_session.id;
    return jsonb_build_object('result', 'cancelled', 'order_id', v_order.wb_order_id);
  end if;
  if v_order.supplier_status = 'new' and coalesce(v_order.wb_system_status, 'waiting') = 'waiting' then
    return jsonb_build_object('result', 'need_supply', 'order', public.fbs_fast_print_order_json(v_order));
  end if;
  if v_order.supplier_status <> 'confirm' or coalesce(v_order.wb_system_status, '') <> 'waiting' then
    raise exception 'Заказ №% уже не находится «На сборке»', v_order.wb_order_id;
  end if;
  if exists (select 1 from public.fbs_kiz_order_states k where k.store_id = v_order.store_id and k.order_id = v_order.wb_order_id and k.sent_to_wb)
     or exists (select 1 from public.fbs_wb_kiz_pairs w where w.store_id = v_order.store_id and w.order_id = v_order.wb_order_id) then
    update public.fbs_marking_sessions set pending_order_id = null, pending_wb_qr = null,
      pending_product_barcode = null, pending_locked_until = null, updated_at = now() where id = v_session.id;
    return jsonb_build_object('result', 'taken', 'order_id', v_order.wb_order_id);
  end if;

  v_supports := coalesce(v_order.data->'requiredMeta', '[]'::jsonb) ? 'sgtin'
    or coalesce(v_order.data->'optionalMeta', '[]'::jsonb) ? 'sgtin'
    or exists (select 1 from public.fbs_kiz_order_states k where k.store_id = v_order.store_id and k.order_id = v_order.wb_order_id and k.requires_kiz)
    or exists (select 1 from public.fbs_wb_qr_catalog c where c.store_id = v_order.store_id and c.order_id = v_order.wb_order_id and c.supports_sgtin);
  select c.qr_value into v_qr from public.fbs_wb_qr_catalog c where c.store_id = v_order.store_id and c.order_id = v_order.wb_order_id;
  v_qr := coalesce(v_qr, v_session.pending_wb_qr, 'fast-print:' || v_order.wb_order_id);

  v_stock := public.fbs_fast_print_stock_context(auth.uid(), v_session.store_id);
  v_wh := nullif(v_stock->>'warehouse_id', '')::uuid;
  if v_wh is not null then
    select s.barcode into v_stock_barcode from public.wms_general_stock s
    where s.warehouse_id = v_wh and s.quantity > 0 and s.barcode in (select jsonb_array_elements_text(v_order.skus))
    order by (s.barcode = v_session.pending_product_barcode) desc, s.barcode limit 1;
    v_stock_barcode := coalesce(v_stock_barcode, v_session.pending_product_barcode, v_order.skus->>0);
    select * into v_res from public.wms_general_stock_apply(v_wh, v_stock_barcode, -1, 'fbs_scan',
      jsonb_build_object('order_id', v_order.wb_order_id, 'session_id', v_session.id),
      auth.uid(), v_session.device_name, v_session.timezone);
    v_before := v_res.before_qty; v_after := v_res.after_qty;
  end if;

  insert into public.fbs_marking_pairs(
    session_id, account_id, store_id, order_id, wb_qr, sgtin, product_snapshot, created_by, device_id,
    source, fast_print, local_only, stock_warehouse_id, stock_warehouse_name, stock_barcode, stock_before, stock_after
  ) values (
    v_session.id, v_session.account_id, v_session.store_id, v_order.wb_order_id, v_qr, v_sgtin,
    jsonb_build_object('nm_id', v_order.nm_id, 'chrt_id', v_order.chrt_id, 'article', v_order.article,
      'barcode', coalesce(v_session.pending_product_barcode, v_order.skus->>0, ''),
      'supply_id', v_order.supply_id, 'warehouse_id', v_order.warehouse_id),
    auth.uid(), p_device_id, 'elestet', true, not v_supports,
    v_wh, v_stock->>'warehouse_name', v_stock_barcode, v_before, v_after
  ) returning * into v_pair;

  update public.fbs_marking_sessions
  set status = 'active', pending_order_id = null, pending_wb_qr = null, pending_product_barcode = null,
      pending_locked_until = null, last_seen_at = now(), updated_at = now()
  where id = v_session.id;
  return jsonb_build_object('result', 'saved', 'pair', to_jsonb(v_pair));
exception when unique_violation then
  raise exception 'Этот заказ или КИЗ уже используется в другой паре';
end $$;

create or replace function public.replace_fbs_fast_print_kiz(p_session_id uuid, p_device_id text, p_pair_id uuid, p_sgtin text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_session public.fbs_marking_sessions%rowtype;
  v_pair public.fbs_marking_pairs%rowtype;
  v_owner public.fbs_marking_sessions%rowtype;
  v_order public.fbs_orders%rowtype;
  v_sgtin text := public.normalize_fbs_kiz(coalesce(p_sgtin, ''));
  v_other text;
  v_old text;
begin
  if not public.is_valid_fbs_kiz(v_sgtin) then raise exception 'Это не КИЗ: отсканируйте DataMatrix с GTIN и серийным номером'; end if;
  v_session := public.fbs_own_marking_session(p_session_id, p_device_id);
  select * into v_pair from public.fbs_marking_pairs where id = p_pair_id and store_id = v_session.store_id for update;
  if v_pair.id is null or v_pair.status = 'cancelled' then raise exception 'Пара не найдена'; end if;
  if v_pair.status = 'sending' then raise exception 'Пара сейчас отправляется'; end if;
  select * into v_owner from public.fbs_marking_sessions where id = v_pair.session_id;
  if v_owner.id <> v_session.id and v_owner.status in ('active', 'partial', 'submitting') then
    raise exception 'Пара находится в работе другого устройства';
  end if;
  select * into v_order from public.fbs_orders where store_id = v_pair.store_id and wb_order_id = v_pair.order_id for update;
  if v_order.supplier_status is distinct from 'confirm' or v_order.wb_system_status is distinct from 'waiting' then
    raise exception 'Заменить КИЗ можно, только пока заказ «На сборке»';
  end if;
  if v_pair.sgtin = v_sgtin then raise exception 'Отсканирован тот же КИЗ'; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_session.account_id::text || ':kiz:' || v_sgtin, 0));
  select p.order_id into v_other from public.fbs_marking_pairs p
  where p.account_id = v_session.account_id and p.sgtin = v_sgtin and p.status <> 'cancelled' limit 1;
  if v_other is not null then raise exception 'Этот КИЗ уже привязан к заказу №%', v_other; end if;
  select w.order_id into v_other from public.fbs_wb_kiz_pairs w
  join public.fbs_orders o on o.store_id = w.store_id and o.wb_order_id = w.order_id
  where w.account_id = v_session.account_id and w.sgtin = v_sgtin
    and not public.fbs_fast_print_cancelled(o.supplier_status, o.wb_system_status) limit 1;
  if v_other is not null then raise exception 'Этот КИЗ уже привязан в кабинете WB к заказу №%', v_other; end if;

  v_old := v_pair.sgtin;
  update public.fbs_marking_pairs set
    session_id = v_session.id,
    sgtin = v_sgtin,
    replace_sgtin = case when local_only then null when status = 'sent' then v_old else replace_sgtin end,
    status = 'draft', error = null, sent_at = null,
    created_by = auth.uid(), device_id = p_device_id, device_name = v_session.device_name,
    updated_at = now()
  where id = v_pair.id returning * into v_pair;
  update public.fbs_marking_sessions set status = 'active', updated_at = now() where id = v_session.id;
  perform public.fbs_append_marking_history('kiz_replaced', jsonb_build_object(
    'session_id', v_session.id, 'pair_id', v_pair.id, 'order_id', v_pair.order_id,
    'event_data', jsonb_build_object('old_sgtin', v_old, 'new_sgtin', v_sgtin, 'pending_wb', v_pair.replace_sgtin is not null)));
  return to_jsonb(v_pair);
end $$;

create or replace function public.mark_fbs_fast_print_printed(p_session_id uuid, p_device_id text, p_pair_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_session public.fbs_marking_sessions%rowtype; v_pair public.fbs_marking_pairs%rowtype;
begin
  select * into v_session from public.fbs_marking_sessions
  where id = p_session_id and created_by = auth.uid() and device_id = p_device_id and released_at is null;
  if v_session.id is null or not public.fbs_can_access_store(v_session.store_id, 'fbs_assembly') then
    raise exception 'Работа этого устройства не найдена или уже передана';
  end if;
  update public.fbs_marking_pairs set printed_at = now(), print_count = print_count + 1
  where id = p_pair_id and store_id = v_session.store_id and status <> 'cancelled'
  returning * into v_pair;
  if v_pair.id is null then raise exception 'Пара не найдена'; end if;
  perform public.fbs_append_marking_history('sticker_printed', jsonb_build_object(
    'session_id', v_session.id, 'pair_id', v_pair.id, 'order_id', v_pair.order_id,
    'event_data', jsonb_build_object('print_count', v_pair.print_count)));
  return to_jsonb(v_pair);
end $$;

-- Вызывается Edge Function после удаления КИЗ в WB.
create or replace function public.delete_fbs_fast_print_pair_service(p_pair_id uuid, p_actor uuid, p_wb_cleared boolean)
returns void language plpgsql security definer set search_path = public as $$
declare v_pair public.fbs_marking_pairs%rowtype;
begin
  select * into v_pair from public.fbs_marking_pairs where id = p_pair_id for update;
  if v_pair.id is null then return; end if;
  perform set_config('app.fbs_wb_cleared', '1', true);
  perform set_config('app.fbs_actor', p_actor::text, true);
  perform set_config('request.jwt.claim.sub', p_actor::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_actor, 'role', 'authenticated')::text, true);
  if p_wb_cleared then
    update public.fbs_kiz_order_states set sent_to_wb = false, checked_at = now()
    where store_id = v_pair.store_id and order_id = v_pair.order_id;
    delete from public.fbs_wb_kiz_pairs where store_id = v_pair.store_id and order_id = v_pair.order_id;
  end if;
  perform public.fbs_append_marking_history('pair_cancelled_by_user', jsonb_build_object(
    'session_id', v_pair.session_id, 'pair_id', v_pair.id, 'order_id', v_pair.order_id, 'actor_user_id', p_actor,
    'event_data', jsonb_build_object('sgtin', v_pair.sgtin, 'previous_status', v_pair.status, 'wb_cleared', p_wb_cleared)));
  delete from public.fbs_marking_pairs where id = v_pair.id;
end $$;
revoke all on function public.delete_fbs_fast_print_pair_service(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.delete_fbs_fast_print_pair_service(uuid, uuid, boolean) to service_role;

-- Работы.
create or replace function public.get_fbs_marking_works(p_store_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.fbs_can_access_store(p_store_id, 'fbs_assembly') then raise exception 'Нет доступа к сканированию этого магазина'; end if;
  return coalesce((
    select jsonb_agg(w order by (w->>'last_activity_at') desc)
    from (
      select jsonb_build_object(
        'id', s.id, 'status', s.status, 'started_at', s.started_at,
        'last_activity_at', coalesce(s.last_activity_at, s.started_at),
        'released', s.released_at is not null,
        'afk', s.released_at is null and coalesce(s.last_activity_at, s.started_at) <= now() - interval '2 minutes',
        'user_id', coalesce(s.released_user_id, s.created_by),
        'user_name', public.fbs_user_label(coalesce(s.released_user_id, s.created_by)),
        'device_id', coalesce(s.released_device_id, s.device_id),
        'device_name', s.device_name,
        'pair_count', (select count(*) from public.fbs_marking_pairs p where p.session_id = s.id),
        'pending_count', (select count(*) from public.fbs_marking_pairs p where p.session_id = s.id and p.status in ('draft', 'error'))
      ) w
      from public.fbs_marking_sessions s
      where s.store_id = p_store_id and s.status in ('active', 'partial', 'submitting')
        and (exists (select 1 from public.fbs_marking_pairs p where p.session_id = s.id)
          or s.pending_order_id is not null or s.pending_product_barcode is not null)
    ) x
  ), '[]'::jsonb);
end $$;

create or replace function public.release_fbs_marking_work(p_session_id uuid, p_device_id text)
returns void language plpgsql security definer set search_path = public as $$
declare v_session public.fbs_marking_sessions%rowtype; v_own boolean;
begin
  select * into v_session from public.fbs_marking_sessions where id = p_session_id for update;
  if v_session.id is null or v_session.status not in ('active', 'partial') or v_session.released_at is not null then
    raise exception 'Работа не найдена или уже освобождена';
  end if;
  v_own := v_session.created_by = auth.uid() and v_session.device_id = p_device_id;
  if v_own then
    if not public.fbs_can_access_store(v_session.store_id, 'fbs_assembly') then raise exception 'Нет доступа к сканированию этого магазина'; end if;
  elsif not public.fbs_can_release_work(v_session.store_id) then
    raise exception 'Нет права освобождать чужую работу';
  end if;
  if not exists (select 1 from public.fbs_marking_pairs p where p.session_id = v_session.id) then
    raise exception 'В работе нет сохранённых пар';
  end if;
  perform public.fbs_append_marking_history('work_released', jsonb_build_object(
    'session_id', v_session.id, 'actor_user_id', auth.uid(),
    'device_id', coalesce(p_device_id, v_session.device_id),
    'device_name', coalesce((select s.device_name from public.fbs_marking_sessions s
      where s.store_id = v_session.store_id and s.created_by = auth.uid() and s.device_id = p_device_id
      order by s.started_at desc limit 1), v_session.device_name),
    'event_data', jsonb_build_object('old_user_id', v_session.created_by, 'old_user_name', public.fbs_user_label(v_session.created_by),
      'old_device_id', v_session.device_id, 'old_device_name', v_session.device_name)));
  update public.fbs_marking_sessions set
    released_at = now(), released_by = auth.uid(), released_user_id = v_session.created_by,
    released_device_id = v_session.device_id, device_id = 'released:' || v_session.id::text,
    pending_order_id = null, pending_wb_qr = null, pending_product_barcode = null, pending_locked_until = null,
    updated_at = now()
  where id = v_session.id;
end $$;

create or replace function public.take_fbs_marking_work(p_current_session_id uuid, p_source_session_id uuid, p_device_id text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_cur public.fbs_marking_sessions%rowtype; v_src public.fbs_marking_sessions%rowtype; v_prev uuid; v_prev_device text;
begin
  perform 1 from public.fbs_marking_sessions where id in (p_current_session_id, p_source_session_id) order by id for update;
  v_cur := public.fbs_own_marking_session(p_current_session_id, p_device_id);
  select * into v_src from public.fbs_marking_sessions where id = p_source_session_id;
  if v_src.id is null or v_src.id = v_cur.id or v_src.store_id <> v_cur.store_id or v_src.status not in ('active', 'partial') then
    raise exception 'Работа не найдена';
  end if;
  if v_src.released_at is null and coalesce(v_src.last_activity_at, v_src.started_at) > now() - interval '2 minutes' then
    raise exception 'С этой работой сейчас работают';
  end if;
  if exists (select 1 from public.fbs_marking_pairs p where p.session_id = v_cur.id) then
    raise exception 'Сначала завершите или освободите текущую работу';
  end if;
  v_prev := coalesce(v_src.released_user_id, v_src.created_by);
  v_prev_device := v_src.device_name;
  update public.fbs_marking_sessions set status = 'cancelled', completed_at = now(), updated_at = now(),
    pending_order_id = null, pending_wb_qr = null, pending_product_barcode = null, pending_locked_until = null, active_box_id = null
  where id = v_cur.id;
  update public.fbs_marking_sessions set
    created_by = auth.uid(), device_id = v_cur.device_id, device_name = v_cur.device_name,
    device_named = v_cur.device_named, device_identity_required = v_cur.device_identity_required,
    active_scanner_model = v_cur.active_scanner_model, active_scanner_profile_version = v_cur.active_scanner_profile_version,
    scanner_test_status = v_cur.scanner_test_status, scanner_tested_at = v_cur.scanner_tested_at,
    timezone = coalesce(v_cur.timezone, timezone),
    released_at = null, released_by = null, released_user_id = null, released_device_id = null,
    pending_order_id = null, pending_wb_qr = null, pending_product_barcode = null, pending_locked_until = null,
    last_activity_at = now(), last_seen_at = now(), updated_at = now()
  where id = v_src.id returning * into v_src;
  perform public.fbs_append_marking_history('work_taken', jsonb_build_object(
    'session_id', v_src.id, 'actor_user_id', auth.uid(),
    'event_data', jsonb_build_object('old_user_id', v_prev, 'old_user_name', public.fbs_user_label(v_prev),
      'new_user_id', auth.uid(), 'new_user_name', public.fbs_user_label(auth.uid()),
      'old_device_name', v_prev_device, 'new_device_name', v_src.device_name)));
  return to_jsonb(v_src);
end $$;

create or replace function public.get_fbs_marking_all_pairs(p_store_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.fbs_can_access_store(p_store_id, 'fbs_assembly') then raise exception 'Нет доступа к сканированию этого магазина'; end if;
  return coalesce((
    select jsonb_agg(to_jsonb(p) || jsonb_build_object('user_name', public.fbs_user_label(p.created_by),
      'device_name', coalesce(p.device_name, s.device_name)) order by p.created_at desc)
    from public.fbs_marking_pairs p
    join public.fbs_marking_sessions s on s.id = p.session_id
    where p.store_id = p_store_id and s.status in ('active', 'partial', 'submitting')
  ), '[]'::jsonb);
end $$;

-- Архив по работам.
create or replace function public.get_fbs_marking_archive(p_store_id uuid, p_from timestamptz, p_to timestamptz)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_all boolean;
begin
  if not public.fbs_can_access_store(p_store_id, 'fbs_assembly') then raise exception 'Нет доступа к архиву сканирования'; end if;
  v_all := public.fbs_can_release_work(p_store_id);
  return coalesce((
    select jsonb_agg(x.w order by x.last_at desc)
    from (
      select h.session_id, max(h.occurred_at) as last_at,
        jsonb_build_object(
          'id', h.session_id,
          'started_at', min(s.started_at),
          'last_at', max(h.occurred_at),
          'status', min(s.status),
          'events', count(*),
          'executors', (
            select coalesce(jsonb_agg(distinct coalesce(e.actor_name, e.actor_email, 'Сотрудник')), '[]'::jsonb)
            from public.fbs_marking_history e
            where e.session_id = h.session_id and e.actor_user_id is not null
              and e.event_type in ('session_started', 'pair_created', 'work_taken', 'kiz_replaced', 'sticker_printed', 'session_submission_started')
          )
        ) w
      from public.fbs_marking_history h
      join public.fbs_marking_sessions s on s.id = h.session_id
      where h.store_id = p_store_id and h.occurred_at >= p_from and h.occurred_at < p_to
        and h.event_type not in ('pair_submission_evidence')
        and exists (select 1 from public.fbs_marking_history c where c.session_id = h.session_id and c.event_type = 'pair_created')
        and (v_all or exists (select 1 from public.fbs_marking_history m where m.session_id = h.session_id and m.actor_user_id = auth.uid()))
      group by h.session_id
      order by max(h.occurred_at) desc
      limit 200
    ) x
  ), '[]'::jsonb);
end $$;

create or replace function public.get_fbs_marking_archive_work(p_session_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_store uuid;
begin
  select store_id into v_store from public.fbs_marking_sessions where id = p_session_id;
  if v_store is null or not public.fbs_can_access_store(v_store, 'fbs_assembly') then raise exception 'Нет доступа к архиву сканирования'; end if;
  if not public.fbs_can_release_work(v_store) and not exists (
    select 1 from public.fbs_marking_history m where m.session_id = p_session_id and m.actor_user_id = auth.uid()) then
    raise exception 'Нет доступа к этой работе';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', h.id, 'event_type', h.event_type, 'occurred_at', h.occurred_at, 'order_id', h.order_id,
      'actor_name', coalesce(h.actor_name, h.actor_email, 'Сотрудник'), 'device_name', h.device_name,
      'data', h.event_data) order by h.occurred_at desc, h.id desc)
    from public.fbs_marking_history h
    where h.session_id = p_session_id and h.event_type <> 'pair_submission_evidence'
  ), '[]'::jsonb);
end $$;

-- Точечные правки существующих функций.
do $$
declare v_def text; v_new text;
begin
  v_def := pg_get_functiondef('public.reserve_fbs_marking_pair_stock'::regproc);
  if position('new.fast_print' in v_def) = 0 then
    v_new := regexp_replace(v_def, 'begin\s', E'begin\n  if new.fast_print then\n    if new.sgtin = new.wb_qr or new.sgtin = new.product_snapshot->>''barcode'' then\n      raise exception ''КИЗ совпадает с баркодом товара'';\n    end if;\n    return new;\n  end if;\n', '');
    execute v_new;
  end if;

  v_def := pg_get_functiondef('public.validate_fbs_marking_active_box'::regproc);
  if position('new.pending_fast_print' in v_def) = 0 then
    v_new := regexp_replace(v_def, 'begin\s', E'begin\n  if new.pending_fast_print then return new; end if;\n', '');
    execute v_new;
  end if;

  v_def := pg_get_functiondef('public.guard_named_fbs_marking_pair'::regproc);
  if position('app.fbs_system_change' in v_def) = 0 then
    v_new := regexp_replace(v_def, 'begin\s', E'begin\n  if tg_op = ''UPDATE'' and coalesce(current_setting(''app.fbs_system_change'', true), '''') = ''1'' then return new; end if;\n', '');
    execute v_new;
  end if;

  v_def := pg_get_functiondef('public.scan_fbs_kiz'::regproc);
  if position('status <> ''cancelled''' in v_def) = 0 then
    v_new := replace(v_def, 'where account_id = v_session.account_id and sgtin = v_sgtin limit 1;',
      'where account_id = v_session.account_id and sgtin = v_sgtin and status <> ''cancelled'' limit 1;');
    if v_new = v_def then raise exception 'scan_fbs_kiz pattern not found'; end if;
    execute v_new;
  end if;

  v_def := pg_get_functiondef('public.discard_fbs_marking_session(uuid, uuid, text)'::regprocedure);
  if position('v_source.released_at' in v_def) = 0 then
    v_new := replace(v_def, 'if v_source.last_seen_at > now() - interval ''2 minutes'' then',
      'if v_source.released_at is null and coalesce(v_source.last_activity_at, v_source.started_at) > now() - interval ''2 minutes'' then');
    if v_new = v_def then raise exception 'discard_fbs_marking_session pattern not found'; end if;
    execute v_new;
  end if;
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.fbs_can_release_work(uuid)',
    'public.get_fbs_scanner_settings(uuid)',
    'public.save_fbs_scanner_settings(uuid, jsonb)',
    'public.get_fbs_outsource_stock(uuid)',
    'public.save_fbs_outsource_stock(uuid, uuid)',
    'public.set_fbs_marking_timezone(uuid, text, text)',
    'public.scan_fbs_fast_print_barcode(uuid, text, text[], boolean, text, integer, integer)',
    'public.get_fbs_fast_print_pending(uuid, text)',
    'public.find_fbs_fast_print_kiz(uuid, text)',
    'public.scan_fbs_fast_print_kiz(uuid, text, text)',
    'public.replace_fbs_fast_print_kiz(uuid, text, uuid, text)',
    'public.mark_fbs_fast_print_printed(uuid, text, uuid)',
    'public.get_fbs_marking_works(uuid)',
    'public.release_fbs_marking_work(uuid, text)',
    'public.take_fbs_marking_work(uuid, uuid, text)',
    'public.get_fbs_marking_all_pairs(uuid)',
    'public.get_fbs_marking_archive(uuid, timestamptz, timestamptz)',
    'public.get_fbs_marking_archive_work(uuid)'
  ] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
