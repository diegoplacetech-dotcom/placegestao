alter function public.create_work_order(jsonb)
  set search_path = pg_catalog, extensions;

alter function public.create_work_order_tracking_link(uuid)
  set search_path = pg_catalog, extensions;

alter function public.get_public_work_order_status(text)
  set search_path = pg_catalog, extensions;
