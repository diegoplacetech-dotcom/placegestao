alter table public.products add column image_path text;
alter table public.products add constraint products_image_path_format check (
  image_path is null or image_path ~ (
    '^' || id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$'
  )
);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('product-images', 'product-images', false, 5242880, array['image/jpeg', 'image/png', 'image/webp']);

create policy "Authenticated users can view product images"
  on storage.objects for select to authenticated
  using (bucket_id = 'product-images' and auth.uid() is not null);
create policy "Authenticated users can upload product images"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'product-images'
    and auth.uid() is not null
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$'
    and exists (select 1 from public.products p where p.id::text = split_part(storage.objects.name, '/', 1))
  );
create policy "Authenticated users can delete product images"
  on storage.objects for delete to authenticated
  using (bucket_id = 'product-images' and auth.uid() is not null);
