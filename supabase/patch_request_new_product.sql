-- New product source, draft/real copies, issued status, self-order stays requested until accept.
-- Catalog intake rules stay the same. Only source=new uses the new checks.

begin;

alter table public.service_requests drop constraint if exists service_requests_status_check;
alter table public.service_requests
  add constraint service_requests_status_check
  check (status in ('draft','submitted','accepted','rejected','cancelled','issued'));

create table if not exists public.service_request_new_products (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.service_requests(id) on delete cascade,
  store_id uuid not null references public.stores(id) on delete restrict,
  source_key text not null default 'Новый',
  order_article text not null,
  workshop_order_number text,
  subject text not null,
  color text not null,
  spec text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (request_id, store_id, order_article)
);

create table if not exists public.service_request_new_product_sizes (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.service_request_new_products(id) on delete cascade,
  size text not null,
  qty integer not null check (qty > 0),
  unique (product_id, size)
);

create table if not exists public.service_request_new_product_photos (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.service_request_new_products(id) on delete cascade,
  sort_order integer not null default 0,
  is_first boolean not null default false,
  mime text not null,
  file_data text not null
);

create table if not exists public.service_request_new_product_drafts (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.service_requests(id) on delete cascade,
  store_id uuid not null references public.stores(id) on delete restrict,
  source_key text not null default 'Новый',
  order_article text not null,
  workshop_order_number text,
  subject text not null,
  color text not null,
  spec text not null default '',
  updated_at timestamptz not null default now(),
  unique (request_id, store_id, order_article)
);

create table if not exists public.service_request_new_product_draft_sizes (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.service_request_new_product_drafts(id) on delete cascade,
  size text not null,
  qty integer not null check (qty > 0),
  unique (product_id, size)
);

create table if not exists public.service_request_new_product_draft_photos (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.service_request_new_product_drafts(id) on delete cascade,
  sort_order integer not null default 0,
  is_first boolean not null default false,
  mime text not null,
  file_data text not null
);

alter table public.service_request_new_products enable row level security;
alter table public.service_request_new_product_sizes enable row level security;
alter table public.service_request_new_product_photos enable row level security;
alter table public.service_request_new_product_drafts enable row level security;
alter table public.service_request_new_product_draft_sizes enable row level security;
alter table public.service_request_new_product_draft_photos enable row level security;

grant select on public.service_request_new_products to authenticated;
grant select on public.service_request_new_product_sizes to authenticated;
grant select on public.service_request_new_product_photos to authenticated;
grant select on public.service_request_new_product_drafts to authenticated;
grant select on public.service_request_new_product_draft_sizes to authenticated;
grant select on public.service_request_new_product_draft_photos to authenticated;

create or replace function public.request_new_product_can_read(p_request_id uuid)
returns boolean language sql stable security definer set search_path=public as $$
  select exists(
    select 1 from public.service_requests r
    where r.id=p_request_id and r.deleted_at is null
      and (
        public.request_user_has_permission(r.applicant_account_id,'request_create')
        or (r.current_version>0 and public.request_user_has_permission(r.executor_account_id,'request_view'))
      )
  );
$$;

drop policy if exists request_new_products_select on public.service_request_new_products;
create policy request_new_products_select on public.service_request_new_products
for select using (public.request_new_product_can_read(request_id));
drop policy if exists request_new_product_sizes_select on public.service_request_new_product_sizes;
create policy request_new_product_sizes_select on public.service_request_new_product_sizes
for select using (exists(select 1 from public.service_request_new_products p where p.id=product_id and public.request_new_product_can_read(p.request_id)));
drop policy if exists request_new_product_photos_select on public.service_request_new_product_photos;
create policy request_new_product_photos_select on public.service_request_new_product_photos
for select using (exists(select 1 from public.service_request_new_products p where p.id=product_id and public.request_new_product_can_read(p.request_id)));

