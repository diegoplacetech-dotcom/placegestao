alter table public.profiles
  add column if not exists must_change_password boolean not null default false;

create table if not exists public.user_module_permissions (
  user_id uuid not null references auth.users (id) on delete cascade,
  module_key text not null
    check (module_key in ('overview', 'customers', 'services', 'stock', 'team')),
  access_level text not null default 'none'
    check (access_level in ('none', 'read', 'manage')),
  primary key (user_id, module_key)
);

create table if not exists public.user_data_permissions (
  user_id uuid not null references auth.users (id) on delete cascade,
  data_key text not null
    check (data_key in ('customer_sensitive', 'product_cost')),
  can_view boolean not null default false,
  primary key (user_id, data_key)
);

alter table public.user_module_permissions enable row level security;
alter table public.user_data_permissions enable row level security;

create or replace function public.is_user_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and p.role = 'admin'
      and p.must_change_password = false
  );
$$;

create or replace function public.can_access_module(p_module_key text, p_required_level text default 'read')
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and p.must_change_password = false
      and (
        p.role = 'admin'
        or exists (
          select 1
          from public.user_module_permissions mp
          where mp.user_id = p.id
            and mp.module_key = p_module_key
            and (
              mp.access_level = 'manage'
              or (p_required_level = 'read' and mp.access_level = 'read')
            )
        )
      )
  );
$$;

create or replace function public.can_view_sensitive_data(p_data_key text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and p.must_change_password = false
      and (
        p.role = 'admin'
        or exists (
          select 1
          from public.user_data_permissions dp
          where dp.user_id = p.id
            and dp.data_key = p_data_key
            and dp.can_view
        )
      )
  );
$$;

revoke all on function public.is_user_admin() from public, anon;
revoke all on function public.can_access_module(text, text) from public, anon;
revoke all on function public.can_view_sensitive_data(text) from public, anon;
grant execute on function public.is_user_admin() to authenticated;
grant execute on function public.can_access_module(text, text) to authenticated;
grant execute on function public.can_view_sensitive_data(text) to authenticated;

drop policy if exists "Signed-in users can read profiles" on public.profiles;
create policy "Users can read their profile or team profiles"
  on public.profiles for select to authenticated
  using (id = auth.uid() or public.can_access_module('team', 'read'));
create policy "Admins can update profile roles"
  on public.profiles for update to authenticated
  using (public.is_user_admin())
  with check (public.is_user_admin());

drop policy if exists "Users can read own module permissions" on public.user_module_permissions;
create policy "Users can read own module permissions"
  on public.user_module_permissions for select to authenticated
  using (user_id = auth.uid() or public.is_user_admin());
create policy "Admins can manage module permissions"
  on public.user_module_permissions for all to authenticated
  using (public.is_user_admin())
  with check (public.is_user_admin());

drop policy if exists "Users can read own data permissions" on public.user_data_permissions;
create policy "Users can read own data permissions"
  on public.user_data_permissions for select to authenticated
  using (user_id = auth.uid() or public.is_user_admin());
create policy "Admins can manage data permissions"
  on public.user_data_permissions for all to authenticated
  using (public.is_user_admin())
  with check (public.is_user_admin());

drop policy if exists "Signed-in users can read customers" on public.customers;
drop policy if exists "Signed-in users can create customers" on public.customers;
drop policy if exists "Signed-in users can update customers" on public.customers;
drop policy if exists "Signed-in users can delete customers" on public.customers;
create policy "Users can create customers with module access"
  on public.customers for insert to authenticated
  with check (public.can_access_module('customers', 'manage'));
create policy "Users can update customers with module access"
  on public.customers for update to authenticated
  using (public.can_access_module('customers', 'manage'))
  with check (public.can_access_module('customers', 'manage'));
create policy "Admins can delete customers"
  on public.customers for delete to authenticated
  using (public.is_user_admin());

drop policy if exists "Signed-in users can read products" on public.products;
drop policy if exists "Signed-in users can create products" on public.products;
drop policy if exists "Signed-in users can update products" on public.products;
drop policy if exists "Signed-in users can delete products" on public.products;
create policy "Users can create products with module access"
  on public.products for insert to authenticated
  with check (public.can_access_module('stock', 'manage'));
create policy "Users can update products with module access"
  on public.products for update to authenticated
  using (public.can_access_module('stock', 'manage'))
  with check (public.can_access_module('stock', 'manage'));
create policy "Admins can delete products"
  on public.products for delete to authenticated
  using (public.is_user_admin());

drop policy if exists "Signed-in users can read services" on public.services;
drop policy if exists "Signed-in users can create services" on public.services;
drop policy if exists "Signed-in users can update services" on public.services;
drop policy if exists "Signed-in users can delete services" on public.services;
create policy "Users can create services with module access"
  on public.services for insert to authenticated
  with check (public.can_access_module('services', 'manage'));
create policy "Users can update services with module access"
  on public.services for update to authenticated
  using (public.can_access_module('services', 'manage'))
  with check (public.can_access_module('services', 'manage'));
create policy "Admins can delete services"
  on public.services for delete to authenticated
  using (public.is_user_admin());

