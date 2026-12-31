-- Preserve historical requests without a product. New parts must reference the catalog.
alter table public.work_order_items add constraint work_order_item_catalog
  check (item_type <> 'part' or product_id is not null) not valid;
alter table public.work_order_parts
  add column received_quantity integer not null default 0,
  add column received_amount numeric(12,2) not null default 0,
  add constraint work_order_part_catalog check (
    product_id is not null and quantity = trunc(quantity) and quantity >= received_quantity
  ) not valid;

revoke update, delete on public.work_order_parts from authenticated, anon, public;
create policy "Start with an unreceived request" on public.work_order_parts as restrictive
  for insert to authenticated with check (
    created_by = auth.uid() and status = 'requested' and ordered_at is null
    and received_at is null and not stock_added and received_quantity = 0 and received_amount = 0
  );

create table public.work_order_part_receipts (
  id uuid primary key default gen_random_uuid(),
  part_id uuid not null references public.work_order_parts(id) on delete restrict,
  quantity integer not null check (quantity > 0),
  amount numeric(12,2) not null check (amount > 0),
  received_by uuid not null references auth.users(id),
  received_at timestamptz not null default now(),
  finance_entry_id uuid unique,
  due_date date,
  check ((finance_entry_id is null) = (due_date is null))
);
create index work_order_part_receipts_part_idx on public.work_order_part_receipts(part_id);
alter table public.work_order_part_receipts enable row level security;
revoke all on public.work_order_part_receipts from public, anon, authenticated;
grant select on public.work_order_part_receipts to authenticated;
create policy "Read part receipts" on public.work_order_part_receipts for select to authenticated
  using (public.work_order_can_read());

create function public.order_requested_part(p_part_id uuid, p_product_id uuid, p_supplier text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or public.work_order_can_read() is not true then raise exception 'Sem permissão para comprar peças.'; end if;
  if p_product_id is null or length(trim(coalesce(p_supplier,''))) > 120 then raise exception 'Confira o produto e o fornecedor.'; end if;
  update public.work_order_parts set status='ordered', ordered_at=now(), supplier=trim(coalesce(p_supplier,'')), product_id=p_product_id
    where id=p_part_id and status='requested' and (product_id is null or product_id=p_product_id);
  if not found then raise exception 'A solicitação mudou. Atualize a lista.'; end if;
end;
$$;

create function public.receive_requested_part(p_part_id uuid, p_product_id uuid, p_previous integer,
  p_quantity integer, p_amount numeric, p_due_date date default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  part public.work_order_parts%rowtype;
  total integer;
  entry_id uuid;
  receipt_id uuid;
  os bigint;
begin
  if auth.uid() is null or public.work_order_can_read() is not true then raise exception 'Sem permissão para conferir peças.'; end if;
  select * into part from public.work_order_parts where id=p_part_id for update;
  if not found or part.status <> 'ordered' or part.stock_added or part.received_quantity is distinct from p_previous then
    raise exception 'Pedido já conferido ou alterado. Atualize a lista.';
  end if;
  if p_product_id is null or (part.product_id is not null and part.product_id <> p_product_id) then
    raise exception 'Selecione o produto correto do estoque.';
  end if;
  if p_quantity is null or p_quantity <= 0 or p_quantity > part.quantity - part.received_quantity then
    raise exception 'Quantidade recebida acima do saldo ou inválida.';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount > 9999999999.99 or p_amount <> round(p_amount,2) then
    raise exception 'Informe o valor total da entrega com até duas casas decimais.';
  end if;
  total := part.received_quantity + p_quantity;
  if p_due_date is not null then
    if public.current_work_order_role() not in ('admin','manager','finance') then raise exception 'Sem permissão para contas a pagar.'; end if;
    if p_due_date not between date '1900-01-01' and date '9999-12-31' then raise exception 'Vencimento inválido.'; end if;
    select os_number into strict os from public.work_orders where id=part.work_order_id;
    entry_id := public.finance_create_entry(gen_random_uuid(), jsonb_build_object(
      'direction','payable','amount',p_amount,'competence',current_date,'due_date',p_due_date,
      'description',left('OS #' || os || ' · ' || p_quantity || ' × ' || part.description || ' · ' || part.supplier,240),
      'notes','Solicitação ' || part.id || ' · Fornecedor ' || part.supplier));
  end if;
  insert into public.work_order_part_receipts(part_id,quantity,amount,received_by,finance_entry_id,due_date)
    values(part.id,p_quantity,p_amount,auth.uid(),entry_id,p_due_date) returning id into receipt_id;
  update public.products set stock=stock+p_quantity where id=p_product_id;
  if not found then raise exception 'Produto não encontrado.'; end if;
  -- Stock was already incremented above. The legacy trigger skips rows marked stock_added.
  update public.work_order_parts set product_id=p_product_id, received_quantity=total,
    received_amount=received_amount+p_amount, stock_added=(total=quantity),
    status=case when total=quantity then 'received' else 'ordered' end,
    received_at=case when total=quantity then now() end,
    unit_cost=case when total=quantity then round((received_amount+p_amount)/total,2) else unit_cost end
    where id=part.id;
  return receipt_id;
end;
$$;
revoke all on function public.order_requested_part(uuid,uuid,text),
  public.receive_requested_part(uuid,uuid,integer,integer,numeric,date) from public, anon;
grant execute on function public.order_requested_part(uuid,uuid,text),
  public.receive_requested_part(uuid,uuid,integer,integer,numeric,date) to authenticated;