drop policy if exists request_new_product_drafts_select on public.service_request_new_product_drafts;
create policy request_new_product_drafts_select on public.service_request_new_product_drafts
for select using (exists(
  select 1 from public.service_requests r
  where r.id=request_id and r.deleted_at is null
    and public.request_user_has_permission(r.applicant_account_id,'request_create')
));
drop policy if exists request_new_product_draft_sizes_select on public.service_request_new_product_draft_sizes;
create policy request_new_product_draft_sizes_select on public.service_request_new_product_draft_sizes
for select using (exists(
  select 1 from public.service_request_new_product_drafts p
  join public.service_requests r on r.id=p.request_id
  where p.id=product_id and r.deleted_at is null
    and public.request_user_has_permission(r.applicant_account_id,'request_create')
));
drop policy if exists request_new_product_draft_photos_select on public.service_request_new_product_draft_photos;
create policy request_new_product_draft_photos_select on public.service_request_new_product_draft_photos
for select using (exists(
  select 1 from public.service_request_new_product_drafts p
  join public.service_requests r on r.id=p.request_id
  where p.id=product_id and r.deleted_at is null
    and public.request_user_has_permission(r.applicant_account_id,'request_create')
));

drop function if exists public.replace_request_new_product_draft(uuid,jsonb);
create or replace function public.replace_request_new_product_draft(p_request_id uuid, p_device_id uuid, p_rows jsonb)
returns void language plpgsql security definer set search_path=public as $$
declare
  v_request public.service_requests%rowtype;
  v_row jsonb;
  v_size jsonb;
  v_photo jsonb;
  v_product_id uuid;
begin
  select * into v_request from public.service_requests where id=p_request_id and deleted_at is null;
  if not found or not public.request_user_has_permission(v_request.applicant_account_id,'request_create') then
    raise exception 'Заявка недоступна';
  end if;
  if not exists(
    select 1 from public.service_request_work_drafts
    where request_id=p_request_id and lease_device=p_device_id
  ) then
    raise exception 'Право записи черновика истекло; откройте заявку заново';
  end if;
  delete from public.service_request_new_product_drafts where request_id=p_request_id;
  for v_row in select value from jsonb_array_elements(coalesce(p_rows,'[]'::jsonb)) loop
    insert into public.service_request_new_product_drafts(
      request_id, store_id, source_key, order_article, workshop_order_number, subject, color, spec
    ) values (
      p_request_id,
      (v_row->>'store_id')::uuid,
      'Новый',
      btrim(v_row->>'order_article'),
      nullif(btrim(coalesce(v_row->>'workshop_order_number','')), ''),
      btrim(v_row->>'subject'),
      btrim(v_row->>'color'),
      coalesce(v_row->>'spec','')
    ) returning id into v_product_id;
    for v_size in select value from jsonb_array_elements(coalesce(v_row->'sizes','[]'::jsonb)) loop
      insert into public.service_request_new_product_draft_sizes(product_id, size, qty)
      values (v_product_id, upper(btrim(v_size->>'size')), (v_size->>'qty')::integer);
    end loop;
    for v_photo in select value from jsonb_array_elements(coalesce(v_row->'photos','[]'::jsonb)) loop
      insert into public.service_request_new_product_draft_photos(product_id, sort_order, is_first, mime, file_data)
      values (
        v_product_id,
        coalesce((v_photo->>'sort_order')::integer,0),
        coalesce((v_photo->>'is_first')::boolean,false),
        coalesce(v_photo->>'mime','image/jpeg'),
        v_photo->>'file_data'
      );
    end loop;
  end loop;
end $$;

create or replace function public.commit_request_new_products(p_request_id uuid)
returns void language plpgsql security definer set search_path=public as $$
declare v_draft public.service_request_new_product_drafts%rowtype; v_product_id uuid;
begin
  delete from public.service_request_new_products where request_id=p_request_id;
  for v_draft in select * from public.service_request_new_product_drafts where request_id=p_request_id loop
    insert into public.service_request_new_products(
      request_id, store_id, source_key, order_article, workshop_order_number, subject, color, spec
    ) values (
      v_draft.request_id, v_draft.store_id, 'Новый', v_draft.order_article, v_draft.workshop_order_number,
      v_draft.subject, v_draft.color, v_draft.spec
    ) returning id into v_product_id;
    insert into public.service_request_new_product_sizes(product_id, size, qty)
    select v_product_id, size, qty from public.service_request_new_product_draft_sizes where product_id=v_draft.id;
    insert into public.service_request_new_product_photos(product_id, sort_order, is_first, mime, file_data)
    select v_product_id, sort_order, is_first, mime, file_data from public.service_request_new_product_draft_photos where product_id=v_draft.id;
  end loop;
end $$;

