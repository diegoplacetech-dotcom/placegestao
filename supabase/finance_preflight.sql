-- Somente leitura. Uma contagem diferente de zero exige investigação antes da implantação.
with checks as (
  select 'os_parcelas_acima_do_orcamento' as verificacao, count(*)::bigint as ocorrencias
  from public.work_orders o
  where (select coalesce(sum(p.amount), 0) from public.work_order_payments p where p.work_order_id = o.id)
    > (select coalesce(sum(greatest(0, i.quantity * i.unit_price - i.discount_amount)), 0)
       from public.work_order_items i where i.work_order_id = o.id)
  union all
  select 'pagamentos_de_venda_invalidos', count(*)
  from public.sale_payments p
  where p.payment_method not in ('boleto', 'store_credit')
    and (p.amount = 'NaN'::numeric or p.settled_amount = 'NaN'::numeric
      or p.created_at::date not between date '1900-01-01' and date '9999-12-31')
  union all
  select 'parcelas_de_venda_invalidas', count(*)
  from public.accounts_receivable r
  where r.amount = 'NaN'::numeric
    or r.created_at::date not between date '1900-01-01' and date '9999-12-31'
    or r.due_date not between date '1900-01-01' and date '9999-12-31'
    or (r.status = 'paid' and (r.paid_at is null
      or r.paid_at::date not between date '1900-01-01' and date '9999-12-31'))
  union all
  select 'parcelas_de_os_invalidas', count(*)
  from public.work_order_payments p
  where p.amount = 'NaN'::numeric
    or p.created_at::date not between date '1900-01-01' and date '9999-12-31'
    or coalesce(p.due_at, p.received_at::date) not between date '1900-01-01' and date '9999-12-31'
    or (p.payment_status = 'paid' and (p.paid_at is null
      or p.paid_at::date not between date '1900-01-01' and date '9999-12-31'))
  union all
  select 'objetos_financeiros_existentes', count(*)
  from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname in (
    'finance_entries', 'finance_categories', 'finance_bank_accounts', 'finance_cost_centers',
    'finance_settlements', 'finance_reversals', 'finance_adjustments', 'finance_entry_history',
    'finance_allocations', 'finance_allocation_history', 'finance_series', 'finance_series_adjustments',
    'finance_entry_edits', 'finance_attachments', 'finance_series_edits'
  )
  union all
  select 'bucket_financeiro_existente', count(*) from storage.buckets where id = 'finance-attachments'
  union all
  select 'funcao_dashboard_reservada_existente',
    case when to_regprocedure('public.work_order_dashboard_without_finance()') is null then 0 else 1 end
)
select verificacao, ocorrencias from checks order by verificacao;
