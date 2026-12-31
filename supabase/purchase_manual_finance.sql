-- Aplicar uma única vez após o esquema financeiro. Requer VITE_FINANCE_DRAFT=true no cliente.
begin;
set local lock_timeout = '3s';

alter function public.confirm_purchase_receipt(uuid, text, text, text, text, text, text, date, jsonb)
  rename to confirm_purchase_receipt_internal;
revoke all on function public.confirm_purchase_receipt_internal(uuid, text, text, text, text, text, text, date, jsonb)
  from public, anon, authenticated;

create function public.confirm_purchase_receipt(
  p_request_id uuid, p_source text, p_access_key text, p_supplier_name text, p_supplier_document text,
  p_invoice_number text, p_invoice_series text, p_issue_date date, p_items jsonb
)
returns jsonb language plpgsql security definer set search_path = ''
as $$
begin
  if p_source is distinct from 'xml' then
    raise exception 'A entrada manual deve ser confirmada com os dados de pagamento.';
  end if;
  return public.confirm_purchase_receipt_internal(p_request_id, p_source, p_access_key, p_supplier_name,
    p_supplier_document, p_invoice_number, p_invoice_series, p_issue_date, p_items);
end;
$$;
revoke all on function public.confirm_purchase_receipt(uuid, text, text, text, text, text, text, date, jsonb) from public, anon;
grant execute on function public.confirm_purchase_receipt(uuid, text, text, text, text, text, text, date, jsonb) to authenticated;

alter table public.finance_entries add column purchase_installment integer
  check (purchase_installment is null or (source_type = 'purchase' and purchase_installment > 0));
drop index public.finance_entries_active_purchase_unique;
create unique index finance_entries_active_purchase_installment_unique
  on public.finance_entries (source_id, coalesce(purchase_installment, 0))
  where source_type = 'purchase' and cancelled_at is null;

create table public.purchase_manual_requests (
  request_id uuid primary key,
  created_by uuid not null references auth.users(id),
  receipt_payload jsonb not null,
  payment_payload jsonb not null,
  receipt_id uuid references public.purchase_receipts(id)
);
alter table public.purchase_manual_requests enable row level security;
revoke all on public.purchase_manual_requests from public, anon, authenticated;

create function public.confirm_manual_purchase(p_request_id uuid, p_receipt jsonb, p_payment jsonb)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_request public.purchase_manual_requests%rowtype;
  v_item jsonb;
  v_part jsonb;
  v_subtotal numeric := 0;
  v_freight numeric;
  v_discount numeric;
  v_extra numeric;
  v_total numeric;
  v_parts_total numeric := 0;
  v_part_amount numeric;
  v_due_date date;
  v_paid_on date;
  v_result jsonb;
  v_receipt public.purchase_receipts%rowtype;
  v_entry_id uuid;
  v_index integer := 0;
  v_mode text;
  v_method text;
