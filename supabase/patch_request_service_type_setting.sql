-- Per company: the one request service type used as the create-form default.
-- Null means none is selected. Existing companies start with none.
alter table public.fulfillment_settings
  add column if not exists request_service_type text;

alter table public.fulfillment_settings
  drop constraint if exists fulfillment_settings_request_service_type_check;

alter table public.fulfillment_settings
  add constraint fulfillment_settings_request_service_type_check
  check (
    request_service_type is null
    or request_service_type in ('production', 'fulfillment', 'transport')
  );
