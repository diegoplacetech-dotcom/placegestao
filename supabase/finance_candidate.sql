-- CANDIDATA PARA HOMOLOGACAO. NAO APLICAR EM PRODUCAO.
-- Gerada a partir dos rascunhos financeiros; todos devem ser executados em uma transacao.
begin;
-- Draft: not ready to apply; legacy integrations and the user interface are incomplete.
create function public.finance_can_access()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select auth.uid() is not null and coalesce(public.current_work_order_role(), '') in ('admin', 'manager', 'finance')
$$;

create function public.finance_can_adjust()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select auth.uid() is not null and coalesce(public.current_work_order_role(), '') in ('admin', 'finance')
$$;

revoke all on function public.finance_can_access(), public.finance_can_adjust() from public, anon;
grant execute on function public.finance_can_access(), public.finance_can_adjust() to authenticated;

create table public.finance_categories (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 1 and 120),
  direction text not null check (direction in ('payable', 'receivable')),
  is_active boolean not null default true,
  unique (direction, name)
);

create table public.finance_bank_accounts (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (char_length(trim(name)) between 1 and 120),
  is_active boolean not null default true
);

create table public.finance_cost_centers (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (char_length(trim(name)) between 1 and 120),
  is_active boolean not null default true
);

create table public.finance_entries (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  request_payload jsonb not null default '{}'::jsonb,
  direction text not null check (direction in ('payable', 'receivable')),
  description text not null check (char_length(trim(description)) between 1 and 240),
  original_amount numeric(12,2) not null check (original_amount > 0 and original_amount <> 'NaN'::numeric),
  amount numeric(12,2) not null check (amount > 0 and amount <> 'NaN'::numeric),
  settled_amount numeric(12,2) not null default 0 check (settled_amount <> 'NaN'::numeric and settled_amount >= 0 and settled_amount <= amount),
  competence date not null check (competence between date '1900-01-01' and date '9999-12-31'),
  due_date date not null check (due_date between date '1900-01-01' and date '9999-12-31'),
  customer_id uuid references public.customers(id) on delete restrict,
  supplier_id uuid references public.suppliers(id) on delete restrict,
  category_id uuid references public.finance_categories(id) on delete restrict,
  bank_account_id uuid references public.finance_bank_accounts(id) on delete restrict,
  expense_kind text check (expense_kind in ('fixed', 'variable')),
  payment_method text,
  notes text not null default '' check (char_length(notes) <= 4000),
  source_type text not null default 'manual' check (source_type in ('manual', 'purchase', 'sale_payment', 'sale_receivable', 'work_order_payment')),
  source_id uuid,
  cancelled_at timestamptz,
  cancelled_by uuid references auth.users(id),
  cancellation_reason text,
  cancellation_request_id uuid unique,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  check (not (customer_id is not null and supplier_id is not null)),
  check (direction = 'payable' or expense_kind is null),
  check ((source_type = 'manual' and source_id is null) or (source_type <> 'manual' and source_id is not null)),
  check ((cancelled_at is null and cancelled_by is null and cancellation_reason is null and cancellation_request_id is null)
    or (cancelled_at is not null and cancelled_by is not null and cancellation_request_id is not null and cancellation_reason is not null and char_length(trim(cancellation_reason)) between 1 and 500 and settled_amount = 0))
);

create unique index finance_entries_source_unique on public.finance_entries (source_type, source_id)
  where source_id is not null and source_type <> 'purchase';
create unique index finance_entries_active_purchase_unique on public.finance_entries (source_id)
  where source_type = 'purchase' and cancelled_at is null;
create index finance_entries_due_date_idx on public.finance_entries (direction, due_date, id);

create table public.finance_settlements (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  entry_id uuid not null references public.finance_entries(id) on delete restrict,
  amount numeric(12,2) not null check (amount > 0 and amount <> 'NaN'::numeric),
  settled_on date not null check (settled_on between date '1900-01-01' and date '9999-12-31'),
  payment_method text not null check (char_length(trim(payment_method)) between 1 and 60),
  bank_account_id uuid references public.finance_bank_accounts(id) on delete restrict,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);

create table public.finance_reversals (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  settlement_id uuid not null unique references public.finance_settlements(id) on delete restrict,
  reason text not null check (char_length(trim(reason)) between 1 and 500),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);

create table public.finance_adjustments (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  entry_id uuid not null references public.finance_entries(id) on delete restrict,
  previous_amount numeric(12,2) not null,
  new_amount numeric(12,2) not null,
  reason text not null check (char_length(trim(reason)) between 1 and 500),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);

create table public.finance_entry_history (
  id bigint generated always as identity primary key,
  entry_id uuid not null references public.finance_entries(id) on delete restrict,
  actor_id uuid references auth.users(id) on delete restrict,
  event text not null check (event in ('insert', 'update')),
  previous_data jsonb,
  new_data jsonb not null,
  created_at timestamptz not null default now()
);

create table public.finance_allocations (
  entry_id uuid not null references public.finance_entries(id) on delete restrict,
  cost_center_id uuid not null references public.finance_cost_centers(id) on delete restrict,
  basis_points integer not null check (basis_points between 1 and 10000),
  primary key (entry_id, cost_center_id)
);

create table public.finance_allocation_history (
  id bigint generated always as identity primary key,
  request_id uuid not null unique,
  entry_id uuid not null references public.finance_entries(id) on delete restrict,
  request_payload jsonb not null,
  previous_data jsonb not null,
  new_data jsonb not null,
  reason text not null check (char_length(trim(reason)) between 1 and 500),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);

