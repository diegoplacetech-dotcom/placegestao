-- Draft: not ready to apply; requires integration and production-safety review.
create table public.finance_entry_edits (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  entry_id uuid not null references public.finance_entries(id) on delete restrict,
  request_payload jsonb not null,
  reason text not null check (char_length(trim(reason)) between 1 and 500),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);
alter table public.finance_entry_edits enable row level security;
create policy "Finance users read edits" on public.finance_entry_edits for select to authenticated using (public.finance_can_access());
revoke all on public.finance_entry_edits from public, anon, authenticated;
grant select on public.finance_entry_edits to authenticated;

create function public.finance_edit_entry(p_request_id uuid, p_entry_id uuid, p_data jsonb, p_reason text)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_entry public.finance_entries%rowtype;
  v_existing public.finance_entry_edits%rowtype;
  v_amount numeric;
  v_customer_id uuid;
  v_supplier_id uuid;
  v_category_id uuid;
  v_bank_id uuid;
  v_expense_kind text;
  v_id uuid;
begin
  if not public.finance_can_access() then raise exception 'Seu perfil não pode editar lançamentos.'; end if;
  if p_request_id is null or p_entry_id is null or jsonb_typeof(p_data) is distinct from 'object'
    or char_length(trim(coalesce(p_reason, ''))) not between 1 and 500 then
    raise exception 'Informe o lançamento, os dados e o motivo da edição.';
  end if;
  select * into v_entry from public.finance_entries where id = p_entry_id for update;
  if not found then raise exception 'Lançamento financeiro não encontrado.'; end if;
  select * into v_existing from public.finance_entry_edits where request_id = p_request_id;
  if found then
    if v_existing.entry_id <> p_entry_id or v_existing.request_payload <> p_data
      or v_existing.reason <> trim(p_reason) or v_existing.created_by <> auth.uid() then
      raise exception 'O identificador da edição já foi utilizado para outra operação.';
    end if;
    return v_existing.id;
  end if;
  if v_entry.cancelled_at is not null then raise exception 'Não é possível editar um lançamento cancelado.'; end if;
  v_amount := nullif(p_data ->> 'amount', '')::numeric;
  v_customer_id := nullif(p_data ->> 'customer_id', '')::uuid;
  v_supplier_id := nullif(p_data ->> 'supplier_id', '')::uuid;
  v_category_id := nullif(p_data ->> 'category_id', '')::uuid;
  v_bank_id := nullif(p_data ->> 'bank_account_id', '')::uuid;
  v_expense_kind := nullif(p_data ->> 'expense_kind', '');
  if char_length(trim(coalesce(p_data ->> 'description', ''))) not between 1 and 240
    or v_amount is null or v_amount <= 0 or v_amount = 'NaN'::numeric or v_amount <> round(v_amount, 2)
    or nullif(p_data ->> 'competence', '') is null or nullif(p_data ->> 'due_date', '') is null
    or char_length(coalesce(p_data ->> 'notes', '')) > 4000
    or char_length(coalesce(p_data ->> 'payment_method', '')) > 60
    or (v_customer_id is not null and v_supplier_id is not null)
    or (v_expense_kind is not null and (v_entry.direction <> 'payable' or v_expense_kind not in ('fixed', 'variable'))) then
    raise exception 'Confira descrição, valor, datas, classificação e demais campos.';
  end if;
  if v_entry.source_type <> 'manual' and (v_customer_id is distinct from v_entry.customer_id or v_supplier_id is distinct from v_entry.supplier_id) then
    raise exception 'Não é possível alterar o cliente ou fornecedor de um lançamento vinculado.';
  end if;
  if v_customer_id is distinct from v_entry.customer_id and v_customer_id is not null
    and not exists (select 1 from public.customers where id = v_customer_id and is_active) then
    raise exception 'Cliente não encontrado ou inativo.';
  end if;
  if v_supplier_id is distinct from v_entry.supplier_id and v_supplier_id is not null
    and not exists (select 1 from public.suppliers where id = v_supplier_id and is_active) then
    raise exception 'Fornecedor não encontrado ou inativo.';
  end if;
  if v_category_id is distinct from v_entry.category_id and v_category_id is not null
    and not exists (select 1 from public.finance_categories where id = v_category_id and direction = v_entry.direction and is_active) then
    raise exception 'Categoria incompatível, inexistente ou inativa.';
  end if;
  if v_bank_id is distinct from v_entry.bank_account_id and v_bank_id is not null
    and not exists (select 1 from public.finance_bank_accounts where id = v_bank_id and is_active) then
    raise exception 'Conta bancária não encontrada ou inativa.';
  end if;
  if v_amount <> v_entry.amount then
    perform public.finance_adjust_amount(gen_random_uuid(), p_entry_id, v_amount, p_reason);
  end if;
  update public.finance_entries set
    description = trim(p_data ->> 'description'),
    competence = (p_data ->> 'competence')::date,
    due_date = (p_data ->> 'due_date')::date,
    customer_id = v_customer_id, supplier_id = v_supplier_id, category_id = v_category_id,
    bank_account_id = v_bank_id, expense_kind = v_expense_kind,
    payment_method = nullif(trim(p_data ->> 'payment_method'), ''), notes = coalesce(p_data ->> 'notes', '')
  where id = p_entry_id;
  insert into public.finance_entry_edits (request_id, entry_id, request_payload, reason, created_by)
  values (p_request_id, p_entry_id, p_data, trim(p_reason), auth.uid()) returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.finance_edit_entry(uuid, uuid, jsonb, text) from public, anon;
grant execute on function public.finance_edit_entry(uuid, uuid, jsonb, text) to authenticated;
