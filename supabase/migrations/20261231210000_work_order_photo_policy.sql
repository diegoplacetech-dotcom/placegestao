create table public.work_order_settings (
  id integer primary key check (id = 1),
  allow_missing_photos boolean not null default true
);
insert into public.work_order_settings (id) values (1);
alter table public.work_order_settings enable row level security;
revoke all on public.work_order_settings from public, anon, authenticated;
grant select, update (allow_missing_photos) on public.work_order_settings to authenticated;
create policy "Team reads intake settings" on public.work_order_settings for select to authenticated
  using (auth.uid() is not null);
create policy "Managers configure intake" on public.work_order_settings for update to authenticated
  using (auth.uid() is not null and public.current_work_order_role() in ('admin','manager'));

create or replace function public.create_work_order_intake(p_order jsonb, p_customer jsonb, p_secret text, p_photos jsonb)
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
  if jsonb_typeof(p_photos) is distinct from 'array' or jsonb_array_length(p_photos) > 6 then
    raise exception 'Envie no máximo seis fotos de entrada.';
  end if;
  if jsonb_array_length(p_photos) < 6 and not coalesce(
    (select allow_missing_photos from public.work_order_settings where id = 1), false
  ) then
    raise exception 'Envie uma foto de cada face do aparelho.';
  end if;
  if (select count(distinct value ->> 'face') from jsonb_array_elements(p_photos)) <> jsonb_array_length(p_photos) then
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
