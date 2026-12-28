-- Draft: not ready to apply; purchase integration, recurrence and interface remain incomplete.
-- Execute the complete migration in one transaction so the preflight cannot race with edits.
lock table public.work_orders, public.work_order_items, public.work_order_payments in share row exclusive mode;
do $$
begin
  if exists (
    select 1 from public.work_orders o
    where (select coalesce(sum(p.amount), 0) from public.work_order_payments p where p.work_order_id = o.id)
      > (select coalesce(sum(greatest(0, i.quantity * i.unit_price - i.discount_amount)), 0)
         from public.work_order_items i where i.work_order_id = o.id)
  ) then
    raise exception 'Existem ordens de serviço com parcelas acima do orçamento. Regularize-as antes de ativar o financeiro.';
  end if;
end;
$$;

create function public.finance_import_sale_payment(p_id uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_source record;
  v_entry_id uuid;
begin
  select p.*, s.sale_number, s.sale_type, s.customer_id, s.created_by as sale_creator
    into v_source from public.sale_payments p join public.sales s on s.id = p.sale_id where p.id = p_id;
  if not found then raise exception 'Pagamento de venda não encontrado.'; end if;
  if v_source.payment_method in ('boleto', 'store_credit') then return; end if;
  insert into public.finance_entries (
    request_id, direction, description, original_amount, amount, settled_amount,
    competence, due_date, customer_id, payment_method, source_type, source_id, created_by
  ) values (
    gen_random_uuid(), 'receivable', 'Venda ' || upper(v_source.sale_type) || ' #' || v_source.sale_number,
    v_source.amount, v_source.amount, v_source.settled_amount,
    v_source.created_at::date, v_source.created_at::date, v_source.customer_id,
    v_source.payment_method, 'sale_payment', p_id, v_source.sale_creator
  ) on conflict (source_type, source_id) where source_id is not null and source_type <> 'purchase' do nothing returning id into v_entry_id;
  if v_entry_id is not null and v_source.settled_amount > 0 then
    insert into public.finance_settlements (request_id, entry_id, amount, settled_on, payment_method, created_by, created_at)
    values (gen_random_uuid(), v_entry_id, v_source.settled_amount, v_source.created_at::date,
      v_source.payment_method, v_source.sale_creator, v_source.created_at);
  end if;
end;
$$;

create function public.finance_import_sale_receivable(p_id uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_source record;
  v_entry_id uuid;
begin
  select r.*, p.payment_method, s.created_by as sale_creator
    into v_source from public.accounts_receivable r
    join public.sale_payments p on p.id = r.sale_payment_id
    join public.sales s on s.id = r.sale_id where r.id = p_id;
  if not found then raise exception 'Parcela da venda não encontrada.'; end if;
  insert into public.finance_entries (
    request_id, direction, description, original_amount, amount, settled_amount, competence, due_date,
    customer_id, payment_method, source_type, source_id, created_by
  ) values (
    gen_random_uuid(), 'receivable', 'Venda #' || v_source.sale_number || ' · parcela ' || v_source.installment_number,
    v_source.amount, v_source.amount, case when v_source.status = 'paid' then v_source.amount else 0 end,
    v_source.created_at::date, v_source.due_date, v_source.customer_id, v_source.payment_method,
    'sale_receivable', p_id, v_source.sale_creator
  ) on conflict (source_type, source_id) where source_id is not null and source_type <> 'purchase' do nothing returning id into v_entry_id;
  if v_entry_id is not null and v_source.status = 'paid' then
    insert into public.finance_settlements (request_id, entry_id, amount, settled_on, payment_method, created_by, created_at)
    values (gen_random_uuid(), v_entry_id, v_source.amount, v_source.paid_at::date,
      v_source.payment_method, null, v_source.paid_at);
  end if;
end;
$$;

create function public.finance_import_work_order_payment(p_id uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_source record;
  v_entry_id uuid;
begin
  select p.*, o.os_number, o.customer_id into v_source
    from public.work_order_payments p join public.work_orders o on o.id = p.work_order_id where p.id = p_id;
  if not found then raise exception 'Pagamento da ordem de serviço não encontrado.'; end if;
  insert into public.finance_entries (
    request_id, direction, description, original_amount, amount, settled_amount, competence, due_date,
    customer_id, payment_method, source_type, source_id, created_by
  ) values (
    gen_random_uuid(), 'receivable', 'OS #' || v_source.os_number || ' · parcela ' || v_source.installment_number,
    v_source.amount, v_source.amount, case when v_source.payment_status = 'paid' then v_source.amount else 0 end,
    v_source.created_at::date, coalesce(v_source.due_at, v_source.received_at::date),
    v_source.customer_id, v_source.method, 'work_order_payment', p_id, v_source.created_by
  ) on conflict (source_type, source_id) where source_id is not null and source_type <> 'purchase' do nothing returning id into v_entry_id;
  if v_entry_id is not null and v_source.payment_status = 'paid' then
    insert into public.finance_settlements (request_id, entry_id, amount, settled_on, payment_method, created_by, created_at)
    values (gen_random_uuid(), v_entry_id, v_source.amount, v_source.paid_at::date, v_source.method,
      case when v_source.method in ('cash', 'pix', 'debit_card') then v_source.created_by else null end, v_source.paid_at);
  end if;
end;
$$;

revoke all on function public.finance_import_sale_payment(uuid), public.finance_import_sale_receivable(uuid),
  public.finance_import_work_order_payment(uuid) from public, anon, authenticated;

create function public.finance_import_source_trigger()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if tg_table_name = 'sale_payments' then perform public.finance_import_sale_payment(new.id);
  elsif tg_table_name = 'accounts_receivable' then perform public.finance_import_sale_receivable(new.id);
  elsif tg_table_name = 'work_order_payments' then perform public.finance_import_work_order_payment(new.id);
  else raise exception 'Origem financeira desconhecida.';
  end if;
  return new;
end;
$$;
revoke all on function public.finance_import_source_trigger() from public, anon, authenticated;

create trigger finance_import_sale_payment after insert on public.sale_payments
  for each row execute function public.finance_import_source_trigger();
create trigger finance_import_sale_receivable after insert on public.accounts_receivable
  for each row execute function public.finance_import_source_trigger();
create trigger finance_import_work_order_payment after insert on public.work_order_payments
  for each row execute function public.finance_import_source_trigger();

select public.finance_import_sale_payment(id) from public.sale_payments;
select public.finance_import_sale_receivable(id) from public.accounts_receivable;
select public.finance_import_work_order_payment(id) from public.work_order_payments;

create or replace function public.refresh_work_order_financial_status()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_order_id uuid;
  v_received numeric;
  v_adjustment numeric;
  v_total numeric;
  v_pending boolean;
begin
  v_order_id := case when tg_op = 'DELETE' then old.work_order_id else new.work_order_id end;
  perform 1 from public.work_orders where id = v_order_id for update;
  select coalesce(sum(e.settled_amount), 0), coalesce(sum(e.amount - e.original_amount), 0),
    coalesce(bool_or(e.settled_amount < e.amount), false)
    into v_received, v_adjustment, v_pending
    from public.finance_entries e join public.work_order_payments p on p.id = e.source_id
    where e.source_type = 'work_order_payment' and p.work_order_id = v_order_id;
  select coalesce(sum(greatest(0, i.quantity * i.unit_price - i.discount_amount)), 0) + v_adjustment
    into v_total from public.work_order_items i where i.work_order_id = v_order_id;
  update public.work_orders set financial_status = case
    when v_received = 0 then 'pending'
    when v_received >= v_total and not v_pending then 'paid'
    else 'partial'
  end where id = v_order_id;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

create or replace function public.validate_work_order_item_total()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_order_id uuid;
  v_total numeric;
  v_previous_total numeric;
  v_received numeric;
  v_scheduled numeric;
  v_exclude_id uuid;
begin
  v_order_id := case when tg_op = 'DELETE' then old.work_order_id else new.work_order_id end;
  perform 1 from public.work_orders where id = v_order_id for update;
  if tg_op = 'UPDATE' then
    if new.work_order_id <> old.work_order_id then raise exception 'Uma linha não pode ser movida para outra OS.'; end if;
    v_exclude_id := old.id;
  elsif tg_op = 'DELETE' then
    v_exclude_id := old.id;
  end if;
  select coalesce(sum(greatest(0, i.quantity * i.unit_price - i.discount_amount)), 0)
    into v_previous_total from public.work_order_items i where i.work_order_id = v_order_id;
  select coalesce(sum(greatest(0, i.quantity * i.unit_price - i.discount_amount)), 0)
    into v_total from public.work_order_items i
    where i.work_order_id = v_order_id and i.id is distinct from v_exclude_id;
  if tg_op <> 'DELETE' then
    v_total := v_total + greatest(0, new.quantity * new.unit_price - new.discount_amount);
  end if;
  select coalesce(sum(e.settled_amount), 0) into v_received
    from public.finance_entries e join public.work_order_payments p on p.id = e.source_id
    where e.source_type = 'work_order_payment' and p.work_order_id = v_order_id;
  if v_received > v_total then raise exception 'O orçamento não pode ser reduzido abaixo do valor já recebido.'; end if;
  select coalesce(sum(p.amount), 0) into v_scheduled
    from public.work_order_payments p where p.work_order_id = v_order_id;
  if v_total < v_previous_total and v_scheduled > v_total then
    raise exception 'O orçamento não pode ser reduzido abaixo do valor das parcelas já registradas.';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

create or replace function public.validate_work_order_payment()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_total numeric;
  v_scheduled numeric;
  v_exclude_id uuid;
begin
  if tg_op = 'DELETE' then return old; end if;
  perform 1 from public.work_orders where id = new.work_order_id for update;
  if tg_op = 'UPDATE' then
    if new.work_order_id <> old.work_order_id then raise exception 'Um pagamento não pode ser movido para outra OS.'; end if;
    if new.amount = old.amount then return new; end if;
    v_exclude_id := old.id;
  end if;
  select coalesce(sum(greatest(0, i.quantity * i.unit_price - i.discount_amount)), 0)
    into v_total from public.work_order_items i where i.work_order_id = new.work_order_id;
  select coalesce(sum(p.amount), 0) into v_scheduled from public.work_order_payments p
    where p.work_order_id = new.work_order_id and p.id is distinct from v_exclude_id;
  if v_scheduled + new.amount > v_total then raise exception 'O pagamento excede o total atual do orçamento.'; end if;
  return new;
end;
$$;
revoke all on function public.validate_work_order_item_total(), public.validate_work_order_payment() from public, anon, authenticated;

create function public.finance_sync_origin()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_sale_id uuid;
  v_payment_id uuid;
  v_order_payment_id uuid;
  v_total numeric;
  v_paid numeric;
begin
  if new.source_type = 'sale_receivable' then
    select sale_id, sale_payment_id into v_sale_id, v_payment_id
      from public.accounts_receivable where id = new.source_id;
    if not found then raise exception 'Parcela de origem não encontrada.'; end if;
    update public.accounts_receivable set
      status = case when new.settled_amount = new.amount then 'paid' else 'pending' end,
      due_date = new.due_date,
      paid_at = case when new.settled_amount = new.amount then coalesce(paid_at, now()) else null end
      where id = new.source_id;
    perform 1 from public.sales where id = v_sale_id for update;
    update public.sale_payments set settled_amount = (
      select coalesce(sum(case when e.settled_amount = e.amount then r.amount
        else least(e.settled_amount, r.amount) end), 0)
      from public.accounts_receivable r join public.finance_entries e
        on e.source_type = 'sale_receivable' and e.source_id = r.id
      where r.sale_payment_id = v_payment_id
    ) where id = v_payment_id;
  elsif new.source_type = 'sale_payment' then
    select sale_id into v_sale_id from public.sale_payments where id = new.source_id;
    if not found then raise exception 'Pagamento de origem não encontrado.'; end if;
    perform 1 from public.sales where id = v_sale_id for update;
  elsif new.source_type = 'work_order_payment' then
    v_order_payment_id := new.source_id;
    update public.work_order_payments set
      payment_status = case when new.settled_amount = new.amount then 'paid' else 'pending' end,
      due_at = new.due_date,
      paid_at = case when new.settled_amount = new.amount then coalesce(paid_at, now()) else null end
      where id = v_order_payment_id;
    if not found then raise exception 'Pagamento da OS não encontrado.'; end if;
  end if;
  if v_sale_id is not null then
    select coalesce(sum(e.amount), 0), coalesce(sum(e.settled_amount), 0) into v_total, v_paid
      from public.finance_entries e
      where (e.source_type = 'sale_payment' and exists (
        select 1 from public.sale_payments p where p.id = e.source_id and p.sale_id = v_sale_id
      )) or (e.source_type = 'sale_receivable' and exists (
        select 1 from public.accounts_receivable r where r.id = e.source_id and r.sale_id = v_sale_id
      ));
    update public.sales set payment_status = case when v_paid = 0 then 'pending'
      when v_paid >= v_total then 'paid' else 'partial' end where id = v_sale_id;
  end if;
  return new;
end;
$$;
revoke all on function public.finance_sync_origin() from public, anon, authenticated;
create trigger finance_entries_sync_origin after update of amount, settled_amount, due_date on public.finance_entries
  for each row when (new.source_id is not null)
  execute function public.finance_sync_origin();

create or replace function public.mark_receivable_paid(p_receivable_id uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_entry public.finance_entries%rowtype;
begin
  if auth.uid() is null then raise exception 'É necessário entrar no sistema para registrar um recebimento.'; end if;
  select * into v_entry from public.finance_entries
    where source_type = 'sale_receivable' and source_id = p_receivable_id for update;
  if not found or v_entry.settled_amount >= v_entry.amount then raise exception 'Parcela não encontrada ou já recebida.'; end if;
  if v_entry.amount <> v_entry.original_amount or v_entry.settled_amount <> 0 then
    raise exception 'Parcela com ajuste ou baixa parcial. Confirme o saldo no módulo financeiro.';
  end if;
  perform public.finance_settle_internal(gen_random_uuid(), v_entry.id, v_entry.amount - v_entry.settled_amount,
    current_date, v_entry.payment_method, null);
end;
$$;

create or replace function public.mark_work_order_payment_paid(p_payment_id uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_entry public.finance_entries%rowtype;
begin
  if auth.uid() is null or coalesce(public.current_work_order_role(), '') not in ('admin', 'manager', 'finance', 'sales', 'staff', 'attendant') then
    raise exception 'Seu perfil não pode confirmar recebimentos.';
  end if;
  select * into v_entry from public.finance_entries
    where source_type = 'work_order_payment' and source_id = p_payment_id for update;
  if not found or v_entry.settled_amount >= v_entry.amount then raise exception 'Parcela não encontrada ou já recebida.'; end if;
  if v_entry.amount <> v_entry.original_amount or v_entry.settled_amount <> 0 then
    raise exception 'Parcela com ajuste ou baixa parcial. Confirme o saldo no módulo financeiro.';
  end if;
  perform public.finance_settle_internal(gen_random_uuid(), v_entry.id, v_entry.amount - v_entry.settled_amount,
    current_date, v_entry.payment_method, null);
end;
$$;

revoke update, delete on public.work_order_payments from authenticated;
revoke all on function public.mark_receivable_paid(uuid), public.mark_work_order_payment_paid(uuid) from public, anon;
grant execute on function public.mark_receivable_paid(uuid), public.mark_work_order_payment_paid(uuid) to authenticated;
