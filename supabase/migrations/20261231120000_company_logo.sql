create table public.company_logo (
  id integer primary key check (id = 1),
  image text check (length(image) <= 700000 and image ~ '^data:image/webp;base64,UklGR[A-Za-z0-9+/]+=*$')
);
insert into public.company_logo (id) values (1);
alter table public.company_logo enable row level security;
revoke all on public.company_logo from public, anon, authenticated;
grant select, update (image) on public.company_logo to authenticated;
create policy "Read company logo" on public.company_logo for select to authenticated
  using (auth.uid() is not null);
create policy "Manage company logo" on public.company_logo for update to authenticated
  using (auth.uid() is not null and public.current_work_order_role() in ('admin', 'manager'));
