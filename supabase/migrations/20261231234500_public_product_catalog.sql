alter table public.products
  add column catalog_visible boolean not null default false,
  add column catalog_pix numeric(12,2) check (catalog_pix > 0),
  add column catalog_installments integer not null default 1 check (catalog_installments between 1 and 24),
  add constraint catalog_price check (not catalog_visible or (sale_price >= catalog_installments * 0.01 and coalesce(catalog_pix,sale_price) <= sale_price));
grant update (catalog_visible,catalog_pix,catalog_installments) on public.products to authenticated;

-- Product creation is also allowed for staff. Publishing is a management action.
create function public.guard_catalog_publication() returns trigger language plpgsql set search_path='' as $$
begin
  if (new.catalog_visible or new.catalog_pix is not null or new.catalog_installments <> 1)
     and coalesce(public.current_work_order_role(),'') not in ('admin','manager') then
    raise exception 'Somente administradores e gerentes podem publicar produtos.';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_catalog_publication() from public,anon,authenticated;
create trigger guard_catalog_publication before insert on public.products
for each row execute function public.guard_catalog_publication();

create function public.catalog_image_visible(object_name text) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.products where catalog_visible and image_path=object_name)
$$;
revoke all on function public.catalog_image_visible(text) from public;
grant execute on function public.catalog_image_visible(text) to anon,authenticated;
create policy catalog_images on storage.objects for select to anon
  using (bucket_id='product-images' and public.catalog_image_visible(name));

create function public.storefront_catalog() returns jsonb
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
      'available',stock>return_reserved
    ) order by name,id) from public.products where catalog_visible),'[]'::jsonb)
  ) end
$$;
revoke all on function public.storefront_catalog() from public;
grant execute on function public.storefront_catalog() to anon, authenticated;

create function public.catalog_quantity_available(product_id uuid, quantity integer) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.products p where p.id=product_id and p.catalog_visible
    and quantity>0 and p.stock-p.return_reserved>=quantity)
$$;
revoke all on function public.catalog_quantity_available(uuid,integer) from public;
grant execute on function public.catalog_quantity_available(uuid,integer) to anon,authenticated;
