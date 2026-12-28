-- Draft: not ready to apply; requires integration and production-safety review.
create table public.finance_attachments (
  id uuid primary key default gen_random_uuid(),
  entry_id uuid not null references public.finance_entries(id) on delete restrict,
  object_path text not null unique,
  file_name text not null check (char_length(trim(file_name)) between 1 and 255),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);
alter table public.finance_attachments enable row level security;
create policy "Finance users read attachments" on public.finance_attachments for select to authenticated using (public.finance_can_access());
revoke all on public.finance_attachments from public, anon, authenticated;
grant select on public.finance_attachments to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('finance-attachments', 'finance-attachments', false, 10485760, array['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);

create policy "Finance users read private attachments" on storage.objects for select to authenticated
  using (bucket_id = 'finance-attachments' and public.finance_can_access());
create policy "Finance users upload private attachments" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'finance-attachments' and public.finance_can_access()
    and split_part(name, '/', 2) = auth.uid()::text
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|jpg|png|webp)$'
    and exists (select 1 from public.finance_entries e where e.id::text = split_part(storage.objects.name, '/', 1) and e.cancelled_at is null)
  );
create function public.finance_register_attachment(p_entry_id uuid, p_object_path text, p_file_name text)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_existing public.finance_attachments%rowtype;
  v_id uuid;
begin
  if not public.finance_can_access() then raise exception 'Seu perfil não pode anexar documentos.'; end if;
  if p_entry_id is null or char_length(trim(coalesce(p_file_name, ''))) not between 1 and 255
    or p_object_path is null or split_part(p_object_path, '/', 1) <> p_entry_id::text
    or split_part(p_object_path, '/', 2) <> auth.uid()::text
    or p_object_path !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|jpg|png|webp)$' then
    raise exception 'Informe um arquivo e um lançamento válidos.';
  end if;
  perform 1 from public.finance_entries where id = p_entry_id and cancelled_at is null for update;
  if not found then raise exception 'Lançamento não encontrado ou cancelado.'; end if;
  select * into v_existing from public.finance_attachments where object_path = p_object_path;
  if found then
    if v_existing.entry_id <> p_entry_id or v_existing.created_by <> auth.uid() or v_existing.file_name <> trim(p_file_name) then
      raise exception 'Este arquivo já foi registrado em outra operação.';
    end if;
    return v_existing.id;
  end if;
  if not exists (select 1 from storage.objects where bucket_id = 'finance-attachments' and name = p_object_path) then
    raise exception 'Arquivo não encontrado no armazenamento.';
  end if;
  insert into public.finance_attachments (entry_id, object_path, file_name, created_by)
  values (p_entry_id, p_object_path, trim(p_file_name), auth.uid()) returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.finance_register_attachment(uuid, text, text) from public, anon;
grant execute on function public.finance_register_attachment(uuid, text, text) to authenticated;
