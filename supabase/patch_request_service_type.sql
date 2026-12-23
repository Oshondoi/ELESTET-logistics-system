-- Тип услуги заявки и номер R внутри компании заказчика.
-- Safe to run again.

alter table public.service_requests
  add column if not exists service_type text;

alter table public.service_requests
  drop constraint if exists service_requests_service_type_check;

alter table public.service_requests
  add constraint service_requests_service_type_check
  check (
    service_type is null
    or service_type in ('production', 'fulfillment', 'transport')
  );

alter table public.account_number_counters
  drop constraint if exists account_number_counters_entity_check;

alter table public.account_number_counters
  add constraint account_number_counters_entity_check
  check (entity in ('store', 'batch', 'group', 'transgran', 'request'));

create or replace function public.next_account_number(p_account_id uuid, p_entity text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_value integer;
begin
  if p_entity not in ('store', 'batch', 'group', 'transgran', 'request') then
    raise exception 'Unknown number scope';
  end if;
  insert into public.account_number_counters(account_id, entity, last_value)
  values (p_account_id, p_entity, 1)
  on conflict (account_id, entity) do update
  set last_value = public.account_number_counters.last_value + 1
  returning last_value into v_value;
  return v_value;
end $$;

alter table public.service_requests
  drop constraint if exists service_requests_short_id_key;

alter table public.service_requests
  alter column short_id drop default;

create or replace function public.assign_service_request_short_id()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.short_id is null then
    new.short_id := public.next_account_number(new.applicant_account_id, 'request');
  end if;
  return new;
end $$;

drop trigger if exists service_request_short_id_trigger on public.service_requests;
create trigger service_request_short_id_trigger
before insert on public.service_requests
for each row execute function public.assign_service_request_short_id();

do $$
declare
  v_request public.service_requests%rowtype;
begin
  select * into v_request
  from public.service_requests
  where short_id = 197
    and title = 'Заявка 23.12.2026'
    and order_number = '43'
  for update;

  if not found then
    if exists (
      select 1
      from public.service_requests
      where short_id = 1
        and service_type = 'production'
        and title = 'Заявка 23.12.2026'
        and order_number = '43'
    ) then
      return;
    end if;
    raise exception 'Заявка R-197 не найдена';
  end if;

  update public.service_requests
  set short_id = 1,
      service_type = 'production',
      updated_at = now()
  where id = v_request.id;
end $$;

create unique index if not exists service_requests_applicant_short_id_uidx
  on public.service_requests (applicant_account_id, short_id);

insert into public.account_number_counters(account_id, entity, last_value)
select applicant_account_id, 'request', coalesce(max(short_id), 0)
from public.service_requests
group by applicant_account_id
on conflict (account_id, entity) do update
set last_value = greatest(public.account_number_counters.last_value, excluded.last_value);

update public.account_number_counters counter
set last_value = 1
from public.service_requests request
where request.short_id = 1
  and request.service_type = 'production'
  and request.title = 'Заявка 23.12.2026'
  and request.order_number = '43'
  and counter.account_id = request.applicant_account_id
  and counter.entity = 'request';

create or replace function public.set_service_request_service_type(
  p_request_id uuid,
  p_service_type text
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.service_requests%rowtype;
  v_type text := nullif(btrim(coalesce(p_service_type, '')), '');
begin
  select * into v from public.service_requests where id = p_request_id and deleted_at is null for update;
  if not found or not public.request_user_has_permission(v.applicant_account_id, 'request_create') then
    raise exception 'Нет права редактировать заявку';
  end if;
  if v_type is null or v_type not in ('production', 'fulfillment', 'transport') then
    raise exception 'Выберите тип услуги';
  end if;
  update public.service_requests
  set service_type = v_type, updated_at = now()
  where id = p_request_id;
end $$;

revoke all on function public.set_service_request_service_type(uuid, text) from public, anon, authenticated;
grant execute on function public.set_service_request_service_type(uuid, text) to authenticated;

create or replace function public.copy_service_request_impl(p_request_id uuid)
returns public.service_requests
language plpgsql
security definer
set search_path = public
as $$
declare
  v_source public.service_requests%rowtype;
  v_copy public.service_requests%rowtype;
begin
  select * into v_source from public.service_requests where id = p_request_id;
  if not found or not public.is_account_member(v_source.applicant_account_id) then
    raise exception 'Заявка недоступна';
  end if;
  insert into public.service_requests(
    applicant_account_id,
    applicant_company_short_id,
    applicant_company_name,
    title,
    applicant_name,
    applicant_email,
    comment,
    copied_from_request_id,
    service_type
  )
  values (
    v_source.applicant_account_id,
    v_source.applicant_company_short_id,
    v_source.applicant_company_name,
    v_source.title,
    v_source.applicant_name,
    v_source.applicant_email,
    v_source.comment,
    p_request_id,
    v_source.service_type
  )
  returning * into v_copy;
  insert into public.service_request_stores(request_id, applicant_store_id, position, delivery_mode, intake_mode, payload)
  select v_copy.id, applicant_store_id, position, delivery_mode, intake_mode, payload
  from public.service_request_stores
  where request_id = p_request_id and deleted_at is null;
  return v_copy;
end $$;