alter table public.finance_categories enable row level security;
alter table public.finance_bank_accounts enable row level security;
alter table public.finance_cost_centers enable row level security;
alter table public.finance_entries enable row level security;
alter table public.finance_settlements enable row level security;
alter table public.finance_reversals enable row level security;
alter table public.finance_adjustments enable row level security;
alter table public.finance_entry_history enable row level security;
alter table public.finance_allocations enable row level security;
alter table public.finance_allocation_history enable row level security;

create policy "Finance users read categories" on public.finance_categories for select to authenticated using (public.finance_can_access());
create policy "Finance users read bank accounts" on public.finance_bank_accounts for select to authenticated using (public.finance_can_access());
create policy "Finance users read cost centers" on public.finance_cost_centers for select to authenticated using (public.finance_can_access());
create policy "Finance users read entries" on public.finance_entries for select to authenticated using (public.finance_can_access());
create policy "Finance users read settlements" on public.finance_settlements for select to authenticated using (public.finance_can_access());
create policy "Finance users read reversals" on public.finance_reversals for select to authenticated using (public.finance_can_access());
create policy "Finance users read adjustments" on public.finance_adjustments for select to authenticated using (public.finance_can_access());
create policy "Finance users read entry history" on public.finance_entry_history for select to authenticated using (public.finance_can_access());
create policy "Finance users read allocations" on public.finance_allocations for select to authenticated using (public.finance_can_access());
create policy "Finance users read allocation history" on public.finance_allocation_history for select to authenticated using (public.finance_can_access());

revoke all on public.finance_categories, public.finance_bank_accounts, public.finance_cost_centers,
  public.finance_entries, public.finance_settlements, public.finance_reversals, public.finance_adjustments, public.finance_entry_history,
  public.finance_allocations, public.finance_allocation_history
  from public, anon, authenticated;
grant select on public.finance_categories, public.finance_bank_accounts, public.finance_cost_centers,
  public.finance_entries, public.finance_settlements, public.finance_reversals, public.finance_adjustments, public.finance_entry_history,
  public.finance_allocations, public.finance_allocation_history to authenticated;

create function public.finance_save_dictionary(
  p_kind text, p_id uuid, p_name text, p_direction text, p_active boolean
)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
begin
  if not public.finance_can_access() then raise exception 'Seu perfil não pode alterar cadastros financeiros.'; end if;
  if p_id is null or p_active is null or char_length(trim(coalesce(p_name, ''))) not between 1 and 120 then
    raise exception 'Informe identificador, nome e situação válidos.';
  end if;
  if p_kind = 'category' then
    if p_direction is null or p_direction not in ('payable', 'receivable') then raise exception 'Informe o tipo da categoria.'; end if;
    insert into public.finance_categories (id, name, direction, is_active)
      values (p_id, trim(p_name), p_direction, p_active)
      on conflict (id) do update set name = excluded.name, is_active = excluded.is_active
        where public.finance_categories.direction = excluded.direction;
    if not found then raise exception 'O tipo de uma categoria existente não pode ser alterado.'; end if;
  elsif p_kind = 'bank_account' then
    insert into public.finance_bank_accounts (id, name, is_active) values (p_id, trim(p_name), p_active)
      on conflict (id) do update set name = excluded.name, is_active = excluded.is_active;
  elsif p_kind = 'cost_center' then
    insert into public.finance_cost_centers (id, name, is_active) values (p_id, trim(p_name), p_active)
      on conflict (id) do update set name = excluded.name, is_active = excluded.is_active;
  else
    raise exception 'Cadastro financeiro desconhecido.';
  end if;
  return p_id;
end;
$$;

create function public.finance_set_allocations(p_request_id uuid, p_entry_id uuid, p_allocations jsonb, p_reason text)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_entry public.finance_entries%rowtype;
  v_existing public.finance_allocation_history%rowtype;
  v_previous jsonb;
  v_new jsonb;
begin
  if not public.finance_can_adjust() then raise exception 'Somente administradores e financeiro podem alterar rateios.'; end if;
  if p_request_id is null or p_entry_id is null or jsonb_typeof(p_allocations) is distinct from 'array'
    or jsonb_array_length(p_allocations) not between 1 and 25
    or char_length(trim(coalesce(p_reason, ''))) not between 1 and 500 then
    raise exception 'Informe lançamento, rateio e motivo válidos.';
  end if;
  select * into v_entry from public.finance_entries where id = p_entry_id for update;
  select * into v_existing from public.finance_allocation_history where request_id = p_request_id;
  if found then
    if v_existing.entry_id <> p_entry_id or v_existing.request_payload <> p_allocations
      or v_existing.reason <> trim(p_reason) or v_existing.created_by <> auth.uid() then
      raise exception 'O identificador do rateio já foi utilizado para outra operação.';
    end if;
    return;
  end if;
  if v_entry.id is null or v_entry.direction <> 'payable' or v_entry.cancelled_at is not null then
    raise exception 'O rateio exige um lançamento a pagar ativo.';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_allocations) a
    where jsonb_typeof(a) is distinct from 'object'
      or jsonb_typeof(a -> 'cost_center_id') is distinct from 'string'
      or coalesce(a ->> 'cost_center_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or jsonb_typeof(a -> 'basis_points') is distinct from 'number'
      or coalesce(a ->> 'basis_points', '') !~ '^[0-9]{1,5}$'
  ) then raise exception 'Informe centros e percentuais de rateio válidos.'; end if;
  if (select count(distinct (a ->> 'cost_center_id')::uuid) from jsonb_array_elements(p_allocations) a) <> jsonb_array_length(p_allocations)
    or (select sum((a ->> 'basis_points')::integer) from jsonb_array_elements(p_allocations) a) <> 10000
    or exists (
      select 1 from jsonb_array_elements(p_allocations) a
      left join public.finance_cost_centers c on c.id = (a ->> 'cost_center_id')::uuid
      where c.id is null or not c.is_active or (a ->> 'basis_points')::integer < 1
    ) then raise exception 'Use centros ativos distintos e um rateio que some 100%%.'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('cost_center_id', cost_center_id, 'basis_points', basis_points) order by cost_center_id), '[]'::jsonb)
    into v_previous from public.finance_allocations where entry_id = p_entry_id;
  delete from public.finance_allocations where entry_id = p_entry_id;
  insert into public.finance_allocations (entry_id, cost_center_id, basis_points)
    select p_entry_id, (a ->> 'cost_center_id')::uuid, (a ->> 'basis_points')::integer
    from jsonb_array_elements(p_allocations) a;
  select coalesce(jsonb_agg(jsonb_build_object('cost_center_id', cost_center_id, 'basis_points', basis_points) order by cost_center_id), '[]'::jsonb)
    into v_new from public.finance_allocations where entry_id = p_entry_id;
  insert into public.finance_allocation_history (request_id, entry_id, request_payload, previous_data, new_data, reason, created_by)
    values (p_request_id, p_entry_id, p_allocations, v_previous, v_new, trim(p_reason), auth.uid());
