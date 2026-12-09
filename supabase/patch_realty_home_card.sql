-- Карточка объекта. Схема realty, без связей с таблицами ELESTET.
-- Короткий номер растёт сам: 1, 2, 3.

begin;

drop table if exists realty.homes cascade;
drop sequence if exists realty.home_short_id_seq;
create sequence realty.home_short_id_seq;

create table realty.homes (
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

alter sequence realty.home_short_id_seq owned by realty.homes.short_id;

drop trigger if exists realty_homes_touch on realty.homes;
create trigger realty_homes_touch before update on realty.homes
for each row execute function realty.touch_updated_at();

alter table realty.homes enable row level security;

drop policy if exists "realty owner homes" on realty.homes;
create policy "realty owner homes" on realty.homes
for all to authenticated
using (realty.is_owner())
with check (realty.is_owner());

grant usage, select on sequence realty.home_short_id_seq to authenticated, service_role;
grant select, insert, update, delete on realty.homes to authenticated, service_role;
revoke all on realty.homes from anon, public;

commit;
