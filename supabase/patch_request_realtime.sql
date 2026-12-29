-- Live updates for request list and the open request window.
alter table public.service_requests replica identity full;
alter table public.service_request_stores replica identity full;
alter table public.service_request_work_drafts replica identity full;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'service_requests'
    ) then
      alter publication supabase_realtime add table public.service_requests;
    end if;
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'service_request_stores'
    ) then
      alter publication supabase_realtime add table public.service_request_stores;
    end if;
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'service_request_work_drafts'
    ) then
      alter publication supabase_realtime add table public.service_request_work_drafts;
    end if;
  end if;
end $$;
