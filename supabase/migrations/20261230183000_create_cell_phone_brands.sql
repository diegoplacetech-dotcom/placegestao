create table public.cell_phone_brands (
  id uuid primary key default gen_random_uuid(),
  name text not null check (name = trim(name) and char_length(name) between 1 and 120),
  created_at timestamptz not null default now()
);

create unique index cell_phone_brands_name_key on public.cell_phone_brands (lower(name));

alter table public.cell_phone_brands enable row level security;

create policy "Work order team can read cell phone brands"
  on public.cell_phone_brands for select to authenticated
  using (public.work_order_can_read());

create policy "Work order team can create cell phone brands"
  on public.cell_phone_brands for insert to authenticated
  with check (public.work_order_can_edit());

grant select, insert on public.cell_phone_brands to authenticated;
