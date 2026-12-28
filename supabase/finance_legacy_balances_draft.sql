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
