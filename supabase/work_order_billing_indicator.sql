begin;
-- Campo calculado do PostgREST. A equipe vê apenas o indicador, sem valores ou formas de pagamento.
create function public.os_faturada(public.work_orders)
returns boolean language plpgsql stable security definer set search_path='' as $$
declare total numeric; billed numeric;
begin
  if auth.uid() is null or public.work_order_can_read() is not true then return false; end if;
  if to_regprocedure('pt_security.allowed(text,text)') is not null then
    if pt_security.allowed('orders','view') is not true then return false; end if;
  end if;
  if ($1).status is distinct from 'completed' then return false; end if;
  if not exists(select from public.work_orders o where o.id=($1).id and o.status='completed') then return false; end if;
  select sum(greatest(0,i.quantity*i.unit_price-i.discount_amount)) into total
    from public.work_order_items i where i.work_order_id=($1).id;
  select sum(e.original_amount) into billed from public.work_order_payments p
    join public.finance_entries e on e.source_type='work_order_payment' and e.source_id=p.id
    where p.work_order_id=($1).id and e.cancelled_at is null;
  return coalesce(total>0 and billed>=round(total,2),false);
end $$;
revoke all on function public.os_faturada(public.work_orders) from public,anon,service_role;
grant execute on function public.os_faturada(public.work_orders) to authenticated;
notify pgrst,'reload schema';
commit;