end;
$$;

revoke all on function public.finance_save_dictionary(text, uuid, text, text, boolean),
  public.finance_set_allocations(uuid, uuid, jsonb, text) from public, anon;
grant execute on function public.finance_save_dictionary(text, uuid, text, text, boolean),
  public.finance_set_allocations(uuid, uuid, jsonb, text) to authenticated;

create function public.finance_record_history()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  insert into public.finance_entry_history (entry_id, actor_id, event, previous_data, new_data)
  values (new.id, auth.uid(), lower(tg_op), case when tg_op = 'UPDATE' then to_jsonb(old) else null end, to_jsonb(new));
  return new;
end;
$$;
revoke all on function public.finance_record_history() from public, anon, authenticated;
create trigger finance_entries_record_history
  after insert or update on public.finance_entries
  for each row execute function public.finance_record_history();

create function public.finance_create_entry(p_request_id uuid, p_data jsonb)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_existing public.finance_entries%rowtype;
  v_id uuid;
  v_direction text;
  v_amount numeric;
  v_customer_id uuid;
  v_supplier_id uuid;
  v_category_id uuid;
  v_account_id uuid;
begin
  if not public.finance_can_access() then raise exception 'Seu perfil não pode cadastrar lançamentos.'; end if;
  if p_request_id is null or jsonb_typeof(p_data) is distinct from 'object' then
    raise exception 'Informe o identificador e os dados do lançamento.';
  end if;
  select * into v_existing from public.finance_entries where request_id = p_request_id;
  if found then
    if v_existing.created_by <> auth.uid() or v_existing.request_payload <> p_data or v_existing.source_type <> 'manual' then
      raise exception 'O identificador do lançamento já foi utilizado para outra operação.';
    end if;
    return v_existing.id;
  end if;
  v_direction := p_data ->> 'direction';
  v_amount := (p_data ->> 'amount')::numeric;
  v_customer_id := nullif(p_data ->> 'customer_id', '')::uuid;
  v_supplier_id := nullif(p_data ->> 'supplier_id', '')::uuid;
  v_category_id := nullif(p_data ->> 'category_id', '')::uuid;
  v_account_id := nullif(p_data ->> 'bank_account_id', '')::uuid;
  if v_direction is null or v_direction not in ('payable', 'receivable')
    or char_length(trim(coalesce(p_data ->> 'description', ''))) not between 1 and 240
    or v_amount is null or v_amount <= 0 or v_amount = 'NaN'::numeric or v_amount <> round(v_amount, 2)
    or nullif(p_data ->> 'competence', '') is null or nullif(p_data ->> 'due_date', '') is null then
    raise exception 'Informe tipo, descrição, valor, competência e vencimento válidos.';
  end if;
  if v_customer_id is not null and v_supplier_id is not null then
    raise exception 'Selecione um cliente ou um fornecedor, não ambos.';
  end if;
  if v_customer_id is not null and not exists (select 1 from public.customers where id = v_customer_id and is_active) then
    raise exception 'Cliente não encontrado ou inativo.';
  end if;
  if v_supplier_id is not null and not exists (select 1 from public.suppliers where id = v_supplier_id and is_active) then
    raise exception 'Fornecedor não encontrado ou inativo.';
  end if;
  if v_category_id is not null and not exists (
    select 1 from public.finance_categories where id = v_category_id and direction = v_direction and is_active
  ) then raise exception 'Categoria incompatível, inexistente ou inativa.'; end if;
  if v_account_id is not null and not exists (select 1 from public.finance_bank_accounts where id = v_account_id and is_active) then
    raise exception 'Conta bancária não encontrada ou inativa.';
  end if;
  insert into public.finance_entries (
    request_id, request_payload, direction, description, original_amount, amount, competence, due_date,
    customer_id, supplier_id, category_id, bank_account_id, expense_kind, payment_method, notes, created_by
  ) values (
    p_request_id, p_data, v_direction, trim(p_data ->> 'description'), v_amount, v_amount,
    (p_data ->> 'competence')::date, (p_data ->> 'due_date')::date,
    v_customer_id, v_supplier_id, v_category_id, v_account_id, nullif(p_data ->> 'expense_kind', ''),
    nullif(trim(p_data ->> 'payment_method'), ''), coalesce(p_data ->> 'notes', ''), auth.uid()
  ) on conflict (request_id) do nothing returning id into v_id;
  if v_id is null then
    select * into v_existing from public.finance_entries where request_id = p_request_id;
    if not found or v_existing.created_by <> auth.uid() or v_existing.request_payload <> p_data or v_existing.source_type <> 'manual' then
      raise exception 'O identificador do lançamento já foi utilizado para outra operação.';
    end if;
    return v_existing.id;
  end if;
  return v_id;
