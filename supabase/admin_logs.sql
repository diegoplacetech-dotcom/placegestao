-- Aplicar após as tabelas de vendas, OS e financeiro. Instalação independente do pacote de MFA.
begin;
set local lock_timeout='5s';
create schema pt_logs;
revoke all on schema pt_logs from public,anon,authenticated,service_role;
create table pt_logs.events (
  id bigint generated always as identity primary key,
  occurred_at timestamptz not null,
  actor uuid,
  actor_name text,
  module text not null,
  resource text not null,
  record_id text,
  reference text not null,
  action text not null,
  changes jsonb not null,
  legacy boolean not null default false
);
alter table pt_logs.events enable row level security;
revoke all on pt_logs.events from public,anon,authenticated,service_role;
create index log_time on pt_logs.events(occurred_at desc,id desc);
create index log_module on pt_logs.events(module,occurred_at desc,id desc);
create index log_actor on pt_logs.events(actor,occurred_at desc,id desc);

create function pt_logs.area(t text) returns text language sql immutable set search_path='' as $$
  select case
    when t='customers' then 'Clientes'
    when t='suppliers' then 'Fornecedores'
    when t in ('products','cell_phone_brands') then 'Estoque'
    when t='services' then 'Serviços'
    when t like 'work_order%' and t<>'work_order_settings' then 'Ordens de serviço'
    when t like 'purchase%' or t like 'supplier_%' then 'Compras'
    when t like 'finance_%' or t='accounts_receivable' then 'Financeiro'
    when t like 'sale%' then 'Vendas'
    when t='nfe_drafts' then 'NF-e'
    when t in ('profiles','team_user_setups','user_module_permissions','user_data_permissions') then 'Equipe'
    when t like 'company_%' or t='work_order_settings' then 'Configurações'
    else 'Sistema' end
$$;

-- Campos novos e textos livres ficam ocultos por padrão. Nunca persistir o objeto completo.
create function pt_logs.diff(t text,b jsonb,a jsonb) returns jsonb
language sql immutable set search_path='' as $$
  with fields as (
    select k, b->k as old_value, a->k as new_value,
      (k = any(array['is_active','stock','min_stock','return_reserved','quantity','stock_quantity','sale_price','price',
        'cost_price','unit_price','unit_cost','discount_amount','total_amount','line_total','amount','previous_amount',
        'original_amount','new_amount','settled_amount','reversed_amount','received_amount','received_quantity',
        'basis_points','status','payment_status','nfce_status','delivery_status','financial_status','estimate_status',
        'sale_type','payment_method','method','direction','installment_number','installments','installment_count',
        'first_due_date','due_date','due_at','competence','settled_on','paid_at','cancelled_at','delivered_at',
        'stock_applied','stock_added','catalog_visible','catalog_pix','catalog_installments','warranty_months',
        'role','access_level','can_view','module_key','data_key','allow_missing_photos','priority','source_type',
        'sale_number','os_number','invoice_number','sku','operation','frequency','technician_id','cancelled_by','event_type',
        'cancellation_requested_by','category_id','cost_center_id','product_id','service_id','supplier_id','customer_id'])
       or (t='products' and k in ('unit','tax_unit','category','brand','model','return_reserved','tax_conversion_factor',
           'icms_origin','ncm','cest','icms_csosn','icms_cst','ipi_cst','pis_cst','cofins_cst','ibs_cbs_cst','cclasstrib'))
       or (k='name' and t in ('products','services','cell_phone_brands','finance_categories','finance_cost_centers')))
       and coalesce(jsonb_typeof(a->k),'null') not in ('array','object')
       and coalesce(jsonb_typeof(b->k),'null') not in ('array','object') as visible
    from jsonb_object_keys(coalesce(b,'{}')||coalesce(a,'{}')) k
    where k not in ('id','updated_at','created_at','created_by','updated_by','version','revision','request_id',
      'cancellation_request_id','request_payload')
      and b->k is distinct from a->k
      and not (coalesce(b->k,'null')='null' and coalesce(a->k,'null')='null')
  )
  select coalesce(jsonb_object_agg(k,case when visible then jsonb_build_object('before',old_value,'after',new_value)
    else '{"hidden":true}'::jsonb end),'{}') from fields
