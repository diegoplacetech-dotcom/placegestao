create table public.nfe_drafts (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers(id) on delete restrict,
  sale_id uuid references public.sales(id) on delete restrict,
  operation text not null check (operation in ('sale', 'return')),
  direction text not null check (direction in ('incoming', 'outgoing')),
  nature text not null default '' check (char_length(nature) <= 120),
  referenced_key text check (referenced_key is null or referenced_key ~ '^[0-9]{44}$'),
  items jsonb not null default '[]'::jsonb,
  notes text not null default '' check (char_length(notes) <= 4000),
  created_by uuid not null default auth.uid() references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (operation <> 'sale' or direction = 'outgoing'),
  check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) <= 200)
);

create index nfe_drafts_customer_created_at_idx on public.nfe_drafts (customer_id, created_at desc, id);

create function public.validate_nfe_draft()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_item jsonb;
  v_quantity numeric;
  v_price numeric;
begin
  if new.sale_id is not null and not exists (
    select 1 from public.sales s where s.id = new.sale_id and s.customer_id = new.customer_id
  ) then
    raise exception 'A venda vinculada deve pertencer à pessoa selecionada.' using errcode = '23514';
  end if;
  if jsonb_typeof(new.items) is distinct from 'array' or jsonb_array_length(new.items) > 200 then
    raise exception 'Informe uma lista de até 200 itens.' using errcode = '23514';
  end if;
  for v_item in select value from jsonb_array_elements(new.items) loop
    if jsonb_typeof(v_item -> 'description') is distinct from 'string'
      or char_length(trim(v_item ->> 'description')) not between 1 and 120
      or jsonb_typeof(v_item -> 'sku') is distinct from 'string'
      or char_length(v_item ->> 'sku') > 40
      or jsonb_typeof(v_item -> 'quantity') is distinct from 'number'
      or jsonb_typeof(v_item -> 'unit_price') is distinct from 'number' then
      raise exception 'Confira a descrição, código, quantidade e valor dos itens.' using errcode = '23514';
    end if;
    v_quantity := (v_item ->> 'quantity')::numeric;
    v_price := (v_item ->> 'unit_price')::numeric;
    if v_quantity <= 0 or v_quantity > 999999 or round(v_quantity, 3) <> v_quantity
      or v_price < 0 or v_price > 999999999 or round(v_price, 2) <> v_price then
      raise exception 'Confira a quantidade e o valor dos itens.' using errcode = '23514';
    end if;
  end loop;
  if tg_op = 'UPDATE' then
    new.created_by := old.created_by;
    new.created_at := old.created_at;
    new.updated_at := now();
  end if;
  return new;
end;
$$;

create trigger nfe_drafts_validate
  before insert or update on public.nfe_drafts
  for each row execute function public.validate_nfe_draft();

alter table public.nfe_drafts enable row level security;
create policy "Authenticated users can read nfe drafts"
  on public.nfe_drafts for select to authenticated using (auth.uid() is not null);
create policy "Authenticated users can create nfe drafts"
  on public.nfe_drafts for insert to authenticated with check (auth.uid() = created_by);
create policy "Authenticated users can update nfe drafts"
  on public.nfe_drafts for update to authenticated using (auth.uid() is not null) with check (auth.uid() is not null);
create policy "Authenticated users can delete nfe drafts"
  on public.nfe_drafts for delete to authenticated using (auth.uid() is not null);
revoke all on public.nfe_drafts from public, anon, authenticated;
grant select, insert, update, delete on public.nfe_drafts to authenticated;
