-- Apply after purchase_manual_finance and the supplier return migrations.
create or replace function public.confirm_manual_purchase(p_request_id uuid, p_receipt jsonb, p_payment jsonb)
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
  v_credit numeric := coalesce((p_payment->>'supplier_credit')::numeric,0);
  v_supplier uuid;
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
  if v_credit<0 or v_credit>9999999999.99 or v_credit<>round(v_credit,2) then raise exception 'Crédito inválido.'; end if;
  if v_credit>0 then
    select id into strict v_supplier from public.suppliers where tax_id=p_receipt->>'p_supplier_document' and is_active for update;
    if v_credit>(select coalesce(sum(amount),0) from public.supplier_credit_moves where supplier_id=v_supplier)
      then raise exception 'Crédito insuficiente. Atualize o saldo do fornecedor.'; end if;
  end if;
  v_total := round(v_subtotal, 2) + v_freight - v_discount + v_extra - v_credit;
  if v_total < 0 or (v_total=0 and v_credit=0) or v_total > 9999999999.99 then raise exception 'Confira o total da compra e o crédito utilizado.'; end if;
  v_mode := p_payment ->> 'mode';
  v_method := trim(coalesce(p_payment ->> 'method', ''));
  if v_total=0 then
    if v_mode is distinct from 'credit' or p_payment->'installments' is distinct from '[]'::jsonb then
      raise exception 'Não gere parcelas para uma nota integralmente compensada.';
    end if;
  elsif v_mode is null or v_mode not in ('cash', 'installments') or char_length(v_method) not between 1 and 60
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
  if v_credit>0 then
    insert into public.supplier_credit_moves(supplier_id,purchase_id,kind,amount,notes)
      values(v_receipt.supplier_id,v_receipt.id,'use',-v_credit,'Nota '||v_receipt.invoice_number||'/'||v_receipt.invoice_series);
  end if;
  update public.purchase_manual_requests set receipt_id = v_receipt.id where request_id = p_request_id;
  return v_result;
end;
$$;

create or replace function public.finance_create_purchase_payable(p_request_id uuid, p_receipt_id uuid, p_data jsonb, p_reviewed boolean)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_receipt public.purchase_receipts%rowtype;
  v_existing public.finance_entries%rowtype;
  v_payload jsonb;
  v_id uuid;
begin
  if not public.finance_can_access() then raise exception 'Seu perfil não pode registrar contas a pagar.'; end if;
  if p_request_id is null or p_receipt_id is null or p_reviewed is distinct from true
    or jsonb_typeof(p_data) is distinct from 'object' then
    raise exception 'Confirme a revisão da compra, do valor e do vencimento.';
  end if;
  select * into v_receipt from public.purchase_receipts where id = p_receipt_id for update;
  if not found then raise exception 'Entrada de compra não encontrada.'; end if;
  if exists(select 1 from public.purchase_manual_requests where receipt_id=p_receipt_id and payment_payload->>'mode'='credit')
    then raise exception 'Nota integralmente compensada por crédito.'; end if;
  v_payload := p_data || jsonb_build_object('direction', 'payable', 'supplier_id', v_receipt.supplier_id, 'customer_id', null);
  select * into v_existing from public.finance_entries where request_id = p_request_id;
  if found then
    if v_existing.source_type <> 'purchase' or v_existing.source_id is distinct from p_receipt_id
      or v_existing.created_by <> auth.uid() or v_existing.request_payload <> v_payload then
      raise exception 'O identificador já foi utilizado para outra operação.';
    end if;
    return v_existing.id;
  end if;
  if exists (select 1 from public.finance_entries
    where source_type = 'purchase' and source_id = p_receipt_id and cancelled_at is null) then
    raise exception 'Esta compra já possui uma conta a pagar ativa; consulte o lançamento existente.';
  end if;
  v_id := public.finance_create_entry(gen_random_uuid(), v_payload);
  update public.finance_entries set request_id = p_request_id, source_type = 'purchase', source_id = p_receipt_id where id = v_id;
  return v_id;
end;
$$;
