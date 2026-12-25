alter table public.work_order_attachments
  add column if not exists device_face text not null default 'other'
  check (device_face in ('front', 'back', 'left', 'right', 'top', 'bottom', 'other'));

create or replace function public.create_work_order_with_customer(
  p_order jsonb,
  p_customer jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_customer_id uuid;
  v_customer_name text;
  v_customer_phone text;
begin
  if auth.uid() is null
    or public.current_work_order_role() not in ('admin', 'manager', 'sales', 'staff', 'attendant') then
    raise exception 'Seu perfil não pode abrir ordens de serviço.';
  end if;
  if jsonb_typeof(p_order) is distinct from 'object'
    or jsonb_typeof(p_customer) is distinct from 'object' then
    raise exception 'Informe os dados da ordem e do cliente.';
  end if;

  v_customer_name := trim(coalesce(p_customer ->> 'name', ''));
  v_customer_phone := trim(coalesce(p_customer ->> 'phone', ''));
  if char_length(v_customer_name) not between 1 and 120 then
    raise exception 'O nome do cliente deve conter de 1 a 120 caracteres.';
  end if;
  if char_length(v_customer_phone) not between 1 and 30 then
    raise exception 'O telefone do cliente deve conter de 1 a 30 caracteres.';
  end if;

  insert into public.customers (name, phone)
  values (v_customer_name, v_customer_phone)
  returning id into v_customer_id;

  return public.create_work_order(
    p_order || jsonb_build_object('customer_id', v_customer_id)
  );
end;
$$;

revoke all on function public.create_work_order_with_customer(jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.create_work_order_with_customer(jsonb, jsonb) to authenticated;

alter function public.create_work_order(jsonb)
  set search_path = pg_catalog, extensions;
alter function public.create_work_order_tracking_link(uuid)
  set search_path = pg_catalog, extensions;
alter function public.get_public_work_order_status(text)
  set search_path = pg_catalog, extensions;
