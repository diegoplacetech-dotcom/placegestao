create table public.purchase_receipts (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  source text not null check (source in ('manual', 'xml')),
  access_key text unique check (access_key is null or access_key ~ '^[0-9A-Z]{44}$'),
  supplier_name text not null check (char_length(trim(supplier_name)) between 1 and 120),
  supplier_document text not null,
  invoice_number text not null check (invoice_number ~ '^[0-9]{1,9}$'),
  invoice_series text not null check (invoice_series ~ '^[0-9]{1,3}$'),
  issue_date date,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  unique (supplier_document, invoice_number, invoice_series),
  check (source <> 'xml' or access_key is not null)
);

create table public.purchase_receipt_items (
  id uuid primary key default gen_random_uuid(),
  receipt_id uuid not null references public.purchase_receipts(id) on delete restrict,
  product_id uuid not null references public.products(id) on delete restrict,
  description text not null,
  supplier_code text not null default '',
  commercial_unit text not null,
  quantity numeric(16, 4) not null check (quantity > 0),
  conversion_factor numeric(16, 6) not null check (conversion_factor > 0),
  stock_quantity integer not null check (stock_quantity > 0),
  unit_cost numeric(20, 10) not null check (unit_cost >= 0),
  check (quantity * conversion_factor = stock_quantity)
);

create index purchase_receipt_items_receipt_id_idx on public.purchase_receipt_items (receipt_id);
create index purchase_receipt_items_product_id_idx on public.purchase_receipt_items (product_id);

alter table public.purchase_receipts enable row level security;
alter table public.purchase_receipt_items enable row level security;
create policy "Authenticated users can read purchase receipts"
  on public.purchase_receipts for select to authenticated using (auth.uid() is not null);
create policy "Authenticated users can read purchase receipt items"
  on public.purchase_receipt_items for select to authenticated using (auth.uid() is not null);
revoke all on public.purchase_receipts, public.purchase_receipt_items from public, anon, authenticated;
grant select on public.purchase_receipts, public.purchase_receipt_items to authenticated;

