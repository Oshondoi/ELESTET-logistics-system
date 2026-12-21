-- Один склад назначения вне списка WB.
-- Селлер выбирает его, пока не знает, куда отгружает, и позже меняет склад.
insert into public.warehouses (account_id, name, is_system)
values (null, 'Без склада назначения', false)
on conflict (name) where account_id is null do nothing;