end;
$$;

create function public.finance_cancel_entry(p_request_id uuid, p_entry_id uuid, p_reason text)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_entry public.finance_entries%rowtype;
begin
  if not public.finance_can_access() then raise exception 'Seu perfil não pode cancelar lançamentos.'; end if;
  if p_request_id is null or p_entry_id is null or char_length(trim(coalesce(p_reason, ''))) not between 1 and 500 then
    raise exception 'Informe identificador e motivo do cancelamento.';
  end if;
  select * into v_entry from public.finance_entries where id = p_entry_id for update;
  if not found then raise exception 'Lançamento financeiro não encontrado.'; end if;
  if v_entry.cancelled_at is not null then
    if v_entry.cancellation_request_id = p_request_id and v_entry.cancelled_by = auth.uid()
      and v_entry.cancellation_reason = trim(p_reason) then return; end if;
    raise exception 'Este lançamento já foi cancelado.';
  end if;
  if v_entry.source_type not in ('manual', 'purchase') then
    raise exception 'Lançamentos vinculados a vendas ou ordens de serviço não podem ser cancelados pelo financeiro.';
  end if;
  if v_entry.settled_amount <> 0 then raise exception 'Estorne todas as baixas antes de cancelar o lançamento.'; end if;
  update public.finance_entries set cancelled_at = now(), cancelled_by = auth.uid(),
    cancellation_reason = trim(p_reason), cancellation_request_id = p_request_id where id = p_entry_id;
end;
$$;

create function public.finance_settle_internal(
  p_request_id uuid, p_entry_id uuid, p_amount numeric, p_settled_on date,
  p_payment_method text, p_bank_account_id uuid
)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_entry public.finance_entries%rowtype;
  v_existing public.finance_settlements%rowtype;
  v_id uuid;
begin
  if p_request_id is null or p_entry_id is null or p_amount is null or p_amount <= 0 or p_amount = 'NaN'::numeric
    or p_amount <> round(p_amount, 2) or p_settled_on is null
    or char_length(trim(coalesce(p_payment_method, ''))) not between 1 and 60 then
    raise exception 'Informe identificador, valor, data e forma de pagamento válidos.';
  end if;
  select * into v_entry from public.finance_entries where id = p_entry_id for update;
  if not found then raise exception 'Lançamento financeiro não encontrado.'; end if;
  select * into v_existing from public.finance_settlements where request_id = p_request_id;
  if found then
    if v_existing.created_by is distinct from auth.uid() or v_existing.entry_id <> p_entry_id or v_existing.amount <> p_amount
      or v_existing.settled_on <> p_settled_on or v_existing.payment_method <> trim(p_payment_method)
      or v_existing.bank_account_id is distinct from p_bank_account_id then
      raise exception 'O identificador da baixa já foi utilizado para outra operação.';
    end if;
    return v_existing.id;
  end if;
  if v_entry.cancelled_at is not null then raise exception 'Não é possível baixar um lançamento cancelado.'; end if;
  if p_amount > v_entry.amount - v_entry.settled_amount then raise exception 'A baixa excede o saldo pendente.'; end if;
  if p_bank_account_id is not null and not exists (
    select 1 from public.finance_bank_accounts where id = p_bank_account_id and is_active
  ) then raise exception 'Conta bancária não encontrada ou inativa.'; end if;
  insert into public.finance_settlements (request_id, entry_id, amount, settled_on, payment_method, bank_account_id, created_by)
  values (p_request_id, p_entry_id, p_amount, p_settled_on, trim(p_payment_method), p_bank_account_id, auth.uid())
  returning id into v_id;
  update public.finance_entries set settled_amount = settled_amount + p_amount where id = p_entry_id;
  return v_id;
end;
$$;

create function public.finance_settle(
  p_request_id uuid, p_entry_id uuid, p_amount numeric, p_settled_on date,
  p_payment_method text, p_bank_account_id uuid
)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
begin
  if not public.finance_can_access() then raise exception 'Seu perfil não pode registrar baixas.'; end if;
  return public.finance_settle_internal(p_request_id, p_entry_id, p_amount, p_settled_on, p_payment_method, p_bank_account_id);
end;
$$;
revoke all on function public.finance_settle_internal(uuid, uuid, numeric, date, text, uuid) from public, anon, authenticated;

create function public.finance_reverse(p_request_id uuid, p_settlement_id uuid, p_reason text)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_settlement public.finance_settlements%rowtype;
  v_existing public.finance_reversals%rowtype;
  v_id uuid;
