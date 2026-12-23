-- Reopening a request must not replace saved stores with an empty work draft.

create or replace function public.open_service_request_work_draft(p_request_id uuid, p_device_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  v_request public.service_requests%rowtype;
  v_draft public.service_request_work_drafts%rowtype;
  v_saved jsonb;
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
  if coalesce(jsonb_array_length(v_draft.draft->'stores'), 0) = 0
     and exists(
       select 1 from public.service_request_stores s
       where s.request_id=p_request_id and s.deleted_at is null
     ) then
    select coalesce(jsonb_agg(jsonb_build_object(
      'store_id', s.applicant_store_id,
      'position', s.position,
      'delivery_mode', s.delivery_mode,
      'intake_mode', s.intake_mode,
      'payload', s.payload
    ) order by s.position), '[]'::jsonb)
    into v_saved
    from public.service_request_stores s
    where s.request_id=p_request_id and s.deleted_at is null;
    v_draft.draft := coalesce(v_draft.draft, '{}'::jsonb) || jsonb_build_object(
      'title', coalesce(v_draft.draft->>'title', v_request.title, ''),
      'executorAccountId', coalesce(v_draft.draft->>'executorAccountId', v_request.executor_account_id::text),
      'applicantName', coalesce(v_draft.draft->>'applicantName', v_request.applicant_name, ''),
      'applicantEmail', coalesce(v_draft.draft->>'applicantEmail', v_request.applicant_email, ''),
      'comment', coalesce(v_draft.draft->>'comment', v_request.comment, ''),
      'stores', v_saved
    );
    update public.service_request_work_drafts
    set draft=v_draft.draft, lease_last_seen=now(), updated_at=now()
    where request_id=p_request_id;
  else
    update public.service_request_work_drafts
    set lease_last_seen=now() where request_id=p_request_id;
  end if;
  return v_draft.draft;
end $$;

notify pgrst, 'reload schema';
