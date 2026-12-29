-- One archive row per product action. Qty keeps barcode; cost, priority, spec and comment do not.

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

revoke all on function public.write_request_lines(uuid, jsonb, text, text, text, text) from public, anon;
grant execute on function public.write_request_lines(uuid, jsonb, text, text, text, text) to authenticated;

notify pgrst, 'reload schema';
