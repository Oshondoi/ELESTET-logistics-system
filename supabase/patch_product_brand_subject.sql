-- Списки бренда и предмета магазина.
-- Синхронизация товаров только добавляет новые имена.
-- Уже записанное имя не обновляется и не удаляется.

create table if not exists public.product_brands (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  store_id uuid not null references public.stores(id) on delete cascade,
  name text not null,
  created_at timestamptz not null default now(),
  unique (store_id, name)
);

create table if not exists public.product_subjects (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  store_id uuid not null references public.stores(id) on delete cascade,
  name text not null,
  created_at timestamptz not null default now(),
  unique (store_id, name)
);

alter table public.product_brands enable row level security;
alter table public.product_subjects enable row level security;

drop policy if exists product_brands_member on public.product_brands;
create policy product_brands_member on public.product_brands
for select to authenticated
using (
  exists (
    select 1
    from public.stores s
    join public.account_members am on am.account_id = s.account_id and am.user_id = auth.uid()
    where s.id = product_brands.store_id and s.deleted_at is null
  )
  or exists (
    select 1 from public.profiles p
    where p.user_id = auth.uid() and p.platform_role in ('admin', 'superadmin')
  )
);

drop policy if exists product_subjects_member on public.product_subjects;
create policy product_subjects_member on public.product_subjects
for select to authenticated
using (
  exists (
    select 1
    from public.stores s
    join public.account_members am on am.account_id = s.account_id and am.user_id = auth.uid()
    where s.id = product_subjects.store_id and s.deleted_at is null
  )
  or exists (
    select 1 from public.profiles p
    where p.user_id = auth.uid() and p.platform_role in ('admin', 'superadmin')
  )
);

grant select on public.product_brands to authenticated;
grant select on public.product_subjects to authenticated;

insert into public.product_brands (account_id, store_id, name)
select distinct account_id, store_id, btrim(brand)
from public.products
where brand is not null and btrim(brand) <> ''
on conflict (store_id, name) do nothing;

insert into public.product_subjects (account_id, store_id, name)
select distinct account_id, store_id, btrim(category)
from public.products
where category is not null and btrim(category) <> ''
on conflict (store_id, name) do nothing;
