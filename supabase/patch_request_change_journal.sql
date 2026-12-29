-- Live request lines, change journal, and one site-wide device name.

create table if not exists public.site_devices (
  device_id text primary key,
  name text not null,
  updated_at timestamptz not null default now(),
  constraint site_devices_name_present check (length(btrim(name)) > 0)
);

create table if not exists public.service_request_lines (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.service_requests(id) on delete cascade,
  store_id uuid not null references public.stores(id) on delete restrict,
  line_key text not null,
  position integer not null default 0,
  barcode text not null default '',
  name text,
  article text,
  wb_article text,
  subject text,
  color text,
  size text,
  qty integer not null default 0,
  notes text,
  spec text,
  priority text,
  cost numeric,
  source text,
  photo text,
  photos jsonb not null default '[]'::jsonb,
  order_status text,
  discrepancy text,
  defect text,
  workshop_order_number text,
  extra jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  unique (request_id, store_id, line_key)
);

create table if not exists public.service_request_changes (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.service_requests(id) on delete cascade,
  created_at timestamptz not null default now(),
  actor_id uuid references auth.users(id) on delete set null,
  actor_name text not null default '',
  actor_email text not null default '',
  device_id text not null default '',
  device_name text not null default '',
  timezone_offset text not null default '',
  timezone_name text not null default '',
  action text not null check (action in ('update','add','delete')),
  field_name text not null default '',
  old_value text not null default '',
  new_value text not null default '',
  wb_article text not null default '',
  article text not null default '',
  barcode text not null default '',
  size text not null default '',
  qty text not null default ''
);

create index if not exists service_request_lines_request_idx on public.service_request_lines (request_id, store_id, position);
create index if not exists service_request_changes_request_idx on public.service_request_changes (request_id, created_at desc);

alter table public.site_devices enable row level security;
alter table public.service_request_lines enable row level security;
alter table public.service_request_changes enable row level security;

drop policy if exists site_devices_select on public.site_devices;
create policy site_devices_select on public.site_devices for select to authenticated using (true);
drop policy if exists site_devices_write on public.site_devices;
create policy site_devices_write on public.site_devices for insert to authenticated with check (length(btrim(name)) > 0);
drop policy if exists site_devices_update on public.site_devices;
create policy site_devices_update on public.site_devices for update to authenticated using (true) with check (length(btrim(name)) > 0);

drop policy if exists service_request_lines_select on public.service_request_lines;
create policy service_request_lines_select on public.service_request_lines for select using (
  exists (
    select 1 from public.service_requests r
    where r.id = request_id and r.deleted_at is null and (
      public.request_user_has_permission(r.applicant_account_id, 'request_view')
      or (r.current_version > 0 and public.request_user_has_permission(r.executor_account_id, 'request_view'))
    )
  )
);

drop policy if exists service_request_changes_select on public.service_request_changes;
create policy service_request_changes_select on public.service_request_changes for select using (
  exists (
    select 1 from public.service_requests r
    where r.id = request_id and r.deleted_at is null and (
      public.request_user_has_permission(r.applicant_account_id, 'request_view')
      or (r.current_version > 0 and public.request_user_has_permission(r.executor_account_id, 'request_view'))
    )
  )
);

create or replace function public.request_line_key(p_item jsonb)
returns text language sql immutable as $$
  select coalesce(
    nullif(btrim(p_item->>'barcode'), ''),
    '@' || lower(coalesce(btrim(p_item->>'source'), '')) || ':' ||
      lower(coalesce(btrim(p_item->>'article'), '')) || ':' ||
      lower(coalesce(btrim(p_item->>'size'), '')) || ':' ||
      lower(coalesce(btrim(p_item->>'wb_article'), '')) || ':' ||
      lower(coalesce(btrim(p_item->>'color'), ''))
  )
$$;

