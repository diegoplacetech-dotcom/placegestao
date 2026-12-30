create table public.work_order_device_access (
  work_order_id uuid primary key references public.work_orders(id) on delete cascade,
  unlock_type text not null check (unlock_type in ('pattern', 'alphanumeric')),
  secret text not null check (char_length(secret) between 1 and 200)
);

alter table public.work_order_device_access enable row level security;
revoke all on public.work_order_device_access from public, anon, authenticated;

create function public.create_work_order_intake(p_order jsonb, p_customer jsonb, p_secret text, p_photos jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
  v_type text := p_order #>> '{customer_authorizations,device_unlock_type}';
  v_photo jsonb;
begin
  if auth.uid() is null or coalesce(public.current_work_order_role(), '') not in ('admin', 'manager', 'sales', 'staff', 'attendant') then
    raise exception 'Seu perfil não pode abrir ordens de serviço.';
  end if;
  if v_type in ('pattern', 'alphanumeric') then
    if coalesce((p_order #>> '{customer_authorizations,device_unlock_authorized}')::boolean, false) is not true then
      raise exception 'O cliente deve autorizar o registro da senha.';
    end if;
    if p_secret is null or char_length(p_secret) not between 1 and 200 then
      raise exception 'Informe a senha do aparelho.';
    end if;
    if v_type = 'pattern' and (p_secret !~ '^[1-9]{4,9}$' or
      (select count(distinct c) from regexp_split_to_table(p_secret, '') as c) <> char_length(p_secret)) then
      raise exception 'Informe um padrão válido com pelo menos quatro pontos.';
    end if;
  elsif p_secret is not null then
    raise exception 'Tipo de bloqueio inválido.';
  end if;
  if jsonb_typeof(p_photos) is distinct from 'array' or jsonb_array_length(p_photos) <> 6 then
    raise exception 'Envie uma foto de cada face do aparelho.';
  end if;
  if (select count(distinct value ->> 'face') from jsonb_array_elements(p_photos)) <> 6 then
    raise exception 'Envie uma foto diferente para cada face do aparelho.';
  end if;
  for v_photo in select value from jsonb_array_elements(p_photos) loop
    if coalesce(v_photo ->> 'face', '') not in ('front', 'back', 'left', 'right', 'top', 'bottom')
      or coalesce(v_photo ->> 'path', '') not like auth.uid()::text || '/intake/%'
      or coalesce(v_photo ->> 'file_name', '') = ''
      or coalesce(v_photo ->> 'content_type', '') not like 'image/%'
      or not exists (
        select 1 from storage.objects o where o.bucket_id = 'work-order-photos'
          and o.name = v_photo ->> 'path'
      ) then
      raise exception 'Uma das fotos de entrada é inválida ou não foi enviada.';
    end if;
  end loop;
  if p_customer is null then
    v_result := public.create_work_order(p_order);
  else
    v_result := public.create_work_order_with_customer(p_order, p_customer);
  end if;
  if p_secret is not null then
    insert into public.work_order_device_access(work_order_id, unlock_type, secret)
    values ((v_result ->> 'id')::uuid, v_type, p_secret);
  end if;
  for v_photo in select value from jsonb_array_elements(p_photos) loop
    insert into public.work_order_attachments
      (work_order_id, object_path, file_name, content_type, photo_stage, device_face, created_by)
    values
      ((v_result ->> 'id')::uuid, v_photo ->> 'path', v_photo ->> 'file_name',
       v_photo ->> 'content_type', 'entry', v_photo ->> 'face', auth.uid());
  end loop;
  return v_result;
end;
$$;

create function public.get_work_order_device_access(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_access public.work_order_device_access%rowtype;
begin
  if auth.uid() is null or not exists (
    select 1 from public.work_orders w where w.id = p_order_id
      and w.delivery_status <> 'delivered'
      and (public.current_work_order_role() in ('admin', 'manager')
        or (public.current_work_order_role() = 'technician' and w.technician_id = auth.uid()))
  ) then
    raise exception 'Seu perfil não pode consultar a senha desta OS.';
  end if;
  select * into v_access from public.work_order_device_access where work_order_id = p_order_id;
  if not found then return null; end if;
  return jsonb_build_object('type', v_access.unlock_type, 'secret', v_access.secret);
end;
$$;

create function public.remove_delivered_work_order_device_access()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.delivery_status = 'delivered' then
    delete from public.work_order_device_access where work_order_id = new.id;
  end if;
  return new;
end;
$$;

create trigger work_order_remove_device_access_on_delivery
after update of delivery_status on public.work_orders
for each row execute function public.remove_delivered_work_order_device_access();

create policy "Users can remove their unlinked intake photos"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'work-order-photos'
    and name like auth.uid()::text || '/intake/%'
    and not exists (select 1 from public.work_order_attachments a where a.object_path = name)
  );

revoke all on function public.create_work_order_intake(jsonb, jsonb, text, jsonb) from public, anon;
revoke all on function public.get_work_order_device_access(uuid) from public, anon;
grant execute on function public.create_work_order_intake(jsonb, jsonb, text, jsonb) to authenticated;
grant execute on function public.get_work_order_device_access(uuid) to authenticated;
