drop policy if exists "Administrators can assign work order roles" on public.profiles;

create policy "Administrators and managers can assign roles"
  on public.profiles for update to authenticated
  using (
    public.current_work_order_role() = 'admin'
    or (public.current_work_order_role() = 'manager' and role <> 'admin')
  )
  with check (
    public.current_work_order_role() = 'admin'
    or (public.current_work_order_role() = 'manager' and role <> 'admin')
  );

create function public.team_pending_role_is_safe()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select not exists (
    select 1 from pg_catalog.pg_roles where rolname = 'placetech_password_setup'
  )
$$;

revoke all on function public.team_pending_role_is_safe() from public, anon, authenticated;
grant execute on function public.team_pending_role_is_safe() to service_role;

create table public.team_user_setups (
  user_id uuid primary key references auth.users(id) on delete cascade
);
alter table public.team_user_setups enable row level security;
revoke all on public.team_user_setups from public, anon, authenticated;
grant select on public.team_user_setups to service_role;

create function public.team_finish_user_creation(p_actor uuid, p_user uuid, p_role text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_role text;
begin
  select role into v_actor_role from public.profiles where id = p_actor for update;
  if v_actor_role not in ('admin', 'manager') or v_actor_role is null then
    raise exception 'Seu perfil não pode cadastrar usuários.';
  end if;
  if p_role not in ('admin', 'manager', 'technician', 'sales', 'staff', 'attendant', 'finance')
    or p_role is null or (p_role = 'admin' and v_actor_role <> 'admin') then
    raise exception 'Função não permitida.';
  end if;
  if not exists (select 1 from auth.users where id = p_user and role = 'placetech_password_setup') then
    raise exception 'A conta não está aguardando configuração.';
  end if;
  update public.profiles set role = p_role where id = p_user;
  if not found then
    raise exception 'Perfil não encontrado.';
  end if;
  insert into public.team_user_setups(user_id) values (p_user);
end;
$$;
revoke all on function public.team_finish_user_creation(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.team_finish_user_creation(uuid, uuid, text) to service_role;
