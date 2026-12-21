-- Один склад назначения вне списка WB.
-- Селлер выбирает его, пока не знает, куда отгружает, и позже меняет склад.
-- Имя задано hex, чтобы повторное применение не зависело от кодировки клиента.
update public.warehouses
set name = convert_from(decode('d091d0b5d0b720d181d0bad0bbd0b0d0b4d0b020d0bdd0b0d0b7d0bdd0b0d187d0b5d0bdd0b8d18f', 'hex'), 'UTF8')
where account_id is null
  and is_system = false;

insert into public.warehouses (account_id, name, is_system)
select
  null,
  convert_from(decode('d091d0b5d0b720d181d0bad0bbd0b0d0b4d0b020d0bdd0b0d0b7d0bdd0b0d187d0b5d0bdd0b8d18f', 'hex'), 'UTF8'),
  false
where not exists (
  select 1
  from public.warehouses
  where account_id is null
    and is_system = false
);
