-- Order number on a client request. Repeats are allowed: no unique index.
alter table public.service_requests add column if not exists order_number text;

create or replace function public.set_service_request_order_number(
  p_request_id uuid,
  p_order_number text
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.service_requests%rowtype;
begin
  select * into v from public.service_requests where id = p_request_id and deleted_at is null for update;
  if not found or not public.request_user_has_permission(v.applicant_account_id, 'request_create') then
    raise exception 'Нет права редактировать заявку';
  end if;
  update public.service_requests
  set order_number = nullif(btrim(coalesce(p_order_number, '')), ''), updated_at = now()
  where id = p_request_id;
end $$;

revoke all on function public.set_service_request_order_number(uuid, text) from public, anon, authenticated;
grant execute on function public.set_service_request_order_number(uuid, text) to authenticated;
