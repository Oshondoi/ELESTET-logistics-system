-- Self-order accept must reuse the applicant store.
-- Copying that store into the same company created a duplicate card.
-- Safe to run again.

create or replace function public.accept_service_request_impl(p_request_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request public.service_requests%rowtype;
  v_group public.service_request_stores%rowtype;
  v_source public.stores%rowtype;
  v_link public.store_links%rowtype;
  v_executor_store uuid;
  v_version integer;
  v_stage_id uuid;
  v_self boolean;
begin
  select * into v_request from public.service_requests where id = p_request_id for update;
  if not found or not public.is_account_member(v_request.executor_account_id) then
    raise exception 'Заявка недоступна исполнителю';
  end if;
  if v_request.status <> 'submitted' then
    raise exception 'Заявка уже обработана';
  end if;

  v_self := v_request.applicant_account_id = v_request.executor_account_id;

  for v_group in
    select * from public.service_request_stores
    where request_id = p_request_id and deleted_at is null
  loop
    select * into v_source from public.stores where id = v_group.applicant_store_id;
    select * into v_link
    from public.store_links
    where applicant_store_id = v_group.applicant_store_id
      and executor_account_id = v_request.executor_account_id;

    if v_self then
      v_executor_store := v_group.applicant_store_id;
      if found then
        if v_link.executor_store_id is distinct from v_executor_store then
          update public.store_links
          set executor_store_id = v_executor_store
          where id = v_link.id;
          v_link.executor_store_id := v_executor_store;
        end if;
      else
        insert into public.store_links(
          applicant_account_id, applicant_store_id, executor_account_id, executor_store_id, created_from_request_id
        ) values (
          v_request.applicant_account_id, v_group.applicant_store_id, v_request.executor_account_id, v_executor_store, p_request_id
        ) returning * into v_link;
      end if;
    elsif found then
      v_executor_store := v_link.executor_store_id;
      if v_executor_store is not null then
        update public.stores
        set deleted_at = null, restored_at = now()
        where id = v_executor_store and deleted_at is not null;
      end if;
    else
      insert into public.stores(
        account_id, customer_account_id, name, marketplace, supplier, supplier_full, address, country, inn, phone
      ) values (
        v_request.executor_account_id, v_request.applicant_account_id, v_source.name, v_source.marketplace,
        v_source.supplier, v_source.supplier_full, v_source.address, v_source.country, v_source.inn, v_source.phone
      ) returning id into v_executor_store;
      insert into public.store_links(
        applicant_account_id, applicant_store_id, executor_account_id, executor_store_id, created_from_request_id
      ) values (
        v_request.applicant_account_id, v_group.applicant_store_id, v_request.executor_account_id, v_executor_store, p_request_id
      ) returning * into v_link;
    end if;

    update public.service_request_stores
    set store_link_id = v_link.id, updated_at = now()
    where id = v_group.id;

    update public.fulfillment_batches
    set executor_store_id = v_executor_store,
        store_link_id = v_link.id,
        request_acceptance_status = 'accepted',
        updated_at = now()
    where id = v_group.batch_id;

    if not exists(select 1 from public.batch_pipeline_stages where batch_id = v_group.batch_id) then
      insert into public.batch_pipeline_stages(
        batch_id, owner_account_id, partner_account_id, order_index, name, current_stage, status,
        stage_otk, stage_packaging, stage_marking, stage_packing, stage_logistics, activated_at
      )
      select b.id, b.account_id, v_request.executor_account_id, 0, 'Исполнитель', 'reception', 'active',
        b.stage_otk, b.stage_packaging, b.stage_marking, b.stage_packing, b.stage_logistics, now()
      from public.fulfillment_batches b
      where b.id = v_group.batch_id
      returning id into v_stage_id;

      perform set_config('app.pipeline_internal', 'on', true);
      update public.fulfillment_items
      set pipeline_stage_id = v_stage_id
      where batch_id = v_group.batch_id and pipeline_stage_id is null;
      perform set_config('app.pipeline_internal', 'off', true);
    end if;
  end loop;

  v_version := v_request.current_version + 1;
  update public.service_requests
  set status = 'accepted', accepted_at = now(), current_version = v_version, updated_at = now()
  where id = p_request_id;
  insert into public.service_request_versions(request_id, version, event_type, snapshot, confirmed_by)
  values (p_request_id, v_version, 'accepted', public.request_snapshot(p_request_id), auth.uid());
  insert into public.service_request_events(request_id, event_type, actor_id)
  values (p_request_id, 'accepted', auth.uid());
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.accept_service_request_impl(uuid) from public, anon, authenticated;

-- Relink already accepted self-orders to the original store, then archive unused copies.
-- Physical delete is blocked: stores are removed only by deleted_at.
update public.store_links sl
set executor_store_id = sl.applicant_store_id
where sl.applicant_account_id = sl.executor_account_id
  and sl.executor_store_id is distinct from sl.applicant_store_id;

update public.fulfillment_batches b
set executor_store_id = b.applicant_store_id,
    updated_at = now()
where b.applicant_store_id is not null
  and b.executor_store_id is not null
  and b.account_id = b.operator_account_id
  and b.executor_store_id is distinct from b.applicant_store_id
  and exists (
    select 1
    from public.stores copy
    where copy.id = b.executor_store_id
      and copy.account_id = copy.customer_account_id
  );

do $$
declare
  v_copy record;
begin
  for v_copy in
    select s.id
    from public.stores s
    where s.customer_account_id = s.account_id
  loop
    if exists (select 1 from public.store_links where executor_store_id = v_copy.id or applicant_store_id = v_copy.id)
      or exists (select 1 from public.fulfillment_batches where store_id = v_copy.id or applicant_store_id = v_copy.id or executor_store_id = v_copy.id)
      or exists (select 1 from public.service_request_stores where applicant_store_id = v_copy.id)
      or exists (select 1 from public.products where store_id = v_copy.id)
      or exists (select 1 from public.service_request_new_products where store_id = v_copy.id)
      or exists (select 1 from public.service_request_new_product_drafts where store_id = v_copy.id)
    then
      raise exception 'Копия магазина % ещё используется', v_copy.id;
    end if;
    update public.stores
    set deleted_at = now()
    where id = v_copy.id
      and deleted_at is null;
  end loop;
end $$;
