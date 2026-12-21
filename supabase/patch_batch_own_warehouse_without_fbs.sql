-- Свой склад поставки партии — склад исполнителя.
-- Режим FBS к партиям не относится и список не ограничивает.
create or replace function public.validate_fulfillment_supply_destination()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_executor_account_id uuid;
begin
  if new.destination_type <> 'fbs' then
    return new;
  end if;

  select coalesce(stage.partner_account_id, stage.owner_account_id, batch.account_id)
  into v_executor_account_id
  from public.fulfillment_batches batch
  left join public.batch_pipeline_stages stage
    on stage.id = new.pipeline_stage_id
   and stage.batch_id = batch.id
  where batch.id = new.batch_id;

  if not exists (
    select 1
    from public.wms_warehouses warehouse
    where warehouse.id = new.destination_wms_warehouse_id
      and warehouse.account_id = v_executor_account_id
  ) then
    raise exception 'Выберите свой склад исполнителя';
  end if;

  return new;
end;
$$;
