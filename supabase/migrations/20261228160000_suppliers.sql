create table public.suppliers (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 1 and 120),
  tax_id text not null unique check (
    public.customer_tax_id_is_valid('individual', tax_id)
    or public.customer_tax_id_is_valid('company', tax_id)
  ),
  trade_name text check (trade_name is null or char_length(trade_name) <= 120),
  state_registration text check (state_registration is null or char_length(state_registration) <= 30),
  phone text check (phone is null or char_length(phone) <= 30),
  email text check (email is null or char_length(email) <= 254),
  postal_code text check (postal_code is null or char_length(postal_code) <= 10),
  street text check (street is null or char_length(street) <= 120),
  number text check (number is null or char_length(number) <= 20),
  complement text check (complement is null or char_length(complement) <= 100),
  neighborhood text check (neighborhood is null or char_length(neighborhood) <= 100),
  city text check (city is null or char_length(city) <= 100),
  state text check (state is null or state ~ '^[A-Z]{2}$'),
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

alter table public.suppliers enable row level security;
create policy "Authenticated users can read suppliers"
  on public.suppliers for select to authenticated using (auth.uid() is not null);
create policy "Authenticated users can create suppliers"
  on public.suppliers for insert to authenticated with check (auth.uid() is not null);
create policy "Authenticated users can update suppliers"
  on public.suppliers for update to authenticated using (auth.uid() is not null) with check (auth.uid() is not null);
create policy "Authenticated users can delete suppliers"
  on public.suppliers for delete to authenticated using (auth.uid() is not null);
revoke all on public.suppliers from public, anon, authenticated;
grant select, insert, update, delete on public.suppliers to authenticated;

insert into public.suppliers (name, tax_id)
select distinct on (supplier_document) supplier_name, supplier_document
from public.purchase_receipts
order by supplier_document, created_at desc, id desc;

alter table public.purchase_receipts add column supplier_id uuid references public.suppliers(id) on delete restrict;
update public.purchase_receipts r set supplier_id = s.id
from public.suppliers s where s.tax_id = r.supplier_document;
alter table public.purchase_receipts alter column supplier_id set not null;
create index purchase_receipts_supplier_id_idx on public.purchase_receipts (supplier_id);

create function public.link_purchase_supplier()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_supplier_id uuid;
  v_active boolean;
  v_name text;
begin
  if new.source = 'xml' then
    insert into public.suppliers (name, tax_id)
    values (trim(new.supplier_name), new.supplier_document)
    on conflict (tax_id) do nothing;
  end if;

  select id, is_active, name into v_supplier_id, v_active, v_name
  from public.suppliers where tax_id = new.supplier_document for share;
  if v_supplier_id is null then
    raise exception 'Cadastre o fornecedor antes de registrar a entrada avulsa.';
  end if;
  if not v_active then
    raise exception 'O fornecedor está inativo. Reative o cadastro antes de registrar a compra.';
  end if;
  if new.source = 'manual' then
    new.supplier_name := v_name;
  end if;
  new.supplier_id := v_supplier_id;
  return new;
end;
$$;

revoke all on function public.link_purchase_supplier() from public, anon, authenticated;
create trigger purchase_receipts_link_supplier
  before insert on public.purchase_receipts
  for each row execute function public.link_purchase_supplier();
