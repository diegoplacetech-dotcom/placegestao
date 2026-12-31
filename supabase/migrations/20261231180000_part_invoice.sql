alter table public.work_order_part_receipts
  add column purchase_receipt_id uuid references public.purchase_receipts(id) on delete restrict,
  add constraint part_invoice_one_charge check (purchase_receipt_id is null or finance_entry_id is null),
  add constraint part_invoice_once unique (purchase_receipt_id,part_id);

create function public.confirm_part_invoice(p_request_id uuid, p_receipt jsonb, p_payment jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  items jsonb := p_receipt->'p_items';
  item jsonb;
  part public.work_order_parts%rowtype;
  result jsonb;
  receipt uuid;
  supplier text;
  qty integer;
  cost numeric;
  subtotal numeric := 0;
begin
  if auth.uid() is null or public.current_work_order_role() is null
    or public.current_work_order_role() not in ('admin','manager','finance') then
    raise exception 'Sem permissão para confirmar a nota.';
  end if;
  if jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items) not between 1 and 200
    or coalesce(p_receipt->>'invoice_total','') !~ '^[0-9]{1,10}([.][0-9]{1,2})?$' then
    raise exception 'Confira os itens e o total da nota.';
  end if;
  if (select count(distinct (value->>'part_id')::uuid) from jsonb_array_elements(items)) <> jsonb_array_length(items) then
    raise exception 'Solicitação duplicada ou ausente.';
  end if;
  for item in select value from jsonb_array_elements(items) loop
    if coalesce(item->>'quantity','') !~ '^[1-9][0-9]{0,5}$'
      or coalesce(item->>'unit_cost','') !~ '^[0-9]{1,10}([.][0-9]{1,2})?$'
      or (item->>'unit_cost')::numeric <= 0 or item->>'conversion_factor' is distinct from '1' then
      raise exception 'Confira quantidade e custo unitário das peças.';
    end if;
    subtotal := subtotal + (item->>'quantity')::numeric * (item->>'unit_cost')::numeric;
  end loop;
  if exists (select 1 from jsonb_array_elements(items)
    group by (value->>'product_id')::uuid having count(distinct (value->>'unit_cost')::numeric) > 1) then
    raise exception 'Use o mesmo custo para o mesmo produto na nota.';
  end if;
  if (p_receipt->>'invoice_total')::numeric is distinct from
    subtotal + (p_payment->>'freight')::numeric + (p_payment->>'extra')::numeric - (p_payment->>'discount')::numeric
      - coalesce((p_payment->>'supplier_credit')::numeric,0) then
    raise exception 'O total calculado não confere com a nota.';
  end if;
  perform 1 from public.work_order_parts where id in
    (select (value->>'part_id')::uuid from jsonb_array_elements(items)) order by id for update;
  -- The manual purchase already posts stock and finance, and validates identical retries.
  result := public.confirm_manual_purchase(p_request_id,p_receipt,p_payment);
  receipt := (result->>'receipt_id')::uuid;
  if (result->>'already_created')::boolean then
    if not exists(select 1 from public.work_order_part_receipts where purchase_receipt_id=receipt) then
      raise exception 'Identificador já usado por outra compra.';
    end if;
    return result;
  end if;
  for item in select value from jsonb_array_elements(items) loop
    select * into part from public.work_order_parts where id=(item->>'part_id')::uuid;
    qty := (item->>'quantity')::integer;
    cost := (item->>'unit_cost')::numeric;
    if part.id is null or part.status <> 'ordered' or part.stock_added or part.product_id is null
      or part.product_id is distinct from (item->>'product_id')::uuid
      or part.received_quantity is distinct from (item->>'previous')::integer
      or qty > part.quantity - part.received_quantity then
      raise exception 'Uma solicitação mudou ou já foi conferida. Atualize a lista.';
    end if;
    if supplier is not null and supplier <> lower(trim(part.supplier)) then
      raise exception 'Selecione solicitações do mesmo fornecedor.';
    end if;
    supplier := lower(trim(part.supplier));
    insert into public.work_order_part_receipts(part_id,quantity,amount,received_by,purchase_receipt_id)
      values(part.id,qty,qty*cost,auth.uid(),receipt);
    update public.work_order_parts set received_quantity=received_quantity+qty,
      received_amount=received_amount+qty*cost, unit_cost=cost,
      stock_added=(received_quantity+qty=quantity),
      status=case when received_quantity+qty=quantity then 'received' else 'ordered' end,
      received_at=case when received_quantity+qty=quantity then now() end
      where id=part.id;
    update public.products set cost_price=cost where id=part.product_id and cost_price is distinct from cost;
  end loop;
  return result;
end;
$$;
revoke all on function public.confirm_part_invoice(uuid,jsonb,jsonb) from public, anon;
grant execute on function public.confirm_part_invoice(uuid,jsonb,jsonb) to authenticated;
