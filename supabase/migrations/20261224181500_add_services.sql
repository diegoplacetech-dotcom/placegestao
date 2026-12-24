create table if not exists public.services (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 1 and 120),
  price numeric(12, 2) not null check (price >= 0),
  created_at timestamptz not null default now()
);

alter table public.services enable row level security;

drop policy if exists "Signed-in users can read services" on public.services;
create policy "Signed-in users can read services"
  on public.services for select to authenticated using (true);

drop policy if exists "Signed-in users can create services" on public.services;
create policy "Signed-in users can create services"
  on public.services for insert to authenticated with check (true);

drop policy if exists "Signed-in users can update services" on public.services;
create policy "Signed-in users can update services"
  on public.services for update to authenticated using (true) with check (true);

drop policy if exists "Signed-in users can delete services" on public.services;
create policy "Signed-in users can delete services"
  on public.services for delete to authenticated using (true);

grant usage on schema public to authenticated;
grant select, insert, update, delete on public.services to authenticated;
