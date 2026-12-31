alter table public.products add column return_reserved integer not null default 0
  check (return_reserved >= 0 and return_reserved <= stock);

create table public.supplier_returns (
  id uuid primary key,
  receipt_id uuid not null references public.work_order_part_receipts(id),
  supplier_id uuid not null references public.suppliers(id),
  product_id uuid not null references public.products(id),
  quantity integer not null check(quantity>0),
  amount numeric(12,2) not null check(amount>0),
  reason text not null check(length(trim(reason)) between 1 and 500),
  status text not null check(status in ('reserved','sent','credited','rejected','restored','cancelled')),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  sent_at timestamptz, sent_by uuid references auth.users(id),
  resolution text, resolved_at timestamptz, resolved_by uuid references auth.users(id)
);
create index supplier_returns_receipt on public.supplier_returns(receipt_id);
create index supplier_returns_supplier on public.supplier_returns(supplier_id,status);
create table public.supplier_credit_moves (
  id uuid primary key default gen_random_uuid(),
  supplier_id uuid not null references public.suppliers(id),
  return_id uuid unique references public.supplier_returns(id),
  purchase_id uuid unique references public.purchase_receipts(id),
  kind text not null check(kind in ('opening','credit','use','adjustment')),
  amount numeric(12,2) not null check(amount<>0 and abs(amount)<=9999999999.99),
  notes text not null default '' check(length(notes)<=500),
  effective_date date not null default current_date,
  created_at timestamptz not null default now(),
  created_by uuid not null default auth.uid() references auth.users(id)
);
create unique index supplier_opening_once on public.supplier_credit_moves(supplier_id) where kind='opening';
create index supplier_credit_balance on public.supplier_credit_moves(supplier_id);
create table public.supplier_credit_proofs(
  move_id uuid primary key references public.supplier_credit_moves(id),
  image text not null check(length(image)<=700000 and image ~ '^data:image/webp;base64,UklGR[A-Za-z0-9+/]+=*$')
);
alter table public.supplier_returns enable row level security;
alter table public.supplier_credit_moves enable row level security;
alter table public.supplier_credit_proofs enable row level security;
revoke all on public.supplier_returns, public.supplier_credit_moves, public.supplier_credit_proofs from public,anon,authenticated;
grant select on public.supplier_returns, public.supplier_credit_moves, public.supplier_credit_proofs to authenticated;
create policy read_returns on public.supplier_returns for select to authenticated using (public.work_order_can_read());
create policy read_credit on public.supplier_credit_moves for select to authenticated using (public.current_work_order_role() in ('admin','manager','finance'));
create policy read_proofs on public.supplier_credit_proofs for select to authenticated using (public.current_work_order_role() in ('admin','manager','finance'));

create function public.start_supplier_return(p_id uuid,p_receipt uuid,p_supplier uuid,p_qty integer,p_reason text,p_send boolean)
returns void language plpgsql security definer set search_path='' as $$
declare
  r public.work_order_part_receipts%rowtype;
  part public.work_order_parts%rowtype;
  used numeric;
  prior numeric;
  allocated numeric;
  expected numeric;
begin
  if public.work_order_can_edit() is not true or auth.uid() is null then raise exception 'Sem permissão.'; end if;
  select * into strict r from public.work_order_part_receipts where id=p_receipt for update;
  select * into strict part from public.work_order_parts where id=r.part_id for update;
  if r.purchase_receipt_id is not null and not exists(
    select 1 from public.purchase_receipts where id=r.purchase_receipt_id and supplier_id=p_supplier
  ) then raise exception 'Fornecedor diferente da nota.'; end if;
  perform 1 from public.products where id=part.product_id for update;
  select coalesce(sum(quantity),0),coalesce(sum(amount),0) into prior,allocated from public.supplier_returns
    where receipt_id=r.id and status not in ('restored','cancelled');
  select coalesce(sum(quantity),0) into used from public.work_order_items
    where work_order_id=part.work_order_id and product_id=part.product_id and stock_applied;
  if p_qty is null or p_qty<=0 or prior+p_qty>r.quantity then raise exception 'Confira o saldo da entrega.'; end if;
  if used+p_qty+(select coalesce(sum(sr.quantity),0) from public.supplier_returns sr
    join public.work_order_part_receipts pr on pr.id=sr.receipt_id join public.work_order_parts wp on wp.id=pr.part_id
    where wp.work_order_id=part.work_order_id and sr.product_id=part.product_id and sr.status not in ('restored','cancelled'))
    > (select sum(received_quantity) from public.work_order_parts where work_order_id=part.work_order_id and product_id=part.product_id)
    then raise exception 'Peça já utilizada na OS. Estorne a baixa antes de devolver.'; end if;
  expected := round(r.amount*(prior+p_qty)/r.quantity,2)-allocated;
  update public.products set stock=stock-case when p_send then p_qty else 0 end,
    return_reserved=return_reserved+case when p_send then 0 else p_qty end
    where id=part.product_id and stock-return_reserved>=p_qty;
  if not found then raise exception 'Estoque disponível insuficiente.'; end if;
  insert into public.supplier_returns(id,receipt_id,supplier_id,product_id,quantity,amount,reason,status,created_by,sent_at,sent_by)
    values(p_id,r.id,p_supplier,part.product_id,p_qty,expected,trim(p_reason),case when p_send then 'sent' else 'reserved' end,
      auth.uid(),case when p_send then now() end,case when p_send then auth.uid() end);
