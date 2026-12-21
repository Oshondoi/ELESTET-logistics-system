-- Удаление поставки сотрудником с назначенной ролью.
-- Такой сотрудник хранится в account_members как viewer.
-- Старый archive_trip_line пускал только owner, admin, manager и operator,
-- поэтому включённое право «Удаление поставок в любом статусе» не действовало.
-- Правило то же, что на экране логистики:
-- owner, admin и implementation удаляют всегда;
-- manager и operator сохраняют прежний доступ;
-- остальные сотрудники удаляют при shipments_manage,
-- а вне статуса «Формируется» ещё и при shipments_delete_any.

create or replace function public.trip_line_archive_allowed(p_line_id uuid, p_account_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_role text;
  v_status text;
  v_can_manage boolean := false;
  v_can_delete_any boolean := false;
begin
  if auth.uid() is null then
    return false;
  end if;

  select am.role into v_role
  from public.account_members am
  where am.account_id = p_account_id
    and am.user_id = auth.uid();

  if v_role is null then
    return false;
  end if;

  select tl.status into v_status
  from public.trip_lines tl
  where tl.id = p_line_id
    and tl.account_id = p_account_id;

  if v_status is null then
    return false;
  end if;

  if v_role in ('owner', 'admin', 'implementation', 'manager', 'operator') then
    return true;
  end if;

  select
    coalesce(bool_or(coalesce((r.permissions->>'shipments_manage')::boolean, false)), false),
    coalesce(bool_or(coalesce((r.permissions->>'shipments_delete_any')::boolean, false)), false)
  into v_can_manage, v_can_delete_any
  from public.role_assignments ra
  join public.roles r on r.id = ra.role_id and r.account_id = ra.account_id
  where ra.account_id = p_account_id
    and ra.user_id = auth.uid();

  if not v_can_manage then
    return false;
  end if;

  if v_status is distinct from 'Формируется' and not v_can_delete_any then
    return false;
  end if;

  return true;
end;
$$;

revoke all on function public.trip_line_archive_allowed(uuid, uuid) from public, anon, authenticated;

create or replace function public.archive_trip_line(p_line_id uuid, p_account_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Нужно войти снова';
  end if;

  if not public.trip_line_archive_allowed(p_line_id, p_account_id) then
    raise exception 'Нет права удалить эту поставку';
  end if;

  update public.trip_lines
  set deleted_at = now()
  where id = p_line_id
    and account_id = p_account_id
    and deleted_at is null;

  return true;
end;
$$;

grant execute on function public.archive_trip_line(uuid, uuid) to authenticated;

create or replace function public.restore_trip_line(p_line_id uuid, p_account_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Нужно войти снова';
  end if;

  if not public.trip_line_archive_allowed(p_line_id, p_account_id) then
    raise exception 'Нет права восстановить эту поставку';
  end if;

  update public.trip_lines
  set deleted_at = null
  where id = p_line_id
    and account_id = p_account_id;

  return true;
end;
$$;

grant execute on function public.restore_trip_line(uuid, uuid) to authenticated;
