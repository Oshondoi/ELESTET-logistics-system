-- Рейс получает номер сразу при создании.
-- Черновик и draft_number больше не используются.
-- Уже выданные номера не меняются.
-- Рейсы без номера получают следующий свободный номер по created_at.

begin;

create or replace function public.next_trip_number(p_account_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  last_trip_num text;
  prefix        text;
  seq           integer;
begin
  perform pg_advisory_xact_lock(hashtext(p_account_id::text));

  select trip_number
    from public.trips
   where account_id = p_account_id
     and trip_number is not null
   order by
     length(regexp_replace(trip_number, '[0-9]+$', '')) desc,
     regexp_replace(trip_number, '[0-9]+$', '') desc,
     (substring(trip_number from '(\d+)$'))::integer desc
   limit 1
    into last_trip_num;

  if last_trip_num is null then
    return 'A1';
  end if;

  prefix := regexp_replace(last_trip_num, '[0-9]+$', '');
  seq := (substring(last_trip_num from '(\d+)$'))::integer;

  if seq < 9999 then
    return prefix || (seq + 1)::text;
  end if;

  return public.increment_trip_prefix(prefix) || '1';
end;
$$;

revoke all on function public.next_trip_number(uuid) from public;

do $$
declare
  acc uuid;
  trip_id uuid;
begin
  for acc in
    select distinct account_id
      from public.trips
     where trip_number is null
  loop
    for trip_id in
      select id
        from public.trips
       where account_id = acc
         and trip_number is null
       order by created_at, id
    loop
      update public.trips
         set trip_number = public.next_trip_number(acc)
       where id = trip_id;
    end loop;
  end loop;
end $$;

alter table public.trips
  drop column if exists draft_number;

create or replace function public.create_trip(
  p_account_id uuid,
  p_carrier text,
  p_departure_date date default null,
  p_status text default 'Формируется',
  p_payment_status text default 'Не оплачено',
  p_comment text default ''
)
returns public.trips
language plpgsql
security definer
set search_path = public
as $$
declare
  created_trip public.trips;
begin
  insert into public.trips (
    account_id, trip_number, carrier, departure_date,
    status, payment_status, comment
  )
  values (
    p_account_id, public.next_trip_number(p_account_id), p_carrier, p_departure_date,
    p_status, p_payment_status, coalesce(p_comment, '')
  )
  returning * into created_trip;

  return created_trip;
end;
$$;

create or replace function public.update_trip_status(
  p_account_id uuid,
  p_trip_id    uuid,
  p_status     text
)
returns public.trips
language plpgsql
security definer
set search_path = public
as $$
declare
  current_trip public.trips;
  updated_trip public.trips;
  now_ts       timestamptz := now();
begin
  select * from public.trips
   where id = p_trip_id and account_id = p_account_id
   for update
    into current_trip;

  if not found then
    raise exception 'Trip not found';
  end if;

  update public.trips
     set status      = p_status,
         arrived_at  = case when p_status = 'Прибыл'   and arrived_at  is null then now_ts else arrived_at  end,
         finished_at = case when p_status = 'Завершён'  and finished_at is null then now_ts else finished_at end
   where id = p_trip_id
  returning * into updated_trip;

  return updated_trip;
end;
$$;

alter table public.trips
  alter column trip_number set not null;

grant execute on function public.create_trip(uuid, text, date, text, text, text) to authenticated;
grant execute on function public.update_trip_status(uuid, uuid, text) to authenticated;

commit;