end;
$$;

create function public.process_supplier_returns(p_ids uuid[],p_action text,p_note text default '')
returns void language plpgsql security definer set search_path='' as $$
declare r public.supplier_returns%rowtype; vendor uuid; n integer:=0;
begin
  if auth.uid() is null or public.current_work_order_role() is null or public.current_work_order_role() not in ('admin','manager','finance') then raise exception 'Sem permissão.'; end if;
  if p_action not in ('send','cancel','reject','restore') or p_action is null or
    (p_action<>'send' and length(trim(coalesce(p_note,''))) not between 1 and 500) then raise exception 'Confira a ação e a justificativa.'; end if;
  for r in select * from public.supplier_returns where id=any(p_ids) order by product_id,id for update loop
    if vendor is not null and vendor<>r.supplier_id then raise exception 'Selecione apenas um fornecedor.'; end if;
    vendor:=r.supplier_id;
    n:=n+1;
    if r.status='reserved' and p_action in ('send','cancel') then
      update public.products set return_reserved=return_reserved-r.quantity,stock=stock-case when p_action='send' then r.quantity else 0 end where id=r.product_id;
      if p_action='send' then
        update public.supplier_returns set status='sent',sent_at=now(),sent_by=auth.uid() where id=r.id;
        continue;
      end if;
    elsif r.status='rejected' and p_action='restore' then
      update public.products set stock=stock+r.quantity where id=r.product_id;
    elsif not (r.status='sent' and p_action='reject') then raise exception 'A situação da devolução mudou. Atualize a lista.';
    end if;
    update public.supplier_returns set status=case p_action when 'reject' then 'rejected' when 'cancel' then 'cancelled' else 'restored' end,
      resolution=concat_ws(' · ',resolution,p_note),resolved_at=now(),resolved_by=auth.uid() where id=r.id;
  end loop;
  if n=0 or n<>cardinality(p_ids) then raise exception 'Seleção inválida.'; end if;
end;
$$;

create function public.record_supplier_credit(p_id uuid,p_supplier uuid,p_kind text,p_return uuid,p_amount numeric,p_date date,p_note text,p_image text)
returns void language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is null or public.current_work_order_role() is null or public.current_work_order_role() not in ('admin','manager','finance') then raise exception 'Sem permissão.'; end if;
  perform 1 from public.suppliers where id=p_supplier for update;
  if p_date is null or p_date>current_date+1 or p_amount is null or p_amount=0 or p_amount<>round(p_amount,2) or
    (p_kind<>'adjustment' and p_amount<0) then raise exception 'Confira o valor e a data.'; end if;
  if p_kind='credit' then
    update public.supplier_returns set status='credited',resolved_by=auth.uid(),resolved_at=now()
      where id=p_return and supplier_id=p_supplier and status in ('sent','rejected') and amount>=p_amount;
    if not found then raise exception 'Confira a devolução e o valor reconhecido.'; end if;
  elsif p_kind not in ('opening','adjustment') or p_return is not null or public.current_work_order_role() not in ('admin','manager')
    or length(trim(coalesce(p_note,'')))=0 then raise exception 'Ajustes e saldo inicial exigem gerente ou administrador e justificativa.';
  end if;
  if p_amount+(select coalesce(sum(amount),0) from public.supplier_credit_moves where supplier_id=p_supplier)<0 then raise exception 'Saldo insuficiente.'; end if;
  insert into public.supplier_credit_moves(id,supplier_id,return_id,kind,amount,effective_date,notes)
    values(p_id,p_supplier,p_return,p_kind,p_amount,p_date,coalesce(p_note,''));
  if p_image is not null then insert into public.supplier_credit_proofs values(p_id,p_image); end if;
end;
$$;
revoke all on function public.start_supplier_return(uuid,uuid,uuid,integer,text,boolean),public.process_supplier_returns(uuid[],text,text),
  public.record_supplier_credit(uuid,uuid,text,uuid,numeric,date,text,text) from public,anon;
grant execute on function public.start_supplier_return(uuid,uuid,uuid,integer,text,boolean),public.process_supplier_returns(uuid[],text,text),
  public.record_supplier_credit(uuid,uuid,text,uuid,numeric,date,text,text) to authenticated;
