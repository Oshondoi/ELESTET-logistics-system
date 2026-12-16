-- Supply price for one article. The finance line reaches it by the WB
-- supply number, or, when that number is missing, by a KIZ already stored
-- on a supply. No row here means the next price layer is used.

create table if not exists public.wb_finance_supply_costs (
  store_id uuid not null references public.stores(id) on delete cascade,
  supply_id text not null,
  nm_id bigint not null,
  cost_price numeric,
  primary key (store_id, supply_id, nm_id)
);

alter table public.wb_finance_supply_costs enable row level security;

drop policy if exists wb_finance_supply_costs_member on public.wb_finance_supply_costs;
create policy wb_finance_supply_costs_member on public.wb_finance_supply_costs
for all to authenticated
using (
  exists (
    select 1
    from public.stores s
    join public.account_members am on am.account_id = s.account_id and am.user_id = auth.uid()
    where s.id = wb_finance_supply_costs.store_id and s.deleted_at is null
  )
  or exists (
    select 1 from public.profiles p
    where p.user_id = auth.uid() and p.platform_role in ('admin', 'superadmin')
  )
)
with check (
  exists (
    select 1
    from public.stores s
    join public.account_members am on am.account_id = s.account_id and am.user_id = auth.uid()
    where s.id = wb_finance_supply_costs.store_id and s.deleted_at is null
  )
  or exists (
    select 1 from public.profiles p
    where p.user_id = auth.uid() and p.platform_role in ('admin', 'superadmin')
  )
);

grant select, insert, update, delete on public.wb_finance_supply_costs to authenticated;

create or replace function public.wb_finance_resolved_supply(p_store_id uuid, p_gi text, p_kiz text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_gi text := nullif(nullif(btrim(p_gi), ''), '0');
  v_kiz text := nullif(btrim(p_kiz), '');
  v_found text;
begin
  if v_gi is not null then
    return v_gi;
  end if;
  if v_kiz is null then
    return null;
  end if;

  select nullif(btrim(supply.wb_supply_id), '')
    into v_found
  from public.fulfillment_kiz_pairs pair
  join public.fulfillment_supplies supply on supply.id = pair.supply_id
  join public.stores store on store.account_id = pair.account_id and store.id = p_store_id
  where pair.deleted_at is null
    and pair.status in ('draft', 'committed')
    and pair.supply_id is not null
    and pair.kiz_normalized = public.normalize_fbs_kiz(v_kiz)
    and nullif(btrim(supply.wb_supply_id), '') is not null
  limit 1;
  if v_found is not null then
    return v_found;
  end if;

  select nullif(btrim(ord.supply_id), '')
    into v_found
  from public.fbs_marking_pairs pair
  join public.fbs_orders ord
    on ord.store_id = pair.store_id
   and ord.wb_order_id = pair.order_id
  where pair.store_id = p_store_id
    and pair.status in ('draft', 'sending', 'sent')
    and public.normalize_fbs_kiz(pair.sgtin) = public.normalize_fbs_kiz(v_kiz)
    and nullif(btrim(ord.supply_id), '') is not null
  limit 1;
  return v_found;
end;
$$;

revoke all on function public.wb_finance_resolved_supply(uuid, text, text) from public, anon;
grant execute on function public.wb_finance_resolved_supply(uuid, text, text) to authenticated, service_role;
