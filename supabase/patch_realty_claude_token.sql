-- Токен Claude для чтения скрина объекта. Только схема realty.
-- Ключи дневника и отзывов не используются.

begin;

create table if not exists realty.claude_secret (
  id boolean primary key default true check (id),
  api_key_cipher bytea not null,
  updated_at timestamptz not null default now()
);

alter table realty.claude_secret enable row level security;
revoke all on realty.claude_secret from public, anon, authenticated;

create or replace function realty.save_claude_token(p_api_key text)
returns boolean
language plpgsql
security definer
set search_path = realty, public, extensions
as $$
begin
  if not realty.is_owner() then
    raise exception 'Недостаточно прав';
  end if;
  if nullif(btrim(p_api_key), '') is null then
    raise exception 'Введите токен Claude';
  end if;
  insert into realty.claude_secret(id, api_key_cipher)
  values (
    true,
    extensions.pgp_sym_encrypt(btrim(p_api_key), public.store_secret_key(), 'cipher-algo=aes256,compress-algo=1')
  )
  on conflict (id) do update
    set api_key_cipher = excluded.api_key_cipher,
        updated_at = now();
  return true;
end;
$$;

create or replace function realty.clear_claude_token()
returns boolean
language plpgsql
security definer
set search_path = realty, public
as $$
begin
  if not realty.is_owner() then
    raise exception 'Недостаточно прав';
  end if;
  delete from realty.claude_secret;
  return true;
end;
$$;

create or replace function realty.claude_token_linked()
returns boolean
language plpgsql
stable
security definer
set search_path = realty, public
as $$
begin
  if not realty.is_owner() then
    raise exception 'Недостаточно прав';
  end if;
  return exists(select 1 from realty.claude_secret);
end;
$$;

create or replace function realty.read_claude_token()
returns text
language plpgsql
stable
security definer
set search_path = realty, public, extensions
as $$
declare
  v_cipher bytea;
begin
  if auth.role() <> 'service_role' then
    raise exception 'Server-only secret';
  end if;
  select api_key_cipher into v_cipher from realty.claude_secret where id;
  if v_cipher is null then
    return null;
  end if;
  return extensions.pgp_sym_decrypt(v_cipher, public.store_secret_key());
end;
$$;

revoke all on function realty.save_claude_token(text) from public, anon, authenticated;
revoke all on function realty.clear_claude_token() from public, anon, authenticated;
revoke all on function realty.claude_token_linked() from public, anon, authenticated;
revoke all on function realty.read_claude_token() from public, anon, authenticated;
grant execute on function realty.save_claude_token(text) to authenticated;
grant execute on function realty.clear_claude_token() to authenticated;
grant execute on function realty.claude_token_linked() to authenticated;
grant execute on function realty.read_claude_token() to service_role;

commit;
