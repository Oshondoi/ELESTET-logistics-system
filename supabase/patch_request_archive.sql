-- Request deletion follows batch archive: soft delete, restore, no expiry.

create or replace function public.remove_service_requests(p_request_ids uuid[])
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  v_request public.service_requests%rowtype;
  v_archived integer:=0;
begin
  if p_request_ids is null or cardinality(p_request_ids)=0 then
    return jsonb_build_object('archived',0);
  end if;
  if cardinality(p_request_ids)>100 then raise exception 'За один раз можно выбрать не более 100 заявок'; end if;
  for v_request in
    select * from public.service_requests where id=any(p_request_ids) and deleted_at is null order by id for update
  loop
    if not public.request_user_has_permission(v_request.applicant_account_id,'request_create') then
      raise exception 'Нет права удалить заявку R-%',v_request.short_id;
    end if;
    update public.service_requests
    set deleted_at=now(), updated_at=now()
    where id=v_request.id;
    v_archived:=v_archived+1;
  end loop;
  if (select count(distinct selected.id) from unnest(p_request_ids) as selected(id)) <> v_archived then
    raise exception 'Некоторые выбранные заявки не найдены';
  end if;
  return jsonb_build_object('archived',v_archived);
end $$;

create or replace function public.restore_service_requests(p_request_ids uuid[])
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  v_request public.service_requests%rowtype;
  v_restored integer:=0;
begin
  if p_request_ids is null or cardinality(p_request_ids)=0 then
    return jsonb_build_object('restored',0);
  end if;
  if cardinality(p_request_ids)>100 then raise exception 'За один раз можно выбрать не более 100 заявок'; end if;
  for v_request in
    select * from public.service_requests where id=any(p_request_ids) and deleted_at is not null order by id for update
  loop
    if not public.request_user_has_permission(v_request.applicant_account_id,'request_create') then
      raise exception 'Нет права восстановить заявку R-%',v_request.short_id;
    end if;
    update public.service_requests
    set deleted_at=null, updated_at=now()
    where id=v_request.id;
    v_restored:=v_restored+1;
  end loop;
  if (select count(distinct selected.id) from unnest(p_request_ids) as selected(id)) <> v_restored then
    raise exception 'Некоторые выбранные заявки не найдены';
  end if;
  return jsonb_build_object('restored',v_restored);
end $$;

drop policy if exists service_requests_select on public.service_requests;
create policy service_requests_select on public.service_requests for select using (
  public.request_user_has_permission(applicant_account_id,'request_view')
  or (current_version>0 and public.request_user_has_permission(executor_account_id,'request_view'))
);

drop policy if exists request_stores_select on public.service_request_stores;
create policy request_stores_select on public.service_request_stores for select using (
  public.service_request_stores.deleted_at is null and exists(
    select 1 from public.service_requests r where r.id=request_id and (
      public.request_user_has_permission(r.applicant_account_id,'request_view')
      or (r.current_version>0 and public.request_user_has_permission(r.executor_account_id,'request_view'))
    )
  )
);

revoke all on function public.remove_service_requests(uuid[]) from public,anon,authenticated;
revoke all on function public.restore_service_requests(uuid[]) from public,anon,authenticated;
grant execute on function public.remove_service_requests(uuid[]) to authenticated;
grant execute on function public.restore_service_requests(uuid[]) to authenticated;

notify pgrst, 'reload schema';
