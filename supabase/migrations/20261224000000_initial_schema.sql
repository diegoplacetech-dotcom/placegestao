create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text not null default '',
  role text not null default 'staff'
    check (role in ('admin', 'manager', 'technician', 'sales', 'staff')),
  created_at timestamptz not null default now()
);

create table if not exists public.customers (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 1 and 120),
  phone text not null check (char_length(trim(phone)) between 1 and 30),
  email text check (email is null or char_length(email) <= 254),
  created_at timestamptz not null default now()
);

create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 1 and 120),
  sku text not null unique check (char_length(trim(sku)) between 1 and 40),
  category text not null check (char_length(trim(category)) between 1 and 60),
  stock integer not null default 0 check (stock >= 0),
  min_stock integer not null default 0 check (min_stock >= 0),
  sale_price numeric(12, 2) not null default 0 check (sale_price >= 0),
  created_at timestamptz not null default now()
);

create or replace function public.create_profile_for_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, full_name)
  values (
    new.id,
    coalesce(
      nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
      split_part(new.email, '@', 1),
      'Usuário'
    )
  );
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.create_profile_for_new_user();

insert into public.profiles (id, full_name)
select
  id,
  coalesce(
    nullif(trim(raw_user_meta_data ->> 'full_name'), ''),
    split_part(email, '@', 1),
    'Usuário'
  )
from auth.users
on conflict (id) do nothing;

alter table public.profiles enable row level security;
alter table public.customers enable row level security;
alter table public.products enable row level security;

create policy "Signed-in users can read profiles"
  on public.profiles for select to authenticated using (true);

create policy "Signed-in users can read customers"
  on public.customers for select to authenticated using (true);
create policy "Signed-in users can create customers"
  on public.customers for insert to authenticated with check (true);
create policy "Signed-in users can update customers"
  on public.customers for update to authenticated using (true) with check (true);
create policy "Signed-in users can delete customers"
  on public.customers for delete to authenticated using (true);

create policy "Signed-in users can read products"
  on public.products for select to authenticated using (true);
create policy "Signed-in users can create products"
  on public.products for insert to authenticated with check (true);
create policy "Signed-in users can update products"
  on public.products for update to authenticated using (true) with check (true);
create policy "Signed-in users can delete products"
  on public.products for delete to authenticated using (true);

grant usage on schema public to authenticated;
grant select on public.profiles to authenticated;
grant select, insert, update, delete on public.customers, public.products to authenticated;