begin
  if not public.finance_can_access() then raise exception 'Seu perfil não pode estornar baixas.'; end if;
  if p_request_id is null or p_settlement_id is null or char_length(trim(coalesce(p_reason, ''))) not between 1 and 500 then
    raise exception 'Informe identificador e motivo do estorno.';
  end if;
  select * into v_settlement from public.finance_settlements where id = p_settlement_id;
  if not found then raise exception 'Baixa não encontrada.'; end if;
  perform 1 from public.finance_entries where id = v_settlement.entry_id for update;
  select * into v_existing from public.finance_reversals where request_id = p_request_id;
  if found then
    if v_existing.created_by <> auth.uid() or v_existing.settlement_id <> p_settlement_id or v_existing.reason <> trim(p_reason) then
      raise exception 'O identificador do estorno já foi utilizado para outra operação.';
    end if;
    return v_existing.id;
  end if;
  if exists (select 1 from public.finance_reversals where settlement_id = p_settlement_id) then
    raise exception 'Esta baixa já foi estornada.';
  end if;
  insert into public.finance_reversals (request_id, settlement_id, reason, created_by)
  values (p_request_id, p_settlement_id, trim(p_reason), auth.uid()) returning id into v_id;
  update public.finance_entries set settled_amount = settled_amount - v_settlement.amount where id = v_settlement.entry_id;
  return v_id;
end;
$$;

create function public.finance_adjust_amount(p_request_id uuid, p_entry_id uuid, p_amount numeric, p_reason text)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_entry public.finance_entries%rowtype;
  v_existing public.finance_adjustments%rowtype;
  v_id uuid;
begin
  if not public.finance_can_adjust() then raise exception 'Somente administradores e financeiro podem alterar valores.'; end if;
  if p_request_id is null or p_entry_id is null or p_amount is null or p_amount <= 0 or p_amount = 'NaN'::numeric
    or p_amount <> round(p_amount, 2) or char_length(trim(coalesce(p_reason, ''))) not between 1 and 500 then
    raise exception 'Informe identificador, valor e motivo válidos.';
  end if;
  select * into v_entry from public.finance_entries where id = p_entry_id for update;
  if not found then raise exception 'Lançamento financeiro não encontrado.'; end if;
  select * into v_existing from public.finance_adjustments where request_id = p_request_id;
  if found then
    if v_existing.created_by <> auth.uid() or v_existing.entry_id <> p_entry_id or v_existing.new_amount <> p_amount or v_existing.reason <> trim(p_reason) then
      raise exception 'O identificador do ajuste já foi utilizado para outra operação.';
    end if;
    return v_existing.id;
  end if;
  if v_entry.cancelled_at is not null then raise exception 'Não é possível alterar um lançamento cancelado.'; end if;
  if v_entry.source_type = 'work_order_payment' then
    raise exception 'O valor de parcelas de ordens de serviço não pode ser alterado no financeiro.';
  end if;
  if p_amount < v_entry.settled_amount then raise exception 'Estorne as baixas necessárias antes de reduzir o valor.'; end if;
  if p_amount = v_entry.amount then raise exception 'O novo valor deve ser diferente do atual.'; end if;
  insert into public.finance_adjustments (request_id, entry_id, previous_amount, new_amount, reason, created_by)
  values (p_request_id, p_entry_id, v_entry.amount, p_amount, trim(p_reason), auth.uid()) returning id into v_id;
  update public.finance_entries set amount = p_amount where id = p_entry_id;
  return v_id;
end;
$$;

revoke all on function public.finance_create_entry(uuid, jsonb), public.finance_cancel_entry(uuid, uuid, text),
  public.finance_settle(uuid, uuid, numeric, date, text, uuid),
  public.finance_reverse(uuid, uuid, text), public.finance_adjust_amount(uuid, uuid, numeric, text) from public, anon;
grant execute on function public.finance_create_entry(uuid, jsonb), public.finance_cancel_entry(uuid, uuid, text),
  public.finance_settle(uuid, uuid, numeric, date, text, uuid),
  public.finance_reverse(uuid, uuid, text), public.finance_adjust_amount(uuid, uuid, numeric, text) to authenticated;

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

-- Draft: not ready to apply; series editing and the user interface remain incomplete.
create table public.finance_series (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  request_payload jsonb not null,
  series_type text not null check (series_type in ('installments', 'recurring')),
  frequency text not null check (frequency in ('daily', 'weekly', 'biweekly', 'monthly', 'quarterly', 'yearly')),
  start_date date not null check (start_date between date '1900-01-01' and date '9999-12-31'),
  end_date date check (end_date between date '1900-01-01' and date '9999-12-31'),
  due_anchor_date date check (due_anchor_date between date '1900-01-01' and date '9999-12-31'),
  due_anchor_index integer,
  competence_anchor_date date check (competence_anchor_date between date '1900-01-01' and date '9999-12-31'),
  competence_anchor_index integer,
  occurrence_count integer check (occurrence_count between 1 and 600),
  amount numeric(12,2) not null check (amount > 0 and amount <> 'NaN'::numeric),
  future_amount numeric(12,2) check (future_amount > 0 and future_amount <> 'NaN'::numeric),
  template jsonb not null check (jsonb_typeof(template) = 'object'),
  generated_count integer not null default 0 check (generated_count >= 0),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  check (end_date is null or end_date >= start_date),
  check ((due_anchor_date is null and due_anchor_index is null) or (due_anchor_date is not null and due_anchor_index is not null and due_anchor_index >= 0)),
  check ((competence_anchor_date is null and competence_anchor_index is null) or (competence_anchor_date is not null and competence_anchor_index is not null and competence_anchor_index >= 0)),
  check (series_type <> 'installments' or occurrence_count is not null)
);

