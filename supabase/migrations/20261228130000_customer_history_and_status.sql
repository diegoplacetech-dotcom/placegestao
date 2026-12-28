alter table public.customers
  add column is_active boolean not null default true;

alter table public.sales
  drop constraint sales_customer_id_fkey,
  add constraint sales_customer_id_fkey
    foreign key (customer_id) references public.customers(id) on delete restrict;

create index sales_customer_created_at_idx on public.sales (customer_id, created_at desc, id);
create index work_orders_customer_created_at_idx on public.work_orders (customer_id, created_at desc, id);

create or replace function public.validate_order_or_sale_customer_tax_id()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_active boolean;
  v_document_valid boolean;
begin
  if new.customer_id is null then
    return new;
  end if;

  select c.is_active, public.customer_tax_id_is_valid(c.customer_type, c.tax_id)
    into v_active, v_document_valid
  from public.customers c
  where c.id = new.customer_id
  for share;

  if not found or not v_document_valid then
    raise exception 'Atualize o CPF ou CNPJ do cliente antes de continuar.' using errcode = '23514';
  end if;
  if not v_active then
    raise exception 'Cliente inativo. Reative o cadastro antes de continuar.' using errcode = '23514';
  end if;
  return new;
end;
$$;
