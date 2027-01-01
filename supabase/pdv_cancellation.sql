-- Aplicar após instalação do financeiro. Não remove vendas, recebimentos ou parcelas.
begin;
alter table public.sales
  add column cancelled_at timestamptz,
  add column cancelled_by uuid references auth.users(id),
  add column cancellation_requested_by uuid references auth.users(id),
  add column cancellation_reason text,
  add column reversed_amount numeric(12,2),
  add constraint sale_cancellation_fields check (
    (cancelled_at is null and cancelled_by is null and cancellation_requested_by is null and cancellation_reason is null and reversed_amount is null)
    or (cancelled_at is not null and cancelled_by is not null and cancellation_requested_by is not null and cancellation_reason is not null
        and length(trim(cancellation_reason)) between 1 and 500 and reversed_amount is not null and reversed_amount>=0));
create index sales_history on public.sales(created_at desc,id);
alter table public.accounts_receivable
  drop constraint accounts_receivable_status_check,
  drop constraint accounts_receivable_check,
  add constraint accounts_receivable_status_check check(status in ('pending','paid','cancelled')),
  add constraint accounts_receivable_check check((status='paid' and paid_at is not null)
    or (status in ('pending','cancelled') and paid_at is null));

create schema pdv_private;
revoke all on schema pdv_private from public,anon,authenticated;
create table pdv_private.attempts(actor uuid primary key,started timestamptz not null,attempts integer not null);
create table pdv_private.used_sessions(session_id uuid primary key, sale_id uuid not null unique);
alter table pdv_private.attempts enable row level security;
alter table pdv_private.used_sessions enable row level security;
revoke all on pdv_private.attempts,pdv_private.used_sessions from public,anon,authenticated;
create table pdv_private.confirmations(
  actor uuid primary key,
  sale_id uuid not null,
  original_session uuid not null,
  challenge uuid not null unique,
  issued_at timestamptz not null,
  received numeric not null, outstanding numeric not null
);
alter table pdv_private.confirmations enable row level security;
revoke all on pdv_private.confirmations from public,anon,authenticated;

create function pdv_private.authorize_cancel(preview boolean default false) returns uuid
language plpgsql security definer set search_path='' as $$
declare sid uuid:=(auth.jwt()->>'session_id')::uuid; permitted boolean;
begin
  if auth.uid() is null or not exists(select from public.profiles where id=auth.uid() and (role in ('admin','manager') or (preview and role='sales')))
    or not exists(select from auth.sessions where user_id=auth.uid() and id=sid and (not_after is null or not_after>now()))
  then raise exception 'Somente administradores e gerentes autorizam cancelamentos. Vendedores podem solicitar.'; end if;
  if to_regprocedure('pt_security.allowed(text,text)') is not null then
    if preview and exists(select from public.profiles where id=auth.uid() and role='sales') then
      execute 'select pt_security.allowed(''sales'',''view'')' into permitted;
    else
      execute 'select pt_security.allowed(''sales'',''delete'') and pt_security.allowed(''finance'',''approve'')' into permitted;
    end if;
    if permitted is not true then raise exception 'Sem permissão para cancelar ou estornar.'; end if;
  end if;
  return sid;
end $$;

create function pdv_private.entries(sid uuid) returns setof uuid
language sql stable security definer set search_path='' as $$
  select e.id from public.finance_entries e
    join public.sale_payments p on e.source_type='sale_payment' and e.source_id=p.id where p.sale_id=sid
  union all
  select e.id from public.finance_entries e
    join public.accounts_receivable r on e.source_type='sale_receivable' and e.source_id=r.id where r.sale_id=sid
$$;