alter table public.finance_entries add column series_id uuid references public.finance_series(id) on delete restrict;
alter table public.finance_entries add column occurrence_index integer check (occurrence_index >= 0);
alter table public.finance_entries add constraint finance_entry_series_consistency
  check ((series_id is null and occurrence_index is null) or (series_id is not null and occurrence_index is not null));
create unique index finance_entries_series_occurrence_unique on public.finance_entries (series_id, occurrence_index)
  where series_id is not null;

create table public.finance_series_adjustments (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  series_id uuid not null references public.finance_series(id) on delete restrict,
  from_entry_id uuid not null references public.finance_entries(id) on delete restrict,
  amount numeric(12,2) not null check (amount > 0 and amount <> 'NaN'::numeric),
  reason text not null check (char_length(trim(reason)) between 1 and 500),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);
alter table public.finance_series enable row level security;
alter table public.finance_series_adjustments enable row level security;
create policy "Finance users read series" on public.finance_series for select to authenticated using (public.finance_can_access());
create policy "Finance users read series adjustments" on public.finance_series_adjustments for select to authenticated using (public.finance_can_access());
revoke all on public.finance_series from public, anon, authenticated;
revoke all on public.finance_series_adjustments from public, anon, authenticated;
grant select on public.finance_series to authenticated;
grant select on public.finance_series_adjustments to authenticated;

create function public.finance_occurrence_date(p_start date, p_frequency text, p_index integer)
returns date
language plpgsql immutable
set search_path = ''
as $$
begin
  if p_start is null or p_index is null or p_index < 0 or p_index > 100000 then raise exception 'Data ou índice de recorrência inválido.'; end if;
  case p_frequency
    when 'daily' then return p_start + p_index;
    when 'weekly' then return p_start + p_index * 7;
    when 'biweekly' then return p_start + p_index * 14;
    when 'monthly' then return (p_start + make_interval(months => p_index))::date;
    when 'quarterly' then return (p_start + make_interval(months => p_index * 3))::date;
    when 'yearly' then return (p_start + make_interval(years => p_index))::date;
    else raise exception 'Frequência de recorrência inválida.';
  end case;
end;
$$;
revoke all on function public.finance_occurrence_date(date, text, integer) from public, anon, authenticated;

create function public.finance_generate_series(p_series_id uuid, p_through date)
returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_series public.finance_series%rowtype;
  v_index integer;
  v_generated integer := 0;
  v_due date;
  v_competence date;
  v_amount numeric;
  v_total_cents bigint;
  v_entry_id uuid;
begin
  if not public.finance_can_access() then raise exception 'Seu perfil não pode gerar lançamentos.'; end if;
  if p_series_id is null or p_through is null then raise exception 'Informe série e data final de geração.'; end if;
  select * into v_series from public.finance_series where id = p_series_id for update;
  if not found then raise exception 'Série financeira não encontrada.'; end if;
  if p_through < v_series.start_date then raise exception 'A data final deve ser igual ou posterior à inicial.'; end if;
  v_index := v_series.generated_count;
  loop
    exit when v_series.occurrence_count is not null and v_index >= v_series.occurrence_count;
    v_due := public.finance_occurrence_date(coalesce(v_series.due_anchor_date, v_series.start_date),
      v_series.frequency, v_index - coalesce(v_series.due_anchor_index, 0));
    exit when v_due > p_through or (v_series.end_date is not null and v_due > v_series.end_date);
    if v_generated >= 600 then raise exception 'O período excede 600 ocorrências; escolha uma data final mais próxima.'; end if;
    v_competence := public.finance_occurrence_date(coalesce(v_series.competence_anchor_date, (v_series.template ->> 'competence')::date),
      v_series.frequency, v_index - coalesce(v_series.competence_anchor_index, 0));
    if v_series.future_amount is not null then
      v_amount := v_series.future_amount;
    elsif v_series.series_type = 'installments' then
      v_total_cents := (v_series.amount * 100)::bigint;
      v_amount := (v_total_cents / v_series.occurrence_count
        + case when v_index < v_total_cents % v_series.occurrence_count then 1 else 0 end)::numeric / 100;
    else
      v_amount := v_series.amount;
    end if;
    v_entry_id := public.finance_create_entry(gen_random_uuid(), v_series.template || jsonb_build_object(
      'amount', v_amount::text, 'competence', v_competence::text, 'due_date', v_due::text
    ));
    update public.finance_entries set series_id = v_series.id, occurrence_index = v_index where id = v_entry_id;
    v_index := v_index + 1;
    v_generated := v_generated + 1;
  end loop;
  update public.finance_series set generated_count = v_index where id = v_series.id;
  return v_generated;
end;
$$;

create function public.finance_adjust_series_amount(
  p_request_id uuid, p_series_id uuid, p_from_entry_id uuid, p_amount numeric, p_reason text
)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_existing public.finance_series_adjustments%rowtype;
  v_from_index integer;
  v_entry public.finance_entries%rowtype;
  v_id uuid;