create or replace function public.rebuild_request_store_payload(p_request_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.service_request_stores s
  set payload = coalesce(s.payload, '{}'::jsonb) || jsonb_build_object(
    'items',
    coalesce((
      select jsonb_agg(
        jsonb_strip_nulls(jsonb_build_object(
          'barcode', l.barcode,
          'name', l.name,
          'article', l.article,
          'wb_article', l.wb_article,
          'subject', l.subject,
          'color', l.color,
          'size', l.size,
          'qty', l.qty,
          'notes', l.notes,
          'spec', l.spec,
          'priority', l.priority,
          'cost', l.cost,
          'source', l.source,
          'photo', l.photo,
          'photos', l.photos,
          'order_status', l.order_status,
          'discrepancy', l.discrepancy,
          'defect', l.defect,
          'workshop_order_number', l.workshop_order_number,
          'position', l.position
        ) || coalesce(l.extra, '{}'::jsonb))
        order by l.position, l.line_key
      )
      from public.service_request_lines l
      where l.request_id = s.request_id and l.store_id = s.applicant_store_id
    ), '[]'::jsonb)
  ),
  updated_at = now()
  where s.request_id = p_request_id and s.deleted_at is null;
end $$;

create or replace function public.sync_request_declared_qty(p_request_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.fulfillment_items fi
  set qty_declared = greatest(coalesce(l.qty, 0), 0),
      corrected_at = now()
  from public.service_request_stores rs
  join public.service_request_lines l
    on l.request_id = rs.request_id and l.store_id = rs.applicant_store_id
  where rs.request_id = p_request_id
    and rs.deleted_at is null
    and rs.batch_id = fi.batch_id
    and fi.barcode = coalesce(l.barcode, '');

  update public.fulfillment_items fi
  set qty_declared = 0,
      corrected_at = now()
  from public.service_request_stores rs
  where rs.request_id = p_request_id
    and rs.deleted_at is null
    and rs.batch_id = fi.batch_id
    and not exists (
      select 1 from public.service_request_lines l
      where l.request_id = rs.request_id
        and l.store_id = rs.applicant_store_id
        and l.barcode = fi.barcode
    );
end $$;

create or replace function public.migrate_request_lines(p_request_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_store public.service_request_stores%rowtype;
  v_item jsonb;
  v_pos integer;
begin
  if auth.uid() is not null and not exists (
    select 1 from public.service_requests r
    where r.id = p_request_id and r.deleted_at is null and (
      public.request_user_has_permission(r.applicant_account_id, 'request_view')
      or (r.current_version > 0 and public.request_user_has_permission(r.executor_account_id, 'request_view'))
    )
  ) then
    raise exception 'Заявка недоступна';
  end if;
  if exists (select 1 from public.service_request_lines where request_id = p_request_id) then
    return;
  end if;
  for v_store in
    select * from public.service_request_stores
    where request_id = p_request_id and deleted_at is null
  loop
    v_pos := 0;
    for v_item in
      select value from jsonb_array_elements(coalesce(v_store.payload->'items', '[]'::jsonb))
    loop
      insert into public.service_request_lines (
        request_id, store_id, line_key, position, barcode, name, article, wb_article, subject, color, size, qty,
        notes, spec, priority, cost, source, photo, photos, order_status, discrepancy, defect, workshop_order_number
      ) values (
        p_request_id,
        v_store.applicant_store_id,
        public.request_line_key(v_item),
        coalesce((v_item->>'position')::integer, v_pos),
        coalesce(v_item->>'barcode', ''),
        nullif(v_item->>'name', ''),
        nullif(v_item->>'article', ''),
        nullif(v_item->>'wb_article', ''),
        nullif(v_item->>'subject', ''),
        nullif(v_item->>'color', ''),
        nullif(v_item->>'size', ''),
        greatest(coalesce((v_item->>'qty')::integer, 0), 0),
        nullif(v_item->>'notes', ''),
        nullif(v_item->>'spec', ''),
        nullif(v_item->>'priority', ''),
        nullif(v_item->>'cost', '')::numeric,
        nullif(v_item->>'source', ''),
        nullif(v_item->>'photo', ''),
        coalesce(v_item->'photos', '[]'::jsonb),
        nullif(v_item->>'order_status', ''),
        nullif(v_item->>'discrepancy', ''),
        nullif(v_item->>'defect', ''),
        nullif(v_item->>'workshop_order_number', '')
      )
      on conflict (request_id, store_id, line_key) do nothing;
      v_pos := v_pos + 1;
    end loop;
  end loop;
end $$;

create or replace function public.request_product_key(
  p_store_id uuid,
  p_wb_article text,
  p_article text,
  p_color text
) returns text language sql immutable as $$
  select p_store_id::text || '|' ||
    lower(coalesce(btrim(p_wb_article), '')) || '|' ||
    lower(coalesce(btrim(p_article), '')) || '|' ||
    lower(coalesce(btrim(p_color), ''))
$$;

create or replace function public.write_request_lines(
  p_request_id uuid,
  p_stores jsonb,
  p_device_id text,
  p_device_name text,
  p_timezone_offset text,
  p_timezone_name text
) returns void language plpgsql security definer set search_path = public as $$
declare
  v_request public.service_requests%rowtype;
  v_store jsonb;
  v_item jsonb;
  v_key text;
  v_old public.service_request_lines%rowtype;
  v_new public.service_request_lines%rowtype;
  v_name text;
  v_email text;
  v_seen text[] := '{}';
  v_seen_products text[] := '{}';
  v_product text;
begin
  select * into v_request from public.service_requests where id = p_request_id and deleted_at is null for update;
  if not found or not public.request_user_has_permission(v_request.applicant_account_id, 'request_create') then
    raise exception 'Заявка недоступна';
  end if;
  if v_request.status not in ('draft', 'submitted', 'accepted') then
    raise exception 'Эту заявку нельзя менять';
  end if;
  perform public.migrate_request_lines(p_request_id);
  drop table if exists tmp_request_old_lines;
  create temp table tmp_request_old_lines on commit drop as
  select * from public.service_request_lines where request_id = p_request_id;
  select coalesce(nullif(btrim(full_name), ''), ''), coalesce(auth.jwt()->>'email', '')
    into v_name, v_email
  from public.profiles where user_id = auth.uid();
  if v_name is null then v_name := ''; end if;
  if v_email is null then v_email := coalesce(auth.jwt()->>'email', ''); end if;

  for v_store in select value from jsonb_array_elements(coalesce(p_stores, '[]'::jsonb)) loop
    if not exists (
      select 1 from public.service_request_stores
      where request_id = p_request_id and applicant_store_id = (v_store->>'store_id')::uuid and deleted_at is null
    ) then
      insert into public.service_request_stores (request_id, applicant_store_id, position, delivery_mode, intake_mode, payload)
      values (
        p_request_id,
        (v_store->>'store_id')::uuid,
        coalesce((v_store->>'position')::integer, 0),
        coalesce(v_store->>'delivery_mode', 'pickup'),
        coalesce(v_store->>'intake_mode', 'catalog'),
        jsonb_build_object('items', '[]'::jsonb, 'supplies', coalesce(v_store->'payload'->'supplies', '[]'::jsonb))
      );
    end if;
    for v_item in select value from jsonb_array_elements(coalesce(v_store->'payload'->'items', '[]'::jsonb)) loop
      v_key := public.request_line_key(v_item);
      v_seen := array_append(v_seen, (v_store->>'store_id') || '|' || v_key);
      v_product := public.request_product_key(
        (v_store->>'store_id')::uuid,
        v_item->>'wb_article',
        v_item->>'article',
        v_item->>'color'
      );
      if not (v_product = any (v_seen_products)) then
        v_seen_products := array_append(v_seen_products, v_product);
      end if;
      insert into public.service_request_lines (
        request_id, store_id, line_key, position, barcode, name, article, wb_article, subject, color, size, qty,
        notes, spec, priority, cost, source, photo, photos, order_status, discrepancy, defect, workshop_order_number, updated_at
      ) values (
        p_request_id, (v_store->>'store_id')::uuid, v_key, coalesce((v_item->>'position')::integer, 0),
        coalesce(v_item->>'barcode', ''), nullif(v_item->>'name', ''), nullif(v_item->>'article', ''),
        nullif(v_item->>'wb_article', ''), nullif(v_item->>'subject', ''), nullif(v_item->>'color', ''),
        nullif(v_item->>'size', ''), greatest(coalesce((v_item->>'qty')::integer, 0), 0),
        nullif(v_item->>'notes', ''), nullif(v_item->>'spec', ''), nullif(v_item->>'priority', ''),
        nullif(v_item->>'cost', '')::numeric, nullif(v_item->>'source', ''), nullif(v_item->>'photo', ''),
        coalesce(v_item->'photos', '[]'::jsonb), nullif(v_item->>'order_status', ''),
        nullif(v_item->>'discrepancy', ''), nullif(v_item->>'defect', ''), nullif(v_item->>'workshop_order_number', ''),
        now()
      )
      on conflict (request_id, store_id, line_key) do update set
        position = excluded.position, barcode = excluded.barcode, name = excluded.name, article = excluded.article,
        wb_article = excluded.wb_article, subject = excluded.subject, color = excluded.color, size = excluded.size,
        qty = excluded.qty, notes = excluded.notes, spec = excluded.spec, priority = excluded.priority, cost = excluded.cost,
        source = excluded.source, photo = excluded.photo, photos = excluded.photos, order_status = excluded.order_status,
        discrepancy = excluded.discrepancy, defect = excluded.defect, workshop_order_number = excluded.workshop_order_number,
        updated_at = now();
    end loop;
  end loop;

  for v_new in
    select distinct on (public.request_product_key(store_id, wb_article, article, color)) *
    from public.service_request_lines
    where request_id = p_request_id
    order by public.request_product_key(store_id, wb_article, article, color), position
  loop
    if not exists (
      select 1 from tmp_request_old_lines o
      where public.request_product_key(o.store_id, o.wb_article, o.article, o.color)
        = public.request_product_key(v_new.store_id, v_new.wb_article, v_new.article, v_new.color)
    ) then
      insert into public.service_request_changes (
        request_id, actor_id, actor_name, actor_email, device_id, device_name, timezone_offset, timezone_name,
        action, field_name, old_value, new_value, wb_article, article, barcode, size, qty
      ) values (
        p_request_id, auth.uid(), v_name, v_email, coalesce(p_device_id, ''), coalesce(p_device_name, ''),
        coalesce(p_timezone_offset, ''), coalesce(p_timezone_name, ''),
        'add', '', '', 'создан',
        coalesce(v_new.wb_article, ''), coalesce(v_new.article, ''), '', '', ''
      );
    end if;
  end loop;

  for v_old in
    select distinct on (public.request_product_key(store_id, wb_article, article, color)) *
    from tmp_request_old_lines
    order by public.request_product_key(store_id, wb_article, article, color), position
  loop
    if not (
      public.request_product_key(v_old.store_id, v_old.wb_article, v_old.article, v_old.color) = any (v_seen_products)
    ) then
      insert into public.service_request_changes (
        request_id, actor_id, actor_name, actor_email, device_id, device_name, timezone_offset, timezone_name,
        action, field_name, old_value, new_value, wb_article, article, barcode, size, qty
      ) values (
        p_request_id, auth.uid(), v_name, v_email, coalesce(p_device_id, ''), coalesce(p_device_name, ''),
        coalesce(p_timezone_offset, ''), coalesce(p_timezone_name, ''),
        'delete', '', 'удалён', 'удалён',
        coalesce(v_old.wb_article, ''), coalesce(v_old.article, ''), '', '', ''
      );
    end if;
  end loop;

  for v_old in select * from tmp_request_old_lines loop
    select * into v_new from public.service_request_lines
    where request_id = p_request_id and store_id = v_old.store_id and line_key = v_old.line_key;
    if found and coalesce(v_old.qty, 0) is distinct from coalesce(v_new.qty, 0) then
      insert into public.service_request_changes (
        request_id, actor_id, actor_name, actor_email, device_id, device_name, timezone_offset, timezone_name,
        action, field_name, old_value, new_value, wb_article, article, barcode, size, qty
      ) values (
        p_request_id, auth.uid(), v_name, v_email, coalesce(p_device_id, ''), coalesce(p_device_name, ''),
        coalesce(p_timezone_offset, ''), coalesce(p_timezone_name, ''),
        'update', 'qty', v_old.qty::text || ' шт', v_new.qty::text || ' шт',
        coalesce(v_new.wb_article, ''), coalesce(v_new.article, ''), coalesce(v_new.barcode, ''),
        coalesce(v_new.size, ''), v_old.qty::text
      );
    end if;
  end loop;

  for v_old in
    select distinct on (public.request_product_key(store_id, wb_article, article, color)) *
    from tmp_request_old_lines
    order by public.request_product_key(store_id, wb_article, article, color), position
  loop
    select * into v_new
    from public.service_request_lines
    where request_id = p_request_id
      and public.request_product_key(store_id, wb_article, article, color)
        = public.request_product_key(v_old.store_id, v_old.wb_article, v_old.article, v_old.color)
    order by position
    limit 1;
    if not found then
      continue;
    end if;
    if v_old.cost is distinct from v_new.cost then
      insert into public.service_request_changes (
        request_id, actor_id, actor_name, actor_email, device_id, device_name, timezone_offset, timezone_name,
        action, field_name, old_value, new_value, wb_article, article, barcode, size, qty
      ) values (
        p_request_id, auth.uid(), v_name, v_email, coalesce(p_device_id, ''), coalesce(p_device_name, ''),
        coalesce(p_timezone_offset, ''), coalesce(p_timezone_name, ''),
        'update', 'cost', coalesce(v_old.cost::text, ''), coalesce(v_new.cost::text, ''),
        coalesce(v_new.wb_article, ''), coalesce(v_new.article, ''), '', '', ''
      );
    end if;
    if coalesce(v_old.priority, '') is distinct from coalesce(v_new.priority, '') then
      insert into public.service_request_changes (
        request_id, actor_id, actor_name, actor_email, device_id, device_name, timezone_offset, timezone_name,
        action, field_name, old_value, new_value, wb_article, article, barcode, size, qty
      ) values (
        p_request_id, auth.uid(), v_name, v_email, coalesce(p_device_id, ''), coalesce(p_device_name, ''),
        coalesce(p_timezone_offset, ''), coalesce(p_timezone_name, ''),
        'update', 'priority', coalesce(nullif(v_old.priority, ''), 'Нет'), coalesce(nullif(v_new.priority, ''), 'Нет'),
        coalesce(v_new.wb_article, ''), coalesce(v_new.article, ''), '', '', ''
      );
    end if;
    if coalesce(v_old.spec, '') is distinct from coalesce(v_new.spec, '') then
      insert into public.service_request_changes (
        request_id, actor_id, actor_name, actor_email, device_id, device_name, timezone_offset, timezone_name,
        action, field_name, old_value, new_value, wb_article, article, barcode, size, qty
      ) values (
        p_request_id, auth.uid(), v_name, v_email, coalesce(p_device_id, ''), coalesce(p_device_name, ''),
        coalesce(p_timezone_offset, ''), coalesce(p_timezone_name, ''),
        'update', 'spec', coalesce(v_old.spec, ''), coalesce(v_new.spec, ''),
        coalesce(v_new.wb_article, ''), coalesce(v_new.article, ''), '', '', ''
      );
    end if;
    if coalesce(v_old.notes, '') is distinct from coalesce(v_new.notes, '') then
      insert into public.service_request_changes (
        request_id, actor_id, actor_name, actor_email, device_id, device_name, timezone_offset, timezone_name,
        action, field_name, old_value, new_value, wb_article, article, barcode, size, qty
      ) values (
        p_request_id, auth.uid(), v_name, v_email, coalesce(p_device_id, ''), coalesce(p_device_name, ''),
        coalesce(p_timezone_offset, ''), coalesce(p_timezone_name, ''),
        'update', 'comment', coalesce(v_old.notes, ''), coalesce(v_new.notes, ''),
        coalesce(v_new.wb_article, ''), coalesce(v_new.article, ''), '', '', ''
      );
    end if;
  end loop;

  for v_old in
    select * from public.service_request_lines
    where request_id = p_request_id
      and not ((store_id::text || '|' || line_key) = any (v_seen))
  loop
    delete from public.service_request_lines where id = v_old.id;
  end loop;

  perform public.rebuild_request_store_payload(p_request_id);
  if v_request.current_version > 0 then
    perform public.sync_request_declared_qty(p_request_id);
  end if;
end $$;

create or replace function public.submit_request_from_lines(p_request_id uuid, p_device_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_request public.service_requests%rowtype;
  v_stores jsonb;
begin
  select * into v_request from public.service_requests where id = p_request_id and deleted_at is null for update;
  if not found or v_request.status <> 'draft' then
    raise exception 'Отправить можно только новую заявку';
  end if;
  perform public.migrate_request_lines(p_request_id);
  perform public.rebuild_request_store_payload(p_request_id);
  select coalesce(jsonb_agg(jsonb_build_object(
    'store_id', s.applicant_store_id,
    'position', s.position,
    'delivery_mode', s.delivery_mode,
    'intake_mode', s.intake_mode,
    'payload', s.payload
  ) order by s.position), '[]'::jsonb)
  into v_stores
  from public.service_request_stores s
  where s.request_id = p_request_id and s.deleted_at is null;
  insert into public.service_request_work_drafts (request_id, draft, lease_device, lease_last_seen)
  values (
    p_request_id,
    jsonb_build_object(
      'title', v_request.title,
      'executorAccountId', v_request.executor_account_id,
      'applicantName', v_request.applicant_name,
      'applicantEmail', v_request.applicant_email,
      'comment', coalesce(v_request.comment, ''),
      'stores', v_stores
    ),
    p_device_id,
    now()
  )
  on conflict (request_id) do update set
    draft = excluded.draft,
    lease_device = excluded.lease_device,
    lease_last_seen = now();
  return public.submit_service_request(p_request_id, p_device_id);
end $$;

do $$
declare r record;
begin
  for r in select id from public.service_requests where deleted_at is null loop
    perform public.migrate_request_lines(r.id);
  end loop;
end $$;

alter table public.service_request_lines replica identity full;
alter table public.service_request_changes replica identity full;
alter table public.site_devices replica identity full;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'service_request_lines') then
      alter publication supabase_realtime add table public.service_request_lines;
    end if;
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'service_request_changes') then
      alter publication supabase_realtime add table public.service_request_changes;
    end if;
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'site_devices') then
      alter publication supabase_realtime add table public.site_devices;
    end if;
  end if;
end $$;

revoke all on function public.write_request_lines(uuid, jsonb, text, text, text, text) from public, anon;
revoke all on function public.submit_request_from_lines(uuid, uuid) from public, anon;
revoke all on function public.migrate_request_lines(uuid) from public, anon;
grant execute on function public.write_request_lines(uuid, jsonb, text, text, text, text) to authenticated;
grant execute on function public.submit_request_from_lines(uuid, uuid) to authenticated;
grant execute on function public.migrate_request_lines(uuid) to authenticated;
grant select, insert, update on public.site_devices to authenticated;
grant select on public.service_request_lines to authenticated;
grant select on public.service_request_changes to authenticated;

notify pgrst, 'reload schema';