$$;

create function pt_logs.capture() returns trigger language plpgsql security definer set search_path='' as $$
declare
  b jsonb:=to_jsonb(old); a jsonb:=to_jsonb(new); r jsonb:=coalesce(a,b);
  t text:=tg_table_name; who uuid:=auth.uid(); ident text; ref text; changes jsonb; act text:=tg_op;
begin
  if tg_op='UPDATE' and a=b then return null; end if;
  changes:=pt_logs.diff(t,b,a);
  ident:=coalesce(r->>'id',r->>'work_order_id',r->>'entry_id',r->>'user_id',r->>'receipt_id',r->>'move_id',r->>'request_id');
  if t='finance_entries' and r->>'source_type' in ('sale_payment','sale_receivable') then
    select 'Venda #'||s.sale_number into ref from public.sales s where s.id=case r->>'source_type'
      when 'sale_payment' then (select sale_id from public.sale_payments where id=(r->>'source_id')::uuid)
      else (select sale_id from public.accounts_receivable where id=(r->>'source_id')::uuid) end;
  end if;
  if t='finance_allocations' then ident:=ident||'/'||(r->>'cost_center_id'); end if;
  if t in ('user_data_permissions','user_module_permissions') then ident:=ident||'/'||coalesce(r->>'module_key',r->>'data_key'); end if;
  if r->>'sale_number' is not null then ref:='Venda #'||(r->>'sale_number');
  elsif r->>'os_number' is not null then ref:='OS #'||(r->>'os_number');
  elsif r->>'sale_id' is not null then
    select 'Venda #'||sale_number into ref from public.sales where id=(r->>'sale_id')::uuid;
  elsif r->>'work_order_id' is not null then
    select 'OS #'||os_number into ref from public.work_orders where id=(r->>'work_order_id')::uuid;
  elsif t='products' then ref:=concat_ws(' · ',r->>'sku',r->>'name');
  elsif t in ('customers','suppliers','profiles') then
    ref:=left(split_part(trim(coalesce(r->>'name',r->>'full_name','')), ' ',1),24)||' · '||left(ident,8);
  elsif t in ('services','finance_categories','finance_cost_centers','cell_phone_brands') then ref:=r->>'name';
  elsif t='purchase_receipts' then ref:='Nota '||(r->>'invoice_number');
  elsif t='finance_entries' and ref is null then ref:=case r->>'direction' when 'payable' then 'A pagar' else 'A receber' end||' · '||left(ident,8);
  elsif r->>'entry_id' is not null then ref:='Título '||left(r->>'entry_id',8);
  end if;
  if tg_op='UPDATE' and a->>'cancelled_at' is not null and b->>'cancelled_at' is null then act:='CANCEL';
  elsif t='finance_reversals' and tg_op='INSERT' then act:='REVERSE';
  elsif t='finance_settlements' and tg_op='INSERT' then act:='SETTLE';
  elsif t='work_order_events' then act:='EVENT';
  end if;
  -- Operações via serviço sem identidade confirmada não são atribuídas ao dono do cadastro.
  if who is null and t='work_order_events' then who:=(r->>'actor_id')::uuid; end if;
  insert into pt_logs.events(occurred_at,actor,actor_name,module,resource,record_id,reference,action,changes)
  values(clock_timestamp(),who,(select full_name from public.profiles where id=who),pt_logs.area(t),t,ident,
    coalesce(nullif(ref,''),left(ident,8),'Registro'),act,changes);
  return null;
end $$;

-- O histórico financeiro é fonte para os dados anteriores. Após a instalação usa-se o lançamento original.
do $$
declare rel record;
begin
  for rel in select c.relname from pg_class c where c.relnamespace='public'::regnamespace
    and c.relkind in ('r','p') and not c.relispartition and c.relname not in ('finance_entry_history')
    order by c.relname loop
    execute format('create trigger pt_log_change after insert or update or delete on public.%I for each row execute function pt_logs.capture()',rel.relname);
  end loop;
