-- Удаление документа трансграна, который ещё не ушёл в Teksher.
-- КИЗы после удаления снова свободны для нового документа.

begin;

create or replace function public.transgran_events_are_immutable()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' and current_setting('transgran.allow_event_delete', true) = 'on' then
    return old;
  end if;
  raise exception 'История трансграна неизменяема';
end;
$$;

create or replace function public.delete_transgran_shipment(p_shipment_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shipment public.transgran_shipments;
begin
  select * into v_shipment
    from public.transgran_shipments
   where id = p_shipment_id
   for update;

  if not found then
    raise exception 'Документ не найден';
  end if;

  perform public.transgran_assert_member(v_shipment.account_id);

  if v_shipment.teksher_operation_id is not null then
    raise exception 'Документ уже ушёл в Текшер';
  end if;

  perform set_config('transgran.allow_event_delete', 'on', true);
  delete from public.transgran_events where shipment_id = p_shipment_id;
  delete from public.transgran_items where shipment_id = p_shipment_id;
  delete from public.transgran_shipments where id = p_shipment_id;
end;
$$;

revoke all on function public.delete_transgran_shipment(uuid) from public, anon;
grant execute on function public.delete_transgran_shipment(uuid) to authenticated;

commit;
