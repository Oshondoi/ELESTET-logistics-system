-- Входящая заявка: убрать ответственного и начало работы.
-- Принятие производства может сразу записать план занятости.
-- Safe to run again.

create or replace function public.request_user_has_permission(p_account_id uuid, p_permission text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_permission in ('request_view','request_create','request_manage','request_history_view','client_portal_access_manage','fulfillment_view','fulfillment_manage','stores_manage')
    and (
      exists(select 1 from public.account_members where account_id=p_account_id and user_id=auth.uid() and role in ('owner','admin'))
      or exists(
        select 1 from public.role_assignments ra join public.roles r on r.id=ra.role_id and r.account_id=ra.account_id
        join public.account_members am on am.account_id=ra.account_id and am.user_id=ra.user_id
        where ra.account_id=p_account_id and ra.user_id=auth.uid()
          and coalesce((r.permissions->>p_permission)::boolean,false)
      )
    )
$$;

create or replace function public.notify_request_executor(p_request_id uuid, p_event text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare r public.service_requests%rowtype;
begin
  select * into r from public.service_requests where id=p_request_id;
  if r.executor_account_id is null then return; end if;
  insert into public.batch_notifications(account_id,type,title,body,recipient_user_id,source_request_id)
  select r.executor_account_id,'service_request_'||p_event,
    case when p_event='corrected' then 'Обновлена заявка R-' else 'Новая заявка R-' end||r.short_id,
    case when p_event='corrected' then 'Заявленные данные обновлены. Фактическая приёмка не изменена.'
         else 'Заявка подтверждена и доступна для исполнения.' end,
    am.user_id,r.id
  from public.account_members am
  where am.account_id=r.executor_account_id and (
    am.role in ('owner','admin') or exists(
      select 1 from public.role_assignments ra join public.roles role on role.id=ra.role_id and role.account_id=ra.account_id
      where ra.account_id=am.account_id and ra.user_id=am.user_id
        and coalesce((role.permissions->>'request_manage')::boolean,false)
    )
  ) group by am.user_id;
end $$;

create or replace function public.reassign_rejected_service_request(p_request_id uuid, p_executor_account_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare r public.service_requests%rowtype; e public.accounts%rowtype; v_version integer;
begin
  select * into r from public.service_requests where id=p_request_id and deleted_at is null for update;
  if not found or not public.request_user_has_permission(r.applicant_account_id,'request_create') then raise exception 'Заявка недоступна'; end if;
  if r.status<>'rejected' then raise exception 'Сменить исполнителя можно только после отказа'; end if;
  select * into e from public.accounts where id=p_executor_account_id and deleted_at is null;
  if not found then raise exception 'Выберите действующую компанию'; end if;
  if e.id=r.executor_account_id then raise exception 'Выберите другого исполнителя'; end if;
  if exists(select 1 from public.batch_pipeline_stages s join public.fulfillment_batches b on b.id=s.batch_id
            where b.source_request_id=r.id and s.order_index>0) then
    raise exception 'У заявки уже есть стадия исполнителя';
  end if;
  v_version:=r.current_version+1;
  update public.service_requests set executor_account_id=e.id,executor_company_short_id=e.short_id,
    executor_company_name=e.name,status='submitted',
    accepted_at=null,rejected_at=null,rejection_comment=null,submitted_at=now(),current_version=v_version,updated_at=now()
  where id=r.id;
  update public.fulfillment_batches set operator_account_id=e.id,request_acceptance_status='pending',status='active',updated_at=now()
  where source_request_id=r.id and deleted_at is null;
  update public.service_request_work_drafts set draft=jsonb_set(draft,'{executorAccountId}',to_jsonb(e.id)),
    lease_device=null,lease_last_seen=null where request_id=r.id;
  if e.id=r.applicant_account_id then
    update public.batch_pipeline_stages s set status='active',current_stage='reception',completed_at=null,name='Исполнитель',
      stage_otk=b.stage_otk,stage_packaging=b.stage_packaging,stage_marking=b.stage_marking,stage_logistics=b.stage_logistics
    from public.fulfillment_batches b where b.id=s.batch_id and b.source_request_id=r.id and s.order_index=0;
    update public.fulfillment_items i set qty_received=0,qty_defect=0
    from public.fulfillment_batches b where b.id=i.batch_id and b.source_request_id=r.id;
  end if;
  insert into public.service_request_versions(request_id,version,event_type,snapshot,confirmed_by)
  values(r.id,v_version,'submitted',public.request_snapshot(r.id),auth.uid());
  insert into public.service_request_events(request_id,event_type,details,actor_id)
  values(r.id,'executor_changed',jsonb_build_object('previous_executor_account_id',r.executor_account_id,'executor_account_id',e.id),auth.uid());
  perform public.notify_request_executor(r.id,'submitted');
  return jsonb_build_object('ok',true,'request_id',r.id,'version',v_version);
end $$;

drop function if exists public.assign_service_request_responsible(uuid, uuid);
drop function if exists public.start_service_request_work(uuid);

do $$
declare
  v_def text;
begin
  select pg_get_functiondef('public.get_client_request_tracking(uuid,uuid)'::regprocedure) into v_def;
  v_def := replace(
    v_def,
    '''created_at'',r.created_at,''updated_at'',r.updated_at,''work_started_at'',r.work_started_at,',
    '''created_at'',r.created_at,''updated_at'',r.updated_at,'
  );
  execute v_def;
end $$;

alter table public.service_requests drop column if exists responsible_user_id;
alter table public.service_requests drop column if exists work_started_at;

update public.roles
set permissions = permissions - 'request_assign' - 'request_start_work'
where permissions ? 'request_assign' or permissions ? 'request_start_work';

create or replace function public.accept_service_request_with_plan(
  p_request_id uuid,
  p_plan_start date default null,
  p_plan_end date default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.service_requests%rowtype;
  v_title text;
begin
  select * into r from public.service_requests where id = p_request_id and deleted_at is null for update;
  if not found then
    raise exception 'Заявка недоступна';
  end if;
  if (p_plan_start is null) <> (p_plan_end is null) then
    raise exception 'Укажите обе даты плана';
  end if;
  if p_plan_start is not null and p_plan_end < p_plan_start then
    raise exception 'Дата конца плана раньше даты начала';
  end if;

  perform public.accept_service_request(p_request_id);

  if r.service_type = 'production' and p_plan_start is not null and p_plan_end is not null then
    v_title := concat_ws(' · ',
      coalesce(nullif(btrim(r.order_number), ''), '—'),
      'R-' || r.short_id::text,
      coalesce(nullif(btrim(r.title), ''), 'Заявка R-' || r.short_id::text)
    );
    insert into public.workshop_occupancies(account_id, title, plan_start, plan_end, created_by)
    values (r.executor_account_id, v_title, p_plan_start, p_plan_end, auth.uid());
  end if;

  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.accept_service_request_with_plan(uuid, date, date) from public, anon, authenticated;
grant execute on function public.accept_service_request_with_plan(uuid, date, date) to authenticated;
