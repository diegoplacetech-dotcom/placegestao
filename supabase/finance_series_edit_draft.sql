-- Draft: not ready to apply; requires integration and production-safety review.
create table public.finance_series_edits (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  series_id uuid not null references public.finance_series(id) on delete restrict,
  from_entry_id uuid not null references public.finance_entries(id) on delete restrict,
  changes jsonb not null,
  reason text not null check (char_length(trim(reason)) between 1 and 500),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);
alter table public.finance_series_edits enable row level security;
create policy "Finance users read series edits" on public.finance_series_edits for select to authenticated using (public.finance_can_access());
revoke all on public.finance_series_edits from public, anon, authenticated;
grant select on public.finance_series_edits to authenticated;

create function public.finance_edit_series(
  p_request_id uuid, p_series_id uuid, p_from_entry_id uuid, p_changes jsonb, p_reason text
)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_series public.finance_series%rowtype;
  v_existing public.finance_series_edits%rowtype;
  v_entry public.finance_entries%rowtype;
  v_index integer;
  v_template jsonb;
  v_customer_id uuid;
  v_supplier_id uuid;
  v_category_id uuid;
  v_bank_id uuid;
  v_due date;
  v_competence date;
  v_payload jsonb;
  v_id uuid;
begin
  if not public.finance_can_access() then raise exception 'Seu perfil não pode editar séries financeiras.'; end if;
  if p_request_id is null or p_series_id is null or p_from_entry_id is null
    or jsonb_typeof(p_changes) is distinct from 'object' or p_changes = '{}'::jsonb
    or char_length(trim(coalesce(p_reason, ''))) not between 1 and 500
    or exists (select 1 from jsonb_object_keys(p_changes) k
      where k not in ('description', 'amount', 'customer_id', 'supplier_id', 'category_id',
        'bank_account_id', 'expense_kind', 'payment_method', 'notes', 'due_date', 'competence')) then
    raise exception 'Informe os campos e o motivo da edição da série.';
  end if;
  select * into v_series from public.finance_series where id = p_series_id for update;
  if not found then raise exception 'Série financeira não encontrada.'; end if;
  select * into v_existing from public.finance_series_edits where request_id = p_request_id;
  if found then
    if v_existing.series_id <> p_series_id or v_existing.from_entry_id <> p_from_entry_id
      or v_existing.changes <> p_changes or v_existing.reason <> trim(p_reason) or v_existing.created_by <> auth.uid() then
      raise exception 'O identificador da edição já foi utilizado para outra operação.';
    end if;
    return v_existing.id;
  end if;
  select occurrence_index into v_index from public.finance_entries where id = p_from_entry_id and series_id = p_series_id;
  if not found then raise exception 'Ocorrência não encontrada na série.'; end if;
  v_template := v_series.template || (p_changes - 'amount' - 'due_date' - 'competence');
  if p_changes ? 'due_date' then
    v_due := nullif(p_changes ->> 'due_date', '')::date;
    if v_due is null or v_due < v_series.start_date then
      raise exception 'Informe um vencimento igual ou posterior à data inicial da série.';
    end if;
  end if;
  if p_changes ? 'competence' then
    v_competence := nullif(p_changes ->> 'competence', '')::date;
    if v_competence is null then raise exception 'Informe uma competência válida.'; end if;
  end if;
  v_customer_id := nullif(v_template ->> 'customer_id', '')::uuid;
  v_supplier_id := nullif(v_template ->> 'supplier_id', '')::uuid;
  v_category_id := nullif(v_template ->> 'category_id', '')::uuid;
  v_bank_id := nullif(v_template ->> 'bank_account_id', '')::uuid;
  if char_length(trim(coalesce(v_template ->> 'description', ''))) not between 1 and 240
    or char_length(coalesce(v_template ->> 'notes', '')) > 4000
    or char_length(coalesce(v_template ->> 'payment_method', '')) > 60
    or (v_customer_id is not null and v_supplier_id is not null)
    or (nullif(v_template ->> 'expense_kind', '') is not null and
      (v_template ->> 'direction' <> 'payable' or v_template ->> 'expense_kind' not in ('fixed', 'variable'))) then
    raise exception 'Confira descrição, classificação e demais campos da série.';
  end if;
  if p_changes ? 'customer_id' and v_customer_id is not null
    and not exists (select 1 from public.customers where id = v_customer_id and is_active) then
    raise exception 'Cliente não encontrado ou inativo.';
  end if;
  if p_changes ? 'supplier_id' and v_supplier_id is not null
    and not exists (select 1 from public.suppliers where id = v_supplier_id and is_active) then
    raise exception 'Fornecedor não encontrado ou inativo.';
  end if;
  if p_changes ? 'category_id' and v_category_id is not null
    and not exists (select 1 from public.finance_categories where id = v_category_id and direction = v_template ->> 'direction' and is_active) then
    raise exception 'Categoria incompatível, inexistente ou inativa.';
  end if;
  if p_changes ? 'bank_account_id' and v_bank_id is not null
    and not exists (select 1 from public.finance_bank_accounts where id = v_bank_id and is_active) then
    raise exception 'Conta bancária não encontrada ou inativa.';
  end if;
  if p_changes - 'amount' <> '{}'::jsonb then
    for v_entry in select * from public.finance_entries
      where series_id = p_series_id and occurrence_index >= v_index
      order by occurrence_index for update
    loop
      if v_entry.cancelled_at is null and v_entry.settled_amount < v_entry.amount then
        v_payload := to_jsonb(v_entry) || (p_changes - 'amount' - 'due_date' - 'competence');
        if v_due is not null then
          v_payload := v_payload || jsonb_build_object('due_date', public.finance_occurrence_date(v_due, v_series.frequency, v_entry.occurrence_index - v_index));
        end if;
        if v_competence is not null then
          v_payload := v_payload || jsonb_build_object('competence', public.finance_occurrence_date(v_competence, v_series.frequency, v_entry.occurrence_index - v_index));
        end if;
        perform public.finance_edit_entry(gen_random_uuid(), v_entry.id, v_payload, p_reason);
      end if;
    end loop;
    update public.finance_series set template = v_template,
      due_anchor_date = coalesce(v_due, due_anchor_date),
      due_anchor_index = case when v_due is not null then v_index else due_anchor_index end,
      competence_anchor_date = coalesce(v_competence, competence_anchor_date),
      competence_anchor_index = case when v_competence is not null then v_index else competence_anchor_index end
      where id = p_series_id;
  end if;
  if p_changes ? 'amount' then
    perform public.finance_adjust_series_amount(gen_random_uuid(), p_series_id, p_from_entry_id, (p_changes ->> 'amount')::numeric, p_reason);
  end if;
  insert into public.finance_series_edits (request_id, series_id, from_entry_id, changes, reason, created_by)
  values (p_request_id, p_series_id, p_from_entry_id, p_changes, trim(p_reason), auth.uid()) returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.finance_edit_series(uuid, uuid, uuid, jsonb, text) from public, anon;
grant execute on function public.finance_edit_series(uuid, uuid, uuid, jsonb, text) to authenticated;
