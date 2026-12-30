-- Восстанавливает статус 'Отгружен' в проверках функций, где кириллица была заменена вопросительными знаками.
do $$
declare
  v_fn regprocedure;
  v_def text;
  v_new text;
  v_status text := U&'\041E\0442\0433\0440\0443\0436\0435\043D';
begin
  foreach v_fn in array array[
    'public.count_fbs_supply_orders_missing_stock_reservation(uuid,text)',
    'public.fbs_marking_box_info(uuid,text)',
    'public.get_fbs_product_locations(uuid,text[])',
    'public.get_fbs_stock_catalog_for_warehouse(uuid,uuid,uuid)',
    'public.receive_fbs_order_bound_stock(uuid,text,uuid,text)',
    'public.reserve_fbs_order_from_box(uuid,text,uuid)',
    'public.set_fbs_marking_active_box(uuid,text,text)',
    'public.guard_fulfillment_kiz_shipping()'
  ]::regprocedure[] loop
    v_def := pg_get_functiondef(v_fn);
    v_new := replace(v_def, 'shipped_line.status = ''????????''', 'shipped_line.status = ' || quote_literal(v_status));
    v_new := replace(v_new, 'new.status = ''????????''', 'new.status = ' || quote_literal(v_status));
    if v_new <> v_def then
      execute v_new;
    end if;
  end loop;
end $$;