create or replace function public.seed_request_new_product_draft(p_request_id uuid)
returns void language plpgsql security definer set search_path=public as $$
declare
  v_request public.service_requests%rowtype;
  v_product public.service_request_new_products%rowtype;
  v_product_id uuid;
begin
  select * into v_request from public.service_requests where id=p_request_id and deleted_at is null;
  if not found or not public.request_user_has_permission(v_request.applicant_account_id,'request_create') then
    raise exception 'Заявка недоступна';
  end if;
  if exists(select 1 from public.service_request_new_product_drafts where request_id=p_request_id) then
    return;
  end if;
  for v_product in select * from public.service_request_new_products where request_id=p_request_id loop
    insert into public.service_request_new_product_drafts(
      request_id, store_id, source_key, order_article, workshop_order_number, subject, color, spec
    ) values (
      v_product.request_id, v_product.store_id, 'Новый', v_product.order_article, v_product.workshop_order_number,
      v_product.subject, v_product.color, v_product.spec
    ) returning id into v_product_id;
    insert into public.service_request_new_product_draft_sizes(product_id, size, qty)
    select v_product_id, size, qty from public.service_request_new_product_sizes where product_id=v_product.id;
    insert into public.service_request_new_product_draft_photos(product_id, sort_order, is_first, mime, file_data)
    select v_product_id, sort_order, is_first, mime, file_data from public.service_request_new_product_photos where product_id=v_product.id;
  end loop;
end $$;

create or replace function public.discard_request_new_product_draft(p_request_id uuid)
returns void language plpgsql security definer set search_path=public as $$
declare v_request public.service_requests%rowtype;
begin
  select * into v_request from public.service_requests where id=p_request_id and deleted_at is null;
  if not found or not public.request_user_has_permission(v_request.applicant_account_id,'request_create') then
    raise exception 'Заявка недоступна';
  end if;
  delete from public.service_request_new_product_drafts where request_id=p_request_id;
  delete from public.service_request_work_drafts where request_id=p_request_id;
end $$;

create or replace function public.commit_service_request_editor(p_request_id uuid, p_device_id uuid)
returns void language plpgsql security definer set search_path=public as $$
declare r public.service_requests%rowtype; d jsonb; v_store jsonb;
begin
  select * into r from public.service_requests where id=p_request_id and deleted_at is null for update;
  if not found or not public.request_user_has_permission(r.applicant_account_id,'request_create') then
    raise exception 'Заявка недоступна';
  end if;
  select draft into d from public.service_request_work_drafts
  where request_id=r.id and lease_device=p_device_id for update;
  if not found then raise exception 'Право записи черновика истекло; откройте заявку заново'; end if;
  perform set_config('app.request_work_lease_verified','on',true);
  if r.status='draft' then
    perform public.save_service_request_draft_impl(
      r.id, coalesce(d->>'title', r.title),
      coalesce(nullif(d->>'executorAccountId','')::uuid, r.executor_account_id),
      coalesce(d->>'applicantName', r.applicant_name, ''),
      coalesce(d->>'applicantEmail', r.applicant_email, ''),
      coalesce(d->>'comment',''), coalesce(d->'stores','[]'::jsonb)
    );
  elsif r.status in ('submitted','accepted') then
    perform public.save_service_request_draft(
      r.id, coalesce(d->>'title', r.title),
      coalesce(nullif(d->>'executorAccountId','')::uuid, r.executor_account_id),
      r.applicant_name, r.applicant_email, coalesce(d->>'comment',''), coalesce(d->'stores','[]'::jsonb)
    );
    update public.service_requests
    set title=coalesce(d->>'title', title),
        comment=nullif(btrim(coalesce(d->>'comment','')), ''),
        updated_at=now()
    where id=r.id;
    for v_store in select value from jsonb_array_elements(coalesce(d->'stores','[]'::jsonb)) loop
      update public.service_request_stores
      set delivery_mode=coalesce(v_store->>'delivery_mode', delivery_mode),
          intake_mode=coalesce(v_store->>'intake_mode', intake_mode),
          payload=coalesce(v_store->'payload', payload),
          updated_at=now()
      where request_id=r.id and deleted_at is null
        and applicant_store_id=(v_store->>'store_id')::uuid;
    end loop;
  end if;
  perform public.commit_request_new_products(r.id);
end $$;

