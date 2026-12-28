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
