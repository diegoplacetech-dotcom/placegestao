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