begin
  if not public.finance_can_adjust() then raise exception 'Somente administradores e financeiro podem alterar valores.'; end if;
  if p_request_id is null or p_series_id is null or p_from_entry_id is null or p_amount is null
    or p_amount <= 0 or p_amount = 'NaN'::numeric or p_amount <> round(p_amount, 2)
    or char_length(trim(coalesce(p_reason, ''))) not between 1 and 500 then
    raise exception 'Informe identificadores, valor e motivo válidos.';
  end if;
  perform 1 from public.finance_series where id = p_series_id for update;
  if not found then raise exception 'Série financeira não encontrada.'; end if;
  select * into v_existing from public.finance_series_adjustments where request_id = p_request_id;
  if found then
    if v_existing.series_id <> p_series_id or v_existing.from_entry_id <> p_from_entry_id
      or v_existing.amount <> p_amount or v_existing.reason <> trim(p_reason) or v_existing.created_by <> auth.uid() then
      raise exception 'O identificador do ajuste já foi utilizado para outra operação.';
    end if;
    return v_existing.id;
  end if;
  select occurrence_index into v_from_index from public.finance_entries
    where id = p_from_entry_id and series_id = p_series_id;
  if not found then raise exception 'Ocorrência não encontrada na série.'; end if;
  for v_entry in select * from public.finance_entries
    where series_id = p_series_id and occurrence_index >= v_from_index
    order by occurrence_index for update
  loop
    if v_entry.cancelled_at is null and v_entry.settled_amount < v_entry.amount and v_entry.amount <> p_amount then
      perform public.finance_adjust_amount(gen_random_uuid(), v_entry.id, p_amount, p_reason);
    end if;
  end loop;
  update public.finance_series set future_amount = p_amount where id = p_series_id;
  insert into public.finance_series_adjustments (request_id, series_id, from_entry_id, amount, reason, created_by)
  values (p_request_id, p_series_id, p_from_entry_id, p_amount, trim(p_reason), auth.uid()) returning id into v_id;
  return v_id;
end;
$$;

create function public.finance_create_series(p_request_id uuid, p_data jsonb)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_existing public.finance_series%rowtype;
  v_id uuid;
  v_type text;
  v_frequency text;
  v_start date;
  v_end date;
  v_through date;
  v_count integer;
  v_amount numeric;
  v_template jsonb;
begin
  if not public.finance_can_access() then raise exception 'Seu perfil não pode cadastrar séries.'; end if;
  if p_request_id is null or jsonb_typeof(p_data) is distinct from 'object' then raise exception 'Informe identificador e dados da série.'; end if;
  select * into v_existing from public.finance_series where request_id = p_request_id;
  if found then
    if v_existing.created_by <> auth.uid() or v_existing.request_payload <> p_data then
      raise exception 'O identificador da série já foi utilizado para outra operação.';
    end if;
    return v_existing.id;
  end if;
  v_type := p_data ->> 'series_type';
  v_frequency := p_data ->> 'frequency';
  v_start := nullif(p_data ->> 'start_date', '')::date;
  v_end := nullif(p_data ->> 'end_date', '')::date;
  v_count := nullif(p_data ->> 'count', '')::integer;
  v_amount := nullif(p_data ->> 'amount', '')::numeric;
  v_template := p_data -> 'template';
  if v_type is null or v_type not in ('installments', 'recurring') or v_start is null
    or v_frequency is null or v_frequency not in ('daily', 'weekly', 'biweekly', 'monthly', 'quarterly', 'yearly')
    or v_amount is null or v_amount <= 0 or v_amount = 'NaN'::numeric or v_amount <> round(v_amount, 2)
    or jsonb_typeof(v_template) is distinct from 'object' or nullif(v_template ->> 'competence', '') is null
    or (v_end is not null and v_end < v_start)
    or (v_count is not null and v_count not between 1 and 600)
    or (v_type = 'installments' and (v_count is null or v_amount * 100 < v_count)) then
    raise exception 'Confira tipo, frequência, datas, valor e quantidade de parcelas.';
  end if;
  if v_type = 'installments' and v_end is not null
    and public.finance_occurrence_date(v_start, v_frequency, v_count - 1) > v_end then
    raise exception 'A data final não comporta todas as parcelas.';
  end if;
  v_through := case when v_count is not null then public.finance_occurrence_date(v_start, v_frequency, v_count - 1)
    when v_end is not null then v_end else nullif(p_data ->> 'generate_through', '')::date end;
  if v_end is not null and v_end < v_through then v_through := v_end; end if;
  if v_through is null or v_through < v_start then
    raise exception 'Informe até que data gerar os lançamentos.';
  end if;
  insert into public.finance_series (request_id, request_payload, series_type, frequency, start_date, end_date, occurrence_count, amount, template, created_by)
  values (p_request_id, p_data, v_type, v_frequency, v_start, v_end, v_count, v_amount, v_template, auth.uid())
  on conflict (request_id) do nothing returning id into v_id;
  if v_id is null then
    select * into v_existing from public.finance_series where request_id = p_request_id;
    if not found or v_existing.created_by <> auth.uid() or v_existing.request_payload <> p_data then
      raise exception 'O identificador da série já foi utilizado para outra operação.';
    end if;
    return v_existing.id;
  end if;
  perform public.finance_generate_series(v_id, v_through);
  return v_id;
end;
$$;

revoke all on function public.finance_generate_series(uuid, date), public.finance_create_series(uuid, jsonb),
  public.finance_adjust_series_amount(uuid, uuid, uuid, numeric, text) from public, anon;
grant execute on function public.finance_generate_series(uuid, date), public.finance_create_series(uuid, jsonb),
  public.finance_adjust_series_amount(uuid, uuid, uuid, numeric, text) to authenticated;

-- Draft: not ready to apply; requires integration and production-safety review.
create function public.finance_create_purchase_payable(p_request_id uuid, p_receipt_id uuid, p_data jsonb, p_reviewed boolean)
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
revoke all on function public.finance_create_purchase_payable(uuid, uuid, jsonb, boolean) from public, anon;
grant execute on function public.finance_create_purchase_payable(uuid, uuid, jsonb, boolean) to authenticated;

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

