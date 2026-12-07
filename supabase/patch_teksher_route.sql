-- Один переключатель на всех: как функции ходят в Teksher.
-- direct — сразу на label.teksher.kg
-- courier — через сервер в Кыргызстане

begin;

create table if not exists public.teksher_route (
  id boolean primary key default true check (id),
  mode text not null default 'direct' check (mode in ('direct', 'courier')),
  updated_at timestamptz not null default now()
);

insert into public.teksher_route (id, mode)
values (true, 'direct')
on conflict (id) do nothing;

alter table public.teksher_route enable row level security;
revoke all on public.teksher_route from public, anon, authenticated;

create or replace function public.teksher_route_mode()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select mode from public.teksher_route where id;
$$;

create or replace function public.set_teksher_route_mode(p_mode text)
returns text
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Не авторизован';
  end if;
  if p_mode not in ('direct', 'courier') then
    raise exception 'Неизвестный способ';
  end if;
  update public.teksher_route
    set mode = p_mode, updated_at = now()
    where id;
  return p_mode;
end;
$$;

revoke all on function public.teksher_route_mode() from public, anon;
revoke all on function public.set_teksher_route_mode(text) from public, anon;
grant execute on function public.teksher_route_mode() to authenticated;
grant execute on function public.set_teksher_route_mode(text) to authenticated;

commit;
