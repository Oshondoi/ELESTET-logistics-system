-- Any permitted device may open and edit the same request draft.
-- Last save wins. Permission checks stay.

create or replace function public.open_service_request_work_draft(p_request_id uuid, p_device_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_request public.service_requests%rowtype; v_draft public.service_request_work_drafts%rowtype;
begin
  if p_device_id is null then raise exception 'Неизвестное устройство'; end if;
  select * into v_request from public.service_requests where id=p_request_id and deleted_at is null for update;
  if not found or v_request.status not in ('draft','submitted','accepted') or
     not public.request_user_has_permission(v_request.applicant_account_id,'request_create') then
    raise exception 'Черновик заявки недоступен';
  end if;
  insert into public.service_request_work_drafts(request_id) values(p_request_id)
  on conflict(request_id) do nothing;
  select * into v_draft from public.service_request_work_drafts where request_id=p_request_id for update;
  update public.service_request_work_drafts
  set lease_last_seen=now() where request_id=p_request_id;
  return v_draft.draft;
end $$;

create or replace function public.heartbeat_service_request_work_draft(p_request_id uuid, p_device_id uuid)
returns boolean language plpgsql security definer set search_path=public as $$
begin
  update public.service_request_work_drafts d set lease_last_seen=now()
  from public.service_requests r
  where d.request_id=p_request_id and r.id=d.request_id and r.status in ('draft','submitted','accepted')
    and public.request_user_has_permission(r.applicant_account_id,'request_create');
  return found;
end $$;

create or replace function public.save_service_request_work_draft(
  p_request_id uuid, p_device_id uuid, p_draft jsonb
) returns jsonb language plpgsql security definer set search_path=public as $$
declare v_request public.service_requests%rowtype;
begin
  select * into v_request from public.service_requests where id=p_request_id and deleted_at is null;
  if not found or v_request.status not in ('draft','submitted','accepted') or
     not public.request_user_has_permission(v_request.applicant_account_id,'request_create') then
    raise exception 'Черновик заявки недоступен';
  end if;
  if jsonb_typeof(coalesce(p_draft,'{}'::jsonb))<>'object' then
    raise exception 'Некорректные данные черновика';
  end if;
  update public.service_request_work_drafts
  set draft=p_draft, lease_last_seen=now(), saved_by=auth.uid(), updated_at=now()
  where request_id=p_request_id;
  if not found then raise exception 'Черновик заявки недоступен'; end if;
  return jsonb_build_object('ok',true);
end $$;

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
    where request_id=p_request_id
  ) then
    raise exception 'Черновик заявки недоступен';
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

create or replace function public.commit_service_request_editor(p_request_id uuid, p_device_id uuid)
returns void language plpgsql security definer set search_path=public as $$
declare r public.service_requests%rowtype; d jsonb; v_store jsonb;
begin
  select * into r from public.service_requests where id=p_request_id and deleted_at is null for update;
  if not found or not public.request_user_has_permission(r.applicant_account_id,'request_create') then
    raise exception 'Заявка недоступна';
  end if;
  select draft into d from public.service_request_work_drafts
  where request_id=r.id for update;
  if not found then raise exception 'Черновик заявки недоступен'; end if;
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

create or replace function public.submit_service_request(p_request_id uuid, p_device_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare r public.service_requests%rowtype; d jsonb; result jsonb;
begin
  select * into r from public.service_requests where id=p_request_id for update;
  if not found or not public.request_user_has_permission(r.applicant_account_id,'request_create') then raise exception 'Заявка недоступна'; end if;
  select draft into d from public.service_request_work_drafts
  where request_id=r.id for update;
  if not found then
    if r.status in ('submitted','accepted') and not exists(select 1 from public.service_request_work_drafts where request_id=r.id) then
      return public.submit_service_request(r.id);
    end if;
    raise exception 'Черновик заявки недоступен';
  end if;
  perform set_config('app.request_work_lease_verified','on',true);
  if r.status in ('submitted','accepted') then
    perform public.save_service_request_draft(r.id,coalesce(d->>'title',r.title),
      coalesce(nullif(d->>'executorAccountId','')::uuid,r.executor_account_id),r.applicant_name,r.applicant_email,
      coalesce(d->>'comment',''),coalesce(d->'stores','[]'::jsonb));
  end if;
  result:=public.submit_service_request(r.id);
  delete from public.service_request_work_drafts where request_id=r.id;
  return result;
end $$;

notify pgrst, 'reload schema';