-- Draft: not ready to apply; requires integration and production-safety review.
create table public.finance_attachments (
  id uuid primary key default gen_random_uuid(),
  entry_id uuid not null references public.finance_entries(id) on delete restrict,
  object_path text not null unique,
  file_name text not null check (char_length(trim(file_name)) between 1 and 255),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);
alter table public.finance_attachments enable row level security;
create policy "Finance users read attachments" on public.finance_attachments for select to authenticated using (public.finance_can_access());
revoke all on public.finance_attachments from public, anon, authenticated;
grant select on public.finance_attachments to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('finance-attachments', 'finance-attachments', false, 10485760, array['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);

create policy "Finance users read private attachments" on storage.objects for select to authenticated
  using (bucket_id = 'finance-attachments' and public.finance_can_access());
create policy "Finance users upload private attachments" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'finance-attachments' and public.finance_can_access()
    and split_part(name, '/', 2) = auth.uid()::text
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|jpg|png|webp)$'
    and exists (select 1 from public.finance_entries e where e.id::text = split_part(storage.objects.name, '/', 1) and e.cancelled_at is null)
  );
create function public.finance_register_attachment(p_entry_id uuid, p_object_path text, p_file_name text)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_existing public.finance_attachments%rowtype;
  v_id uuid;
begin
  if not public.finance_can_access() then raise exception 'Seu perfil não pode anexar documentos.'; end if;
  if p_entry_id is null or char_length(trim(coalesce(p_file_name, ''))) not between 1 and 255
    or p_object_path is null or split_part(p_object_path, '/', 1) <> p_entry_id::text
    or split_part(p_object_path, '/', 2) <> auth.uid()::text
    or p_object_path !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|jpg|png|webp)$' then
    raise exception 'Informe um arquivo e um lançamento válidos.';
  end if;
  perform 1 from public.finance_entries where id = p_entry_id and cancelled_at is null for update;
  if not found then raise exception 'Lançamento não encontrado ou cancelado.'; end if;
  select * into v_existing from public.finance_attachments where object_path = p_object_path;
  if found then
    if v_existing.entry_id <> p_entry_id or v_existing.created_by <> auth.uid() or v_existing.file_name <> trim(p_file_name) then
      raise exception 'Este arquivo já foi registrado em outra operação.';
    end if;
    return v_existing.id;
  end if;
  if not exists (select 1 from storage.objects where bucket_id = 'finance-attachments' and name = p_object_path) then
    raise exception 'Arquivo não encontrado no armazenamento.';
  end if;
  insert into public.finance_attachments (entry_id, object_path, file_name, created_by)
  values (p_entry_id, p_object_path, trim(p_file_name), auth.uid()) returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.finance_register_attachment(uuid, text, text) from public, anon;
grant execute on function public.finance_register_attachment(uuid, text, text) to authenticated;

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

-- Draft: apply only together with the other finance drafts in an isolated environment.
create function public.finance_receivable_balances(p_receivable_ids uuid[])
returns table (receivable_id uuid, amount numeric, settled_amount numeric)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then raise exception 'É necessário entrar no sistema para consultar parcelas.'; end if;
  if p_receivable_ids is null or cardinality(p_receivable_ids) > 100 then
    raise exception 'Informe até 100 parcelas para consulta.';
  end if;
  return query
    select r.id, e.amount, e.settled_amount
    from public.accounts_receivable r
    left join public.finance_entries e on e.source_type = 'sale_receivable' and e.source_id = r.id
    where r.id = any(p_receivable_ids);
end;
$$;
revoke all on function public.finance_receivable_balances(uuid[]) from public, anon;
grant execute on function public.finance_receivable_balances(uuid[]) to authenticated;

create function public.finance_work_order_balances(p_order_id uuid)
returns table (payment_id uuid, settled_amount numeric)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or coalesce(public.current_work_order_role(), '') not in
    ('admin', 'manager', 'finance', 'sales', 'staff', 'attendant') then
    raise exception 'Seu perfil não pode consultar pagamentos da ordem de serviço.';
  end if;
  return query
    select p.id, e.settled_amount
    from public.work_order_payments p
    left join public.finance_entries e on e.source_type = 'work_order_payment' and e.source_id = p.id
    where p.work_order_id = p_order_id;
end;
$$;
revoke all on function public.finance_work_order_balances(uuid) from public, anon;
grant execute on function public.finance_work_order_balances(uuid) to authenticated;

alter function public.work_order_dashboard() rename to work_order_dashboard_without_finance;
revoke all on function public.work_order_dashboard_without_finance() from public, anon, authenticated;

create function public.work_order_dashboard()
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_result jsonb;
  v_revenue numeric;
begin
  v_result := public.work_order_dashboard_without_finance();
  if coalesce(public.current_work_order_role(), '') in ('admin', 'manager', 'finance', 'sales', 'staff', 'attendant') then
    select coalesce(sum(s.amount), 0) into v_revenue
    from public.finance_settlements s
    join public.finance_entries e on e.id = s.entry_id and e.source_type = 'work_order_payment'
    where s.settled_on >= date_trunc('month', current_date)::date
      and s.settled_on < (date_trunc('month', current_date) + interval '1 month')::date
      and not exists (select 1 from public.finance_reversals r where r.settlement_id = s.id);
    v_result := jsonb_set(v_result, '{month_revenue}', to_jsonb(v_revenue));
  end if;
  return v_result;
end;
$$;
revoke all on function public.work_order_dashboard() from public, anon;
grant execute on function public.work_order_dashboard() to authenticated;

commit;
