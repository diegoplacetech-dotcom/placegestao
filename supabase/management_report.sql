begin;
set local lock_timeout='5s';
create schema pt_management;
revoke all on schema pt_management from public,anon,authenticated,service_role;
create table pt_management.costs(item uuid primary key, cost numeric, estimated boolean not null);
alter table pt_management.costs enable row level security;
revoke all on pt_management.costs from public,anon,authenticated,service_role;
create function pt_management.capture() returns trigger language plpgsql security definer set search_path='' as $$
begin
 insert into pt_management.costs values(new.id,(select cost_price from public.products where id=new.product_id),false);
 return new;
end $$;
revoke all on function pt_management.capture() from public,anon,authenticated,service_role;
create trigger management_cost after insert on public.sale_items for each row execute function pt_management.capture();
insert into pt_management.costs
select i.id,p.cost_price,true from public.sale_items i left join public.products p on p.id=i.product_id;

create function public.management_report(p_start date,p_end date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare answer jsonb;
begin
 if auth.uid() is null or not exists(select from public.profiles where id=auth.uid() and role='admin')
    or public.finance_can_access() is not true then raise insufficient_privilege; end if;
 if to_regprocedure('public.pt_session_state()') is not null then
   if public.pt_session_state() is distinct from 'ok' then raise insufficient_privilege; end if;
 end if;
 if to_regprocedure('pt_security.allowed(text,text)') is not null then
   if pt_security.allowed('finance','view') is not true or pt_security.allowed('overview','view') is not true then raise insufficient_privilege; end if;
 end if;
 if p_start is null or p_end is null or p_end-p_start not between 0 and 366 then raise exception 'Período inválido'; end if;
 with active as (
   select * from public.finance_entries where cancelled_at is null
 ), orders as (
   select p.work_order_id id,min(p.created_at)::timestamptz at time zone 'America/Sao_Paulo' billed,sum(e.amount) revenue
   from public.work_order_payments p join active e on e.source_type='work_order_payment' and e.source_id=p.id
   group by p.work_order_id
 ), transactions(day,kind,val,category,planned,missing,estimated) as (
   select (s.created_at at time zone 'America/Sao_Paulo')::date,'pdv',s.total_amount,'',0,0,0
   from public.sales s where s.cancelled_at is null
   union all
   select (s.created_at at time zone 'America/Sao_Paulo')::date,'goods',round(i.quantity*coalesce(c.cost,0),2),'',0,
     (coalesce(c.cost,0)<=0)::int,c.estimated::int
   from public.sales s join public.sale_items i on i.sale_id=s.id left join pt_management.costs c on c.item=i.id where s.cancelled_at is null
   union all
   select billed::date,'os',revenue,'',0,0,0 from orders
   union all
   select o.billed::date,'goods',round(i.quantity*i.unit_cost,2),'',0,(i.item_type='part' and i.unit_cost<=0)::int,0
   from orders o join public.work_order_items i on i.work_order_id=o.id
   union all
   select e.competence,case when e.expense_kind='fixed' then 'fixed'
      when e.expense_kind='variable' and s.series_type='recurring' then 'recurring'
      when e.expense_kind='variable' then 'variable' else 'unknown' end,
      e.amount,coalesce(c.name,'Sem plano de contas'),e.original_amount,0,0
   from active e left join public.finance_categories c on c.id=e.category_id
   left join public.finance_series s on s.id=e.series_id
   where e.direction='payable' and e.source_type='manual'
   union all
   select e.due_date,e.direction,e.amount-e.settled_amount,'',0,0,0 from active e where e.amount>e.settled_amount
   union all
   select s.settled_on,case when e.direction='payable' then 'out' else 'in' end,s.amount,'',0,0,0
   from public.finance_settlements s join active e on e.id=s.entry_id
   where not exists(select from public.finance_reversals r where r.settlement_id=s.id)
 ), grouped as (
   select day,kind,category,sum(val) amount,sum(planned) planned,sum(missing) missing,sum(estimated) estimated,count(*) n
   from transactions where day between p_start and p_end group by day,kind,category
 )
 select jsonb_build_object('rows',coalesce(jsonb_agg(grouped order by day),'[]'),
 'late',(select coalesce(sum(amount-settled_amount),0) from active where direction='payable' and due_date<(now() at time zone 'America/Sao_Paulo')::date))
 into answer from grouped;
 return answer;
end $$;
revoke all on function public.management_report(date,date) from public,anon,service_role;
grant execute on function public.management_report(date,date) to authenticated;
notify pgrst,'reload schema';
commit;
