alter table public.products add column version integer not null default 0;

create function public.product_increment_version()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.version := old.version + 1;
  return new;
end;
$$;

create trigger product_increment_version_before_update
before update on public.products
for each row execute function public.product_increment_version();

drop policy if exists "Signed-in users can update products" on public.products;
create policy "Managers can update product details"
  on public.products for update to authenticated
  using (auth.uid() is not null and public.current_work_order_role() in ('admin', 'manager'))
  with check (auth.uid() is not null and public.current_work_order_role() in ('admin', 'manager'));

revoke update on public.products from public, anon, authenticated;
grant update (
  name, sku, category, min_stock, sale_price, cost_price, barcode, brand, model,
  unit, tax_unit, tax_conversion_factor, ncm, cest, icms_origin, icms_cst,
  icms_csosn, ipi_cst, pis_cst, cofins_cst, ibs_cbs_cst, cclasstrib, image_path
) on public.products to authenticated;

drop policy if exists "Authenticated users can upload product images" on storage.objects;
drop policy if exists "Authenticated users can delete product images" on storage.objects;
create policy "Managers can upload product images"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'product-images'
    and auth.uid() is not null
    and public.current_work_order_role() in ('admin', 'manager')
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$'
    and exists (select 1 from public.products p where p.id::text = split_part(storage.objects.name, '/', 1))
  );
create policy "Managers can delete product images"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'product-images'
    and auth.uid() is not null
    and public.current_work_order_role() in ('admin', 'manager')
  );