create or replace function public.validate_service_request_intake(
  p_payload jsonb,p_intake_mode text
) returns boolean language plpgsql immutable set search_path=public as $$
declare
  v_items jsonb:=p_payload->'items';
  v_supplies jsonb:=p_payload->'supplies';
  v_supply jsonb;
  v_box jsonb;
  v_item jsonb;
  v_box_item jsonb;
  v_packed integer;
begin
  if jsonb_typeof(v_items) is distinct from 'array' or jsonb_array_length(v_items)=0 then
    raise exception 'Добавьте товары с положительным количеством';
  end if;
  for v_item in select value from jsonb_array_elements(v_items) loop
    if coalesce(v_item->>'source','')='new' then
      if coalesce((v_item->>'qty')::integer,0)<1
         or nullif(btrim(v_item->>'article'),'') is null
         or nullif(btrim(v_item->>'subject'),'') is null
         or nullif(btrim(v_item->>'color'),'') is null
         or nullif(btrim(v_item->>'size'),'') is null then
        raise exception 'У нового товара нужны артикул заказа, предмет, цвет, размер и положительное количество';
      end if;
    elsif coalesce((v_item->>'qty')::integer,0)<1 or
       (nullif(btrim(v_item->>'barcode'),'') is null and
        nullif(btrim(v_item->>'name'),'') is null) then
      raise exception 'У каждого товара нужны название или баркод и положительное количество';
    end if;
  end loop;
  if exists(select 1 from jsonb_array_elements(v_items) item
            where nullif(btrim(item->>'barcode'),'') is not null
            group by item->>'barcode' having count(*)>1) then
    raise exception 'Объедините повторяющиеся баркоды в одну строку';
  end if;
  if p_intake_mode<>'boxes' then return true; end if;
  if jsonb_typeof(v_supplies) is distinct from 'array' or jsonb_array_length(v_supplies)=0 then
    raise exception 'Добавьте непустую поставку для готовых коробов';
  end if;
  for v_supply in select value from jsonb_array_elements(v_supplies) loop
    if nullif(btrim(v_supply->>'warehouse_name'),'') is null or
       jsonb_typeof(v_supply->'boxes') is distinct from 'array' or
       jsonb_array_length(v_supply->'boxes')=0 then
      raise exception 'У каждой поставки должны быть склад и короба';
    end if;
    for v_box in select value from jsonb_array_elements(v_supply->'boxes') loop
      if jsonb_typeof(v_box->'items') is distinct from 'array' or
         jsonb_array_length(v_box->'items')=0 then
        raise exception 'Пустой короб нельзя подтвердить';
      end if;
      for v_box_item in select value from jsonb_array_elements(v_box->'items') loop
        if nullif(btrim(v_box_item->>'barcode'),'') is null or
           coalesce((v_box_item->>'qty')::integer,0)<1 or
           not exists(select 1 from jsonb_array_elements(v_items) item
                      where item->>'barcode'=v_box_item->>'barcode') then
          raise exception 'У каждого товара в коробе нужен баркод, положительное количество и строка в заявке';
        end if;
      end loop;
    end loop;
  end loop;
  for v_item in select value from jsonb_array_elements(v_items) loop
    if nullif(btrim(v_item->>'barcode'),'') is null then
      raise exception 'Для распределения по коробам каждому товару нужен баркод';
    end if;
    select coalesce(sum((box_item->>'qty')::integer),0) into v_packed
    from jsonb_array_elements(v_supplies) supply
    cross join lateral jsonb_array_elements(supply->'boxes') box
    cross join lateral jsonb_array_elements(box->'items') box_item
    where box_item->>'barcode'=v_item->>'barcode';
    if v_packed<>(v_item->>'qty')::integer then
      raise exception 'Количество товара % в коробах (%) не совпадает с заявкой (%)',
        v_item->>'barcode',v_packed,v_item->>'qty';
    end if;
  end loop;
  return true;
end $$;

