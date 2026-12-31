alter table public.products
  add column catalog_colors text[] not null default '{}',
  add column catalog_sizes integer[] not null default '{}',
  add column catalog_images text[] not null default '{}';
grant update (catalog_colors,catalog_sizes,catalog_images) on public.products to authenticated;

create function public.validate_catalog_options() returns trigger language plpgsql set search_path='' as $$
begin
  if cardinality(new.catalog_images)>10 or exists (
    select 1 from unnest(new.catalog_images) path where path is null or path !~
      ('^'||new.id::text||'/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$')
  ) then raise exception 'Confira as fotos da galeria deste produto.'; end if;
  if exists(select 1 from unnest(new.catalog_colors) c where c is null or length(trim(c)) not between 1 and 50)
     or exists(select 1 from unnest(new.catalog_sizes) gb where gb is null or gb<=0)
  then raise exception 'Confira as cores e capacidades.'; end if;
  return new;
end;
$$;
revoke all on function public.validate_catalog_options() from public,anon,authenticated;
create trigger validate_catalog_options before insert or update of catalog_images,catalog_colors,catalog_sizes
on public.products for each row execute function public.validate_catalog_options();

create or replace function public.catalog_image_visible(object_name text) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.products where catalog_visible and (image_path=object_name or object_name=any(catalog_images)))
$$;
revoke all on function public.catalog_image_visible(text) from public;
grant execute on function public.catalog_image_visible(text) to anon,authenticated;

create or replace function public.storefront_catalog() returns jsonb
language sql stable security definer set search_path='' as $$
  select case when not exists (select 1 from public.products where catalog_visible)
    then jsonb_build_object('products','[]'::jsonb)
    else jsonb_build_object(
    'company',(select coalesce(nullif(trim(trade_name),''),legal_name) from public.company_establishments where kind='headquarters' limit 1),
    'phone',(select phone from public.company_establishments where kind='headquarters' limit 1),
    'logo',(select image from public.company_logo where id=1),
    'products',coalesce((select jsonb_agg(jsonb_build_object(
      'id',id,'name',name,'category',category,'brand',brand,'model',model,'image_path',image_path,
      'card',sale_price,'pix',coalesce(catalog_pix,sale_price),'installments',catalog_installments,
      'colors',catalog_colors,'sizes',catalog_sizes,'images',catalog_images,
      'available',stock>return_reserved
    ) order by name,id) from public.products where catalog_visible),'[]'::jsonb)
  ) end
$$;
revoke all on function public.storefront_catalog() from public;
grant execute on function public.storefront_catalog() to anon, authenticated;

create or replace function public.catalog_quantity_available(product_id uuid, quantity integer) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.products p where p.id=product_id and p.catalog_visible
    and quantity>0)
$$;
revoke all on function public.catalog_quantity_available(uuid,integer) from public;
grant execute on function public.catalog_quantity_available(uuid,integer) to anon,authenticated;



create function public.catalog_is_preorder(product_id uuid, quantity integer) returns boolean
language sql stable security definer set search_path='' as $$
  select p.stock-p.return_reserved<quantity from public.products p
    where p.id=product_id and p.catalog_visible and quantity>0
$$;
revoke all on function public.catalog_is_preorder(uuid,integer) from public;
grant execute on function public.catalog_is_preorder(uuid,integer) to anon,authenticated;