revoke select on public.profiles, public.customers, public.products, public.services from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (role) on public.profiles to authenticated;
grant insert, update, delete on public.customers, public.products, public.services to authenticated;
grant select, insert, update, delete on public.user_module_permissions, public.user_data_permissions to authenticated;

create or replace view public.customer_directory
with (security_barrier = true)
as
select
  c.id,
  c.name,
  case when public.can_view_sensitive_data('customer_sensitive') then c.phone else null end as phone,
  case when public.can_view_sensitive_data('customer_sensitive') then c.email else null end as email,
  c.customer_type,
  case when public.can_view_sensitive_data('customer_sensitive') then c.tax_id else null end as tax_id,
  c.trade_name,
  c.created_at
from public.customers c
where public.can_access_module('customers', 'read');

create or replace view public.product_catalog
with (security_barrier = true)
as
select
  p.id,
  p.name,
  p.sku,
  p.category,
  p.stock,
  p.min_stock,
  p.sale_price,
  case when public.can_view_sensitive_data('product_cost') then p.cost_price else null end as cost_price,
  p.barcode,
  p.brand,
  p.model,
  p.unit,
  p.tax_unit,
  p.tax_conversion_factor,
  p.ncm,
  p.cest,
  p.icms_origin,
  p.icms_cst,
  p.icms_csosn,
  p.ipi_cst,
  p.pis_cst,
  p.cofins_cst,
  p.ibs_cbs_cst,
  p.cclasstrib
from public.products p
where public.can_access_module('stock', 'read');

create or replace view public.service_catalog
with (security_barrier = true)
as
select s.id, s.name, s.price
from public.services s
where public.can_access_module('services', 'read');

create or replace view public.team_directory
with (security_barrier = true)
as
select p.id, p.full_name, case when public.is_user_admin() then u.email else null end as email, p.role, p.created_at
from public.profiles p
join auth.users u on u.id = p.id
where public.can_access_module('team', 'read');

revoke all on public.customer_directory, public.product_catalog, public.service_catalog, public.team_directory from public, anon;
grant select on public.customer_directory, public.product_catalog, public.service_catalog, public.team_directory to authenticated;

create or replace function public.configure_team_member(
  p_user_id uuid,
  p_full_name text,
  p_role text,
  p_module_permissions jsonb,
  p_data_permissions jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  module_name text;
  access_name text;
  data_name text;
  can_view_value boolean;
begin
  if not public.is_user_admin() then
    raise exception 'Somente administradores podem configurar a equipe.';
  end if;
  if p_user_id = auth.uid() and p_role <> 'admin' then
    raise exception 'Não é possível remover a própria função de administrador.';
  end if;
  if p_role not in ('admin', 'manager', 'technician', 'sales', 'staff') then
    raise exception 'Função de equipe inválida.';
  end if;
  if p_full_name is null or char_length(trim(p_full_name)) not between 1 and 120 then
    raise exception 'Informe um nome entre 1 e 120 caracteres.';
  end if;
  if not exists (select 1 from public.profiles where id = p_user_id) then
    raise exception 'Usuário não encontrado.';
  end if;

  update public.profiles
  set full_name = trim(p_full_name), role = p_role
  where id = p_user_id;

  foreach module_name in array array['overview', 'customers', 'services', 'stock', 'team']
  loop
    access_name := p_module_permissions ->> module_name;
    if access_name not in ('none', 'read', 'manage') then
      raise exception 'Nível inválido para o módulo %.', module_name;
    end if;
    insert into public.user_module_permissions (user_id, module_key, access_level)
    values (p_user_id, module_name, access_name)
    on conflict (user_id, module_key) do update set access_level = excluded.access_level;
  end loop;

  foreach data_name in array array['customer_sensitive', 'product_cost']
  loop
    if (p_data_permissions ->> data_name) not in ('true', 'false') then
      raise exception 'Permissão de dados inválida para %.', data_name;
    end if;
    can_view_value := (p_data_permissions ->> data_name)::boolean;
    insert into public.user_data_permissions (user_id, data_key, can_view)
    values (p_user_id, data_name, can_view_value)
    on conflict (user_id, data_key) do update set can_view = excluded.can_view;
  end loop;
end;
$$;

revoke all on function public.configure_team_member(uuid, text, text, jsonb, jsonb) from public, anon;
grant execute on function public.configure_team_member(uuid, text, text, jsonb, jsonb) to authenticated;

insert into public.user_module_permissions (user_id, module_key, access_level)
select p.id, module.module_key,
  case
    when p.role = 'admin' then 'manage'
    else 'none'
  end as access_level
from public.profiles p
cross join (
  select 'overview'::text as module_key
  union all select 'customers'
  union all select 'services'
  union all select 'stock'
  union all select 'team'
) as module
on conflict (user_id, module_key) do nothing;

insert into public.user_data_permissions (user_id, data_key, can_view)
select p.id, permission.data_key,
  p.role = 'admin' as can_view
from public.profiles p
cross join (
  select 'customer_sensitive'::text as data_key
  union all select 'product_cost'
) as permission
on conflict (user_id, data_key) do nothing;
