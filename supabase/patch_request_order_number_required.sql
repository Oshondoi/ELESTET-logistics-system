-- Per company: whether the client order number is required on a new request.
alter table public.fulfillment_settings
  add column if not exists request_order_number_required boolean not null default false;