create function public.confirm_purchase_receipt(
  p_request_id uuid,
  p_source text,
  p_access_key text,
  p_supplier_name text,
  p_supplier_document text,
  p_invoice_number text,
  p_invoice_series text,
  p_issue_date date,
  p_items jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_receipt_id uuid;
  v_item jsonb;
  v_product_id uuid;
  v_product jsonb;
  v_quantity numeric;
  v_factor numeric;
  v_stock_quantity numeric;
  v_cost numeric;
  v_invoice_number text;
  v_invoice_series text;
begin
  if auth.uid() is null then
    raise exception 'É necessário entrar no sistema para registrar uma compra.';
  end if;
  if p_request_id is null then
    raise exception 'Identificador da compra inválido.';
  end if;
  select r.id into v_receipt_id from public.purchase_receipts r
    where r.request_id = p_request_id and r.created_by = auth.uid();
  if found then
    return jsonb_build_object('receipt_id', v_receipt_id, 'already_created', true);
  end if;
  if p_source is null or p_source not in ('manual', 'xml')
    or (p_access_key is not null and p_access_key !~ '^[0-9A-Z]{44}$')
    or (p_source = 'xml' and p_access_key is null)
    or p_supplier_name is null or char_length(trim(p_supplier_name)) not between 1 and 120
    or p_supplier_document is null
    or not (public.customer_tax_id_is_valid('individual', p_supplier_document)
      or public.customer_tax_id_is_valid('company', p_supplier_document))
    or p_invoice_number is null or p_invoice_number !~ '^[0-9]{1,9}$'
    or p_invoice_series is null or p_invoice_series !~ '^[0-9]{1,3}$' then
    raise exception 'Confira fornecedor, CPF/CNPJ, número, série e chave da nota.';
  end if;
  if p_items is null or jsonb_typeof(p_items) is distinct from 'array'
    or jsonb_array_length(p_items) not between 1 and 200 then
    raise exception 'Informe entre 1 e 200 itens.';
  end if;

  v_invoice_number := (p_invoice_number::integer)::text;
  v_invoice_series := (p_invoice_series::integer)::text;
  insert into public.purchase_receipts (
    request_id, source, access_key, supplier_name, supplier_document,
    invoice_number, invoice_series, issue_date, created_by
  ) values (
    p_request_id, p_source, p_access_key, trim(p_supplier_name), p_supplier_document,
    v_invoice_number, v_invoice_series, p_issue_date, auth.uid()
  )
  on conflict (request_id) do nothing
  returning id into v_receipt_id;
  if v_receipt_id is null then
    select r.id into v_receipt_id from public.purchase_receipts r
      where r.request_id = p_request_id and r.created_by = auth.uid();
    if not found then
      raise exception 'O identificador da compra já foi utilizado.';
    end if;
    return jsonb_build_object('receipt_id', v_receipt_id, 'already_created', true);
  end if;

  for v_item in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(v_item -> 'description') is distinct from 'string'
      or char_length(trim(v_item ->> 'description')) not between 1 and 120
      or jsonb_typeof(v_item -> 'supplier_code') is distinct from 'string'
      or char_length(v_item ->> 'supplier_code') > 60
      or jsonb_typeof(v_item -> 'commercial_unit') is distinct from 'string'
      or char_length(trim(v_item ->> 'commercial_unit')) not between 1 and 6
      or jsonb_typeof(v_item -> 'quantity') is distinct from 'string'
      or coalesce(v_item ->> 'quantity', '') !~ '^[0-9]{1,6}(\.[0-9]{1,4})?$'
      or jsonb_typeof(v_item -> 'conversion_factor') is distinct from 'string'
      or coalesce(v_item ->> 'conversion_factor', '') !~ '^[0-9]{1,6}(\.[0-9]{1,6})?$'
      or jsonb_typeof(v_item -> 'unit_cost') is distinct from 'string'
      or coalesce(v_item ->> 'unit_cost', '') !~ '^[0-9]{1,10}(\.[0-9]{1,10})?$' then
      raise exception 'Confira descrição, unidade, quantidade, conversão e custo dos itens.';
    end if;
    v_quantity := (v_item ->> 'quantity')::numeric;
    v_factor := (v_item ->> 'conversion_factor')::numeric;
    v_cost := (v_item ->> 'unit_cost')::numeric;
    v_stock_quantity := v_quantity * v_factor;
    if v_quantity <= 0 or v_factor <= 0 or v_stock_quantity < 1
      or v_stock_quantity > 1000000 or v_stock_quantity <> trunc(v_stock_quantity) then
      raise exception 'A conversão deve resultar em uma quantidade inteira de 1 a 1000000 para o estoque.';
    end if;

    if jsonb_typeof(v_item -> 'product_id') = 'string'
      and (v_item ->> 'product_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      and v_item -> 'new_product' = 'null'::jsonb then
      v_product_id := (v_item ->> 'product_id')::uuid;
    elsif v_item -> 'product_id' = 'null'::jsonb and jsonb_typeof(v_item -> 'new_product') = 'object' then
      v_product := v_item -> 'new_product';
      if jsonb_typeof(v_product -> 'name') is distinct from 'string'
        or char_length(trim(v_product ->> 'name')) not between 1 and 120
        or jsonb_typeof(v_product -> 'sku') is distinct from 'string'
        or char_length(trim(v_product ->> 'sku')) not between 1 and 40
        or jsonb_typeof(v_product -> 'category') is distinct from 'string'
        or char_length(trim(v_product ->> 'category')) not between 1 and 60
        or jsonb_typeof(v_product -> 'unit') is distinct from 'string'
        or char_length(trim(v_product ->> 'unit')) not between 1 and 6
        or jsonb_typeof(v_product -> 'sale_price') is distinct from 'string'
        or coalesce(v_product ->> 'sale_price', '') !~ '^[0-9]{1,10}(\.[0-9]{1,2})?$'
        or (v_product -> 'barcode' <> 'null'::jsonb and (
          jsonb_typeof(v_product -> 'barcode') is distinct from 'string'
          or v_product ->> 'barcode' !~ '^([0-9]{8}|[0-9]{12}|[0-9]{13}|[0-9]{14})$'
        )) then
        raise exception 'Confira os dados do novo produto.';
      end if;
      insert into public.products (name, sku, category, unit, sale_price, barcode, stock)
      values (trim(v_product ->> 'name'), trim(v_product ->> 'sku'), trim(v_product ->> 'category'),
        trim(v_product ->> 'unit'), (v_product ->> 'sale_price')::numeric, v_product ->> 'barcode', 0)
      returning id into v_product_id;
    else
      raise exception 'Associe cada item a um produto ou informe os dados para cadastrá-lo.';
    end if;
    update public.products set stock = stock + v_stock_quantity::integer where id = v_product_id;
    if not found then
      raise exception 'Produto associado não encontrado.';
    end if;
    insert into public.purchase_receipt_items (
      receipt_id, product_id, description, supplier_code, commercial_unit,
      quantity, conversion_factor, stock_quantity, unit_cost
    ) values (
      v_receipt_id, v_product_id, trim(v_item ->> 'description'), trim(v_item ->> 'supplier_code'),
      trim(v_item ->> 'commercial_unit'), v_quantity, v_factor, v_stock_quantity::integer, v_cost
    );
  end loop;
  return jsonb_build_object('receipt_id', v_receipt_id, 'already_created', false);
end;
$$;

revoke all on function public.confirm_purchase_receipt(uuid, text, text, text, text, text, text, date, jsonb) from public, anon;
grant execute on function public.confirm_purchase_receipt(uuid, text, text, text, text, text, text, date, jsonb) to authenticated;