do $$ declare src text; next_src text;
begin
  src := pg_get_functiondef('public.submit_service_request_v41(uuid)'::regprocedure);
  if strpos(src, 'status=''accepted''')>0 then
  next_src := regexp_replace(src,
    'if v_self then\s+update public\.fulfillment_batches set request_acceptance_status=''accepted'',updated_at=now\(\)\s+where id=v_batch\.id;\s+end if;',
    '', 'n');
  next_src := regexp_replace(next_src,
    'if v_self then\s+update public\.service_requests set status=''accepted'',accepted_at=now\(\),updated_at=now\(\)\s+where id=p_request_id;\s+update public\.service_request_versions set event_type=''accepted'',\s+snapshot=public\.request_snapshot\(p_request_id\)\s+where request_id=p_request_id and version=1;\s+update public\.service_request_events set event_type=''accepted''\s+where request_id=p_request_id and event_type=''submitted'';\s+end if;',
    '', 'n');
  if next_src = src or strpos(next_src, 'status=''accepted''')>0 then
    raise exception 'Не удалось снять автопринятие своей заявки';
  end if;
  execute next_src;
  end if;
end $$;

do $$ declare src text; next_src text;
begin
  src := pg_get_functiondef('public.reassign_rejected_service_request(uuid,uuid)'::regprocedure);
  if strpos(src, 'status=''accepted''')>0 then
  next_src := replace(src, 'update public.service_requests set status=''accepted'',accepted_at=now() where id=r.id;', '');
  next_src := replace(next_src, 'update public.fulfillment_batches set request_acceptance_status=''accepted'' where source_request_id=r.id;', '');
  if next_src = src or strpos(next_src, 'status=''accepted''')>0 then
    raise exception 'Не удалось снять автопринятие при смене исполнителя на себя';
  end if;
  execute next_src;
  end if;
end $$;

do $$ declare src text; next_src text;
begin
  src := pg_get_functiondef('public.publish_service_request_correction(uuid)'::regprocedure);
  if strpos(src, 'line->>''size''')=0 then
    next_src := replace(src,
      'lower(coalesce(btrim(line->>''article''),'''')))',
      'lower(coalesce(btrim(line->>''article''),''''))||'':''||lower(coalesce(btrim(line->>''size''),'''')))');
    next_src := replace(next_src,
      'lower(coalesce(btrim(v_line->>''article''),'''')));',
      'lower(coalesce(btrim(v_line->>''article''),''''))||'':''||lower(coalesce(btrim(v_line->>''size''),'''')));');
    next_src := replace(next_src,
      'lower(coalesce(btrim(item.article),'''')))',
      'lower(coalesce(btrim(item.article),''''))||'':''||lower(coalesce(btrim(item.size),'''')))');
    next_src := replace(next_src,
      'product_name=nullif(v_line->>''name'',''''),article=nullif(v_line->>''article'',''''),',
      'product_name=nullif(v_line->>''name'',''''),article=nullif(v_line->>''article'',''''),size=nullif(v_line->>''size'',''''),color=nullif(v_line->>''color'',''''),');
    next_src := replace(next_src,
      'batch_id,pipeline_stage_id,barcode,product_name,article,',
      'batch_id,pipeline_stage_id,barcode,product_name,size,color,article,');
    next_src := replace(next_src,
      'nullif(v_line->>''name'',''''),nullif(v_line->>''article'',''''),',
      'nullif(v_line->>''name'',''''),nullif(v_line->>''size'',''''),nullif(v_line->>''color'',''''),nullif(v_line->>''article'',''''),');
    if next_src = src
       or strpos(next_src, 'line->>''size''')=0
       or strpos(next_src, 'v_line->>''size''')=0
       or strpos(next_src, 'item.size')=0 then
      raise exception 'Не удалось учесть размер нового товара при корректировке';
    end if;
    execute next_src;
  end if;
end $$;

revoke all on function public.replace_request_new_product_draft(uuid,uuid,jsonb) from public,anon;
revoke all on function public.commit_request_new_products(uuid) from public,anon,authenticated;
revoke all on function public.request_new_product_can_read(uuid) from public,anon;
revoke all on function public.seed_request_new_product_draft(uuid) from public,anon;
revoke all on function public.discard_request_new_product_draft(uuid) from public,anon;
revoke all on function public.commit_service_request_editor(uuid,uuid) from public,anon;
grant execute on function public.replace_request_new_product_draft(uuid,uuid,jsonb) to authenticated;
grant execute on function public.seed_request_new_product_draft(uuid) to authenticated;
grant execute on function public.discard_request_new_product_draft(uuid) to authenticated;
grant execute on function public.commit_service_request_editor(uuid,uuid) to authenticated;
grant execute on function public.request_new_product_can_read(uuid) to authenticated;

notify pgrst, 'reload schema';

commit;
