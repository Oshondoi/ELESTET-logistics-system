-- Недвижимость. Отдельная схема, без связей с таблицами ELESTET.
-- Позже эти две таблицы выгружаются в Excel и переносятся на свою базу.

create schema if not exists realty;

create or replace function realty.is_owner()
returns boolean
language sql
stable
as $$
  select lower(coalesce(auth.jwt() ->> 'email', '')) = 'sydykovsam@gmail.com'
$$;

create table if not exists realty.buyers (
  id uuid primary key default gen_random_uuid(),
  name text,
  phone text,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create sequence if not exists realty.home_short_id_seq;

create table if not exists realty.homes (
  id uuid primary key default gen_random_uuid(),
  short_id integer not null unique default nextval('realty.home_short_id_seq'),
  address text,
  rooms integer,
  area numeric,
  floor integer,
  floors_total integer,
  renovation text,
  housing_class text,
  occupancy text,
  documents text,
  has_elevator boolean,
  price_usd numeric,
  price_kgs numeric,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create or replace function realty.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists realty_buyers_touch on realty.buyers;
create trigger realty_buyers_touch before update on realty.buyers
for each row execute function realty.touch_updated_at();

drop trigger if exists realty_homes_touch on realty.homes;
create trigger realty_homes_touch before update on realty.homes
for each row execute function realty.touch_updated_at();

alter table realty.buyers enable row level security;
alter table realty.homes enable row level security;

drop policy if exists "realty owner buyers" on realty.buyers;
create policy "realty owner buyers" on realty.buyers
for all to authenticated
using (realty.is_owner())
with check (realty.is_owner());

drop policy if exists "realty owner homes" on realty.homes;
create policy "realty owner homes" on realty.homes
for all to authenticated
using (realty.is_owner())
with check (realty.is_owner());

grant usage on schema realty to anon, authenticated, service_role;
grant execute on function realty.is_owner() to authenticated, service_role;
grant select, insert, update, delete on realty.buyers to authenticated, service_role;
grant usage, select on sequence realty.home_short_id_seq to authenticated, service_role;
grant select, insert, update, delete on realty.homes to authenticated, service_role;
revoke all on realty.buyers from anon, public;
revoke all on realty.homes from anon, public;