create function public.preview_pdv_cancellation(p_sale_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare sid uuid:=pdv_private.authorize_cancel(true); c pdv_private.confirmations%rowtype;
begin
  if not exists(select from public.sales where id=p_sale_id and cancelled_at is null
    and nfce_status in ('not_requested','awaiting_provider','rejected','cancelled'))
    then raise exception 'Venda indisponível, cancelada ou com situação fiscal que exige conferência.'; end if;
  insert into pdv_private.confirmations(actor,sale_id,original_session,challenge,issued_at,received,outstanding)
    select auth.uid(),p_sale_id,sid,gen_random_uuid(),clock_timestamp(),coalesce(sum(settled_amount),0),
      coalesce(sum(amount-settled_amount),0)
    from public.finance_entries where id in (select pdv_private.entries(p_sale_id)) and cancelled_at is null
    on conflict(actor) do update set sale_id=excluded.sale_id,original_session=excluded.original_session,
      challenge=excluded.challenge,issued_at=excluded.issued_at,received=excluded.received,outstanding=excluded.outstanding
    returning * into c;
  return jsonb_build_object('challenge',c.challenge,'received',c.received,'outstanding',c.outstanding,
    'admins',(select jsonb_agg(jsonb_build_object('id',id,'name',full_name) order by full_name,id)
      from public.profiles where role='admin'));
end $$;

-- Somente a função de servidor pode resolver o e-mail de um administrador.
create function public.pdv_approval_target(p_actor uuid,p_session uuid,p_sale_id uuid,p_challenge uuid,p_admin uuid)
returns text language plpgsql security definer set search_path='' as $$
declare n int;
begin
  if not exists(select from pdv_private.confirmations c join public.profiles p on p.id=c.actor
    join auth.sessions s on s.id=c.original_session and s.user_id=c.actor
    where c.actor=p_actor and p.role='sales' and c.original_session=p_session and c.sale_id=p_sale_id
      and c.challenge=p_challenge and c.issued_at>clock_timestamp()-interval '5 minutes'
      and (s.not_after is null or s.not_after>now())) then return null; end if;
  insert into pdv_private.attempts as t values(p_actor,now(),1)
    on conflict(actor) do update set
    started=case when t.started<now()-interval '1 minute' then now() else t.started end,
    attempts=case when t.started<now()-interval '1 minute' then 1 else least(t.attempts+1,6) end
    returning attempts into n;
  if n>5 then return null; end if;
  return (select u.email from auth.users u join public.profiles p on p.id=u.id
    where p.id=p_admin and p.role='admin');
end $$;
revoke all on function public.pdv_approval_target(uuid,uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.pdv_approval_target(uuid,uuid,uuid,uuid,uuid) to service_role;

create function public.cancel_pdv_sale(p_sale_id uuid,p_reason text,p_challenge uuid,p_password_session uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  sid uuid:=pdv_private.authorize_cancel();
  c pdv_private.confirmations%rowtype; sale public.sales%rowtype;
  ids uuid[]; paid numeric; outstanding numeric; settlement record; expected int;
begin
  if length(trim(coalesce(p_reason,''))) not between 1 and 500 then raise exception 'Informe o motivo do cancelamento.'; end if;
  select * into c from pdv_private.confirmations where sale_id=p_sale_id
    and challenge=p_challenge and issued_at>clock_timestamp()-interval '5 minutes' for update;
  if not found then raise exception 'Confirme novamente a venda e sua senha.'; end if;
  if c.actor=auth.uid() then
    if c.original_session<>sid or p_password_session is null or p_password_session=sid then
      raise exception 'Confirme novamente a venda e sua senha.'; end if;
  else
    if p_password_session is not null or not exists(select from public.profiles where id=auth.uid() and role='admin')
      or (coalesce(auth.jwt()->>'aal','')<>'aal2' and exists(
        select from auth.mfa_factors where user_id=auth.uid() and status='verified'))
      or not exists(select from public.profiles p join auth.sessions s on s.user_id=p.id
        where p.id=c.actor and p.role='sales' and s.id=c.original_session and (s.not_after is null or s.not_after>now()))
    then raise exception 'A solicitação do vendedor exige autorização de administrador.'; end if;
    p_password_session:=sid;
  end if;
  if not exists(
    select from auth.sessions s join auth.mfa_amr_claims a on a.session_id=s.id
      where s.id=p_password_session and s.user_id=auth.uid() and s.created_at>c.issued_at
        and a.authentication_method='password' and (s.not_after is null or s.not_after>now())
  ) then raise exception 'Confirme novamente a venda e sua senha.'; end if;
  insert into pdv_private.used_sessions values(p_password_session,p_sale_id);

  -- A baixa financeira também bloqueia primeiro os títulos e depois a venda.
  select array_agg(id order by id) into ids from pdv_private.entries(p_sale_id) as ids(id);
  perform 1 from public.finance_entries where id=any(ids) order by id for update;
  select * into sale from public.sales where id=p_sale_id for update;
  if not found or sale.cancelled_at is not null then raise exception 'Venda já cancelada ou não encontrada.'; end if;
  if sale.nfce_status in ('processing','authorized') then raise exception 'Confira o cancelamento fiscal antes de prosseguir.'; end if;
  select sum(case when payment_method in ('store_credit','boleto') then installment_count else 1 end)
    into expected from public.sale_payments where sale_id=p_sale_id;
  if coalesce(cardinality(ids),0)=0 or cardinality(ids) is distinct from expected then
    raise exception 'Há divergência entre pagamentos e títulos. Confira o financeiro.'; end if;
  select coalesce(sum(settled_amount),0),coalesce(sum(amount-settled_amount),0) into paid,outstanding
    from public.finance_entries where id=any(ids) and cancelled_at is null;
  if paid<>c.received or outstanding<>c.outstanding then raise exception 'Os saldos mudaram. Confira novamente a venda.'; end if;
  if not exists(select from public.sale_items where sale_id=p_sale_id) or
    exists(select from public.sale_items where sale_id=p_sale_id and product_id is null)
    then raise exception 'Há itens sem vínculo com o estoque. Confira os produtos.'; end if;
  for settlement in select s.id from public.finance_settlements s
    where s.entry_id=any(ids) and not exists(select from public.finance_reversals r where r.settlement_id=s.id)
    order by s.id loop
    perform public.finance_reverse(gen_random_uuid(),settlement.id,trim(p_reason));
  end loop;
  update public.finance_entries set cancelled_at=now(),cancelled_by=auth.uid(),
    cancellation_request_id=gen_random_uuid(),cancellation_reason=trim(p_reason)
    where id=any(ids) and cancelled_at is null;
  update public.accounts_receivable set status='cancelled',paid_at=null where sale_id=p_sale_id;
  perform 1 from public.products where id in (select product_id from public.sale_items where sale_id=p_sale_id)
    order by id for update;
  update public.products p set stock=p.stock+items.qty from (
    select product_id,sum(quantity) qty from public.sale_items where sale_id=p_sale_id group by product_id
  ) items where p.id=items.product_id;
  update public.sales set cancelled_at=now(),cancelled_by=auth.uid(),cancellation_reason=trim(p_reason),
    cancellation_requested_by=c.actor,reversed_amount=paid where id=p_sale_id;
  delete from pdv_private.confirmations where actor=c.actor;
  return p_sale_id;
end $$;
revoke all on all functions in schema pdv_private from public,anon,authenticated;
revoke all on function public.preview_pdv_cancellation(uuid),public.cancel_pdv_sale(uuid,text,uuid,uuid) from public,anon;
grant execute on function public.preview_pdv_cancellation(uuid),public.cancel_pdv_sale(uuid,text,uuid,uuid) to authenticated;
notify pgrst,'reload schema';
commit;
