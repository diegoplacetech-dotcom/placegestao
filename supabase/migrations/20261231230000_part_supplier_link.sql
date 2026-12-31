alter table public.work_order_parts add column supplier_id uuid references public.suppliers(id) on delete restrict;
create index work_order_parts_supplier_idx on public.work_order_parts(supplier_id);

-- Historical requests keep their original text until a supplier is selected.
create function public.validate_part_supplier() returns trigger
language plpgsql set search_path = '' as $$
begin
  select name into new.supplier from public.suppliers
    where id = new.supplier_id and is_active for share;
  if not found then raise exception 'Selecione um fornecedor cadastrado e ativo.'; end if;
  return new;
end;
$$;
revoke all on function public.validate_part_supplier() from public, anon, authenticated;
create trigger validate_part_supplier before insert or update of supplier_id, supplier
on public.work_order_parts for each row execute function public.validate_part_supplier();

create or replace function public.order_requested_part(p_part_id uuid, p_product_id uuid, p_supplier text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or public.work_order_can_read() is not true then raise exception 'Sem permissão para comprar peças.'; end if;
  if p_product_id is null then raise exception 'Confira o produto.'; end if;
  update public.work_order_parts set status='ordered', ordered_at=now(), supplier_id=nullif(trim(p_supplier),'')::uuid, product_id=p_product_id
    where id=p_part_id and status='requested' and (product_id is null or product_id=p_product_id);
  if not found then raise exception 'A solicitação mudou. Atualize a lista.'; end if;
end;
$$;