end $$;
insert into pt_logs.events(occurred_at,actor,actor_name,module,resource,record_id,reference,action,changes,legacy)
select h.created_at,h.actor_id,p.full_name,'Financeiro','finance_entries',h.entry_id::text,'Título '||left(h.entry_id::text,8),
  case when h.new_data->>'cancelled_at' is not null and h.previous_data->>'cancelled_at' is null then 'CANCEL'
    else upper(h.event) end,pt_logs.diff('finance_entries',h.previous_data,h.new_data),true
from public.finance_entry_history h left join public.profiles p on p.id=h.actor_id;
insert into pt_logs.events(occurred_at,actor,actor_name,module,resource,record_id,reference,action,changes,legacy)
select e.created_at,e.actor_id,p.full_name,'Ordens de serviço','work_order_events',e.id::text,
  'OS #'||w.os_number,'EVENT',jsonb_build_object('event_type',jsonb_build_object('after',e.event_type)) ||
    case when e.event_type in ('status','updated','delivery') and jsonb_typeof(e.details)='object'
    then (select pt_logs.diff('work_orders',jsonb_object_agg(key,value->'from'),jsonb_object_agg(key,value->'to'))
      from jsonb_each(e.details) where value ? 'from' or value ? 'to')
    else '{}'::jsonb end,true
from public.work_order_events e join public.work_orders w on w.id=e.work_order_id left join public.profiles p on p.id=e.actor_id;
revoke all on all functions in schema pt_logs from public,anon,authenticated,service_role;

create function public.admin_activity_log(p_module text default '',p_author text default '',p_action text default '',
  p_from date default null,p_until date default null,p_search text default '',p_page int default 0)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
  if auth.uid() is null or not exists(select from public.profiles where id=auth.uid() and role='admin')
    then raise insufficient_privilege using message='Acesso restrito aos administradores.'; end if;
  if to_regprocedure('public.pt_session_state()') is not null then
    if public.pt_session_state()<>'ok' then raise insufficient_privilege; end if;
  end if;
  if p_page is null or p_page<0 or p_page>10000000 or length(p_search)>100 or p_until<p_from
    then raise exception 'Filtros inválidos.'; end if;
  with filtered as (
    select id,occurred_at,actor,actor_name,module,resource,record_id,reference,action,legacy
    from pt_logs.events e where (p_module='' or module=p_module)
      and (p_author='' or (p_author='system' and actor is null) or actor::text=p_author)
      and (p_action='' or action=p_action)
      and (p_from is null or occurred_at>=p_from::timestamp at time zone 'America/Sao_Paulo')
      and (p_until is null or occurred_at<(p_until+1)::timestamp at time zone 'America/Sao_Paulo')
      and (p_search='' or strpos(lower(concat_ws(' ',reference,record_id,actor_name)),lower(trim(p_search)))>0)
  ), page as (
    select f.*,e.changes from (select * from filtered order by occurred_at desc,id desc limit 25 offset p_page*25) f
      join pt_logs.events e using(id)
  )
  select jsonb_build_object('total',(select count(*) from filtered),
    'rows',coalesce((select jsonb_agg(to_jsonb(x) order by x.occurred_at desc,x.id desc) from page x),'[]'),
    'authors',coalesce((select jsonb_agg(u order by u.name) from (
      select distinct on(actor) actor::text as id,coalesce(nullif(actor_name,''),left(actor::text,8)) as name
      from pt_logs.events where actor is not null order by actor,occurred_at desc,id desc) u),'[]'))
    into result;
  return result;
end $$;
revoke all on function public.admin_activity_log(text,text,text,date,date,text,int) from public,anon;
grant execute on function public.admin_activity_log(text,text,text,date,date,text,int) to authenticated;
notify pgrst,'reload schema';
commit;
