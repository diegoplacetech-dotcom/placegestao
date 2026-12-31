-- Expose only the date of full settlement to the repair team.
create or replace function public.work_order_paid_on(p_order_id uuid)
returns date language plpgsql stable security definer set search_path = ''
as $$
declare
  v_date date;
begin
  if auth.uid() is null or public.work_order_can_read() is not true then
    raise exception 'Sem acesso às ordens de serviço.';
  end if;
  if not exists (select 1 from public.work_orders where id=p_order_id and financial_status='paid') then
    return null;
  end if;
  if to_regclass('public.finance_settlements') is not null then
    select max(s.settled_on) into v_date
      from public.work_order_payments p
      join public.finance_entries e on e.source_type='work_order_payment' and e.source_id=p.id
      join public.finance_settlements s on s.entry_id=e.id
      where p.work_order_id=p_order_id
        and not exists (select 1 from public.finance_reversals r where r.settlement_id=s.id);
  else
    select max((paid_at at time zone 'America/Sao_Paulo')::date) into v_date
      from public.work_order_payments where work_order_id=p_order_id and payment_status='paid';
  end if;
  if v_date is null then raise exception 'Não foi possível confirmar a data de quitação.'; end if;
  return v_date;
end;
$$;
revoke all on function public.work_order_paid_on(uuid) from public, anon;
grant execute on function public.work_order_paid_on(uuid) to authenticated;
