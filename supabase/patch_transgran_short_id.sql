-- Короткий номер документа трансграна: DT-1, DT-2 внутри компании.
-- Номер не повторяется после удаления документа.
-- Safe to run again.

alter table public.transgran_shipments
  add column if not exists short_id integer;

do $$
declare
  v_name text;
begin
  select constraint_row.conname into v_name
  from pg_constraint constraint_row
  where constraint_row.conrelid = 'public.account_number_counters'::regclass
    and constraint_row.contype = 'c'
    and pg_get_constraintdef(constraint_row.oid) ilike '%entity%';
  if v_name is not null then
    execute format('alter table public.account_number_counters drop constraint %I', v_name);
  end if;
end $$;

alter table public.account_number_counters
  add constraint account_number_counters_entity_check
  check (entity in ('store', 'batch', 'group', 'transgran'));

create or replace function public.next_account_number(p_account_id uuid, p_entity text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_value integer;
begin
  if p_entity not in ('store', 'batch', 'group', 'transgran') then
    raise exception 'Unknown number scope';
  end if;
  insert into public.account_number_counters(account_id, entity, last_value)
  values (p_account_id, p_entity, 1)
  on conflict (account_id, entity) do update
  set last_value = public.account_number_counters.last_value + 1
  returning last_value into v_value;
  return v_value;
end $$;

with numbered as (
  select
    shipment.id,
    shipment.account_id,
    row_number() over (partition by shipment.account_id order by shipment.created_at, shipment.id) as n
  from public.transgran_shipments shipment
  where shipment.short_id is null
),
base as (
  select account_id, coalesce(max(short_id), 0) as max_id
  from public.transgran_shipments
  group by account_id
)
update public.transgran_shipments shipment
set short_id = base.max_id + numbered.n
from numbered
join base on base.account_id = numbered.account_id
where shipment.id = numbered.id;

insert into public.account_number_counters(account_id, entity, last_value)
select account_id, 'transgran', coalesce(max(short_id), 0)
from public.transgran_shipments
group by account_id
on conflict (account_id, entity) do update
set last_value = greatest(public.account_number_counters.last_value, excluded.last_value);

alter table public.transgran_shipments
  alter column short_id set not null;

create unique index if not exists transgran_shipments_account_short_id_uidx
  on public.transgran_shipments (account_id, short_id);

create or replace function public.assign_transgran_short_id()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.short_id is null then
    new.short_id := public.next_account_number(new.account_id, 'transgran');
  end if;
  return new;
end $$;

drop trigger if exists transgran_short_id_trigger on public.transgran_shipments;
create trigger transgran_short_id_trigger
before insert on public.transgran_shipments
for each row execute function public.assign_transgran_short_id();