begin
  if not public.finance_can_access() then
    raise exception 'Somente administradores, gerentes e financeiro podem confirmar a compra manual.';
  end if;
  if p_request_id is null or jsonb_typeof(p_receipt) is distinct from 'object'
    or jsonb_typeof(p_payment) is distinct from 'object'
    or p_receipt ->> 'p_source' is distinct from 'manual'
    or p_receipt ->> 'p_request_id' is distinct from p_request_id::text then
    raise exception 'Dados da compra inválidos.';
  end if;
  insert into public.purchase_manual_requests (request_id, created_by, receipt_payload, payment_payload)
    values (p_request_id, auth.uid(), p_receipt, p_payment) on conflict (request_id) do nothing;
  select * into v_request from public.purchase_manual_requests where request_id = p_request_id for update;
  if v_request.created_by is distinct from auth.uid() or v_request.receipt_payload is distinct from p_receipt
    or v_request.payment_payload is distinct from p_payment then
    raise exception 'O identificador já foi utilizado para outra operação.';
  end if;
  if v_request.receipt_id is not null then
    return jsonb_build_object('receipt_id', v_request.receipt_id, 'already_created', true);
  end if;
  if exists (select 1 from public.purchase_receipts where request_id = p_request_id) then
    raise exception 'O identificador já foi utilizado para outra compra.';
  end if;
  if jsonb_typeof(p_receipt -> 'p_items') is distinct from 'array'
    or jsonb_array_length(p_receipt -> 'p_items') not between 1 and 200 then
    raise exception 'Informe entre 1 e 200 itens.';
  end if;
  for v_item in select value from jsonb_array_elements(p_receipt -> 'p_items') loop
    if jsonb_typeof(v_item -> 'quantity') is distinct from 'string'
      or coalesce(v_item ->> 'quantity', '') !~ '^[0-9]{1,6}(\.[0-9]{1,4})?$'
      or jsonb_typeof(v_item -> 'unit_cost') is distinct from 'string'
      or coalesce(v_item ->> 'unit_cost', '') !~ '^[0-9]{1,10}(\.[0-9]{1,10})?$' then
      raise exception 'Confira quantidade e custo dos itens.';
    end if;
    if (v_item ->> 'quantity')::numeric <= 0 then raise exception 'A quantidade deve ser maior que zero.'; end if;
    v_subtotal := v_subtotal + (v_item ->> 'quantity')::numeric * (v_item ->> 'unit_cost')::numeric;
  end loop;
  if jsonb_typeof(p_payment -> 'freight') is distinct from 'string'
    or coalesce(p_payment ->> 'freight', '') !~ '^[0-9]{1,10}(\.[0-9]{1,2})?$'
    or jsonb_typeof(p_payment -> 'discount') is distinct from 'string'
    or coalesce(p_payment ->> 'discount', '') !~ '^[0-9]{1,10}(\.[0-9]{1,2})?$'
    or jsonb_typeof(p_payment -> 'extra') is distinct from 'string'
    or coalesce(p_payment ->> 'extra', '') !~ '^[0-9]{1,10}(\.[0-9]{1,2})?$' then
    raise exception 'Informe valores válidos para frete, desconto e acréscimos.';
  end if;
  v_freight := (p_payment ->> 'freight')::numeric;
  v_discount := (p_payment ->> 'discount')::numeric;
  v_extra := (p_payment ->> 'extra')::numeric;
  v_total := round(v_subtotal, 2) + v_freight - v_discount + v_extra;
  if v_total <= 0 or v_total > 9999999999.99 then raise exception 'O total da compra deve ser positivo e estar dentro do limite financeiro.'; end if;
  v_mode := p_payment ->> 'mode';
  v_method := trim(coalesce(p_payment ->> 'method', ''));
  if v_mode is null or v_mode not in ('cash', 'installments') or char_length(v_method) not between 1 and 60
    or (v_mode = 'installments' and v_method <> 'Boleto')
    or jsonb_typeof(p_payment -> 'installments') is distinct from 'array'
    or jsonb_array_length(p_payment -> 'installments') not between 1 and 60
    or (v_mode = 'cash' and jsonb_array_length(p_payment -> 'installments') <> 1) then
    raise exception 'Confira a forma de pagamento e as parcelas.';
  end if;
  if v_mode = 'cash' then
    if coalesce(p_payment ->> 'paid_on', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Informe a data de pagamento.'; end if;
    v_paid_on := (p_payment ->> 'paid_on')::date;
    if v_paid_on not between date '1900-01-01' and date '9999-12-31' then raise exception 'Data de pagamento inválida.'; end if;
  end if;
  for v_part in select value from jsonb_array_elements(p_payment -> 'installments') loop
    if jsonb_typeof(v_part -> 'amount') is distinct from 'string'
      or coalesce(v_part ->> 'amount', '') !~ '^[0-9]{1,10}(\.[0-9]{1,2})?$'
      or coalesce(v_part ->> 'due_date', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      raise exception 'Confira os valores e vencimentos das parcelas.';
    end if;
    v_part_amount := (v_part ->> 'amount')::numeric;
    v_due_date := (v_part ->> 'due_date')::date;
    if v_part_amount <= 0 or v_due_date not between date '1900-01-01' and date '9999-12-31'
      or (v_mode = 'cash' and v_due_date <> v_paid_on) then
      raise exception 'Confira os valores e vencimentos das parcelas.';
    end if;
    v_parts_total := v_parts_total + v_part_amount;
  end loop;
  if v_parts_total <> v_total then raise exception 'A soma das parcelas deve ser igual ao total da compra.'; end if;

  v_result := public.confirm_purchase_receipt_internal(p_request_id, 'manual', p_receipt ->> 'p_access_key',
    p_receipt ->> 'p_supplier_name', p_receipt ->> 'p_supplier_document', p_receipt ->> 'p_invoice_number',
    p_receipt ->> 'p_invoice_series', (p_receipt ->> 'p_issue_date')::date, p_receipt -> 'p_items');
  if (v_result ->> 'already_created')::boolean then raise exception 'O identificador já foi utilizado para outra compra.'; end if;
  select * into strict v_receipt from public.purchase_receipts where id = (v_result ->> 'receipt_id')::uuid for update;
  for v_part in select value from jsonb_array_elements(p_payment -> 'installments') loop
    v_index := v_index + 1;
    v_part_amount := (v_part ->> 'amount')::numeric;
    v_due_date := (v_part ->> 'due_date')::date;
    v_entry_id := public.finance_create_entry(gen_random_uuid(), jsonb_build_object(
      'direction', 'payable', 'description', 'Compra ' || v_receipt.invoice_number || '/' || v_receipt.invoice_series
        || ' - parcela ' || v_index || '/' || jsonb_array_length(p_payment -> 'installments'),
      'amount', v_part_amount, 'competence', coalesce(v_receipt.issue_date, current_date), 'due_date', v_due_date,
      'supplier_id', v_receipt.supplier_id, 'payment_method', v_method));
    update public.finance_entries set source_type = 'purchase', source_id = v_receipt.id, purchase_installment = v_index
      where id = v_entry_id;
    if v_mode = 'cash' then
      perform public.finance_settle_internal(gen_random_uuid(), v_entry_id, v_part_amount, v_paid_on, v_method, null);
    end if;
  end loop;
  update public.purchase_manual_requests set receipt_id = v_receipt.id where request_id = p_request_id;
  return v_result;
end;
$$;
revoke all on function public.confirm_manual_purchase(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.confirm_manual_purchase(uuid, jsonb, jsonb) to authenticated;

notify pgrst, 'reload schema';
commit;
