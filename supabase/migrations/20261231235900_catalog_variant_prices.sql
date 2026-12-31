alter table public.products add column catalog_variants jsonb not null default '[]'
  check (jsonb_typeof(catalog_variants)='array');
grant update (catalog_variants) on public.products to authenticated;

alter table public.products drop constraint catalog_price,
  add constraint catalog_price check (not catalog_visible or catalog_variants <> '[]'::jsonb or
    (sale_price >= catalog_installments * 0.01 and coalesce(catalog_pix,sale_price) <= sale_price));

create function public.check_catalog_variant_prices() returns trigger
language plpgsql set search_path='' as $$
declare
  v jsonb;
  cash numeric;
  total numeric;
begin
  if new.catalog_variants='[]'::jsonb then return new; end if;
  if cardinality(new.catalog_colors)+cardinality(new.catalog_sizes)=0 then
    raise exception 'Selecione uma cor ou capacidade.';
  end if;
  for v in select value from jsonb_array_elements(new.catalog_variants) loop
    if jsonb_typeof(v->'color') is distinct from 'string' or jsonb_typeof(v->'size') is distinct from 'number'
       or jsonb_typeof(v->'pix') is distinct from 'number' or jsonb_typeof(v->'card') is distinct from 'number'
       or v - array['color','size','pix','card'] <> '{}'::jsonb
       or not (v->>'color'=any(case when cardinality(new.catalog_colors)=0 then array[''] else new.catalog_colors end))
       or not ((v->>'size')::numeric=any(case when cardinality(new.catalog_sizes)=0 then array[0] else new.catalog_sizes end))
    then raise exception 'Combinação inválida para este produto.'; end if;
    cash:=(v->>'pix')::numeric;
    total:=(v->>'card')::numeric;
    if cash<=0 or total<cash or total<new.catalog_installments*0.01 or total>9999999999.99
       or cash<>round(cash,2) or total<>round(total,2)
    then raise exception 'Confira os preços à vista e a prazo da combinação.'; end if;
  end loop;
  if exists (select 1 from jsonb_array_elements(new.catalog_variants) r
    group by r->'size', lower(r->>'color') having count(*)>1)
  then raise exception 'Combinação repetida.'; end if;
  return new;
end;
$$;
revoke all on function public.check_catalog_variant_prices() from public,anon,authenticated;
create trigger check_catalog_variant_prices before insert or update of catalog_variants,catalog_colors,catalog_sizes,catalog_installments
on public.products for each row execute function public.check_catalog_variant_prices();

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
      'variants',catalog_variants,
      'card',case when catalog_variants='[]'::jsonb then sale_price end,
      'pix',case when catalog_variants='[]'::jsonb then coalesce(catalog_pix,sale_price) end,'installments',catalog_installments,
      'colors',catalog_colors,'sizes',catalog_sizes,'images',catalog_images,
      'available',stock>return_reserved
    ) order by name,id) from public.products where catalog_visible),'[]'::jsonb)
  ) end
$$;
revoke all on function public.storefront_catalog() from public;
grant execute on function public.storefront_catalog() to anon, authenticated;
