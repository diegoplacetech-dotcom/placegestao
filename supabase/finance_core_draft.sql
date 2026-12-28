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
