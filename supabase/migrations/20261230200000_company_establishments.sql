create table public.company_establishments (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('headquarters', 'branch')),
  headquarters_id uuid,
  headquarters_kind text generated always as ('headquarters'::text) stored,
  cnpj text not null unique check (public.customer_tax_id_is_valid('company', cnpj)),
  legal_name text not null check (char_length(trim(legal_name)) between 1 and 120),
  trade_name text not null default '' check (char_length(trade_name) <= 120),
  state_registration text not null default '' check (char_length(state_registration) <= 30),
  municipal_registration text not null default '' check (char_length(municipal_registration) <= 30),
  cnae_main text not null default '' check (cnae_main = '' or cnae_main ~ '^[0-9]{7}$'),
  phone text not null default '' check (char_length(phone) <= 30),
  email text not null default '' check (char_length(email) <= 254),
  postal_code text not null default '' check (postal_code = '' or postal_code ~ '^[0-9]{8}$'),
  street text not null default '' check (char_length(street) <= 160),
  number text not null default '' check (char_length(number) <= 20),
  complement text not null default '' check (char_length(complement) <= 100),
  neighborhood text not null default '' check (char_length(neighborhood) <= 100),
  city text not null default '' check (char_length(city) <= 100),
  state text not null default '' check (state = '' or state ~ '^[A-Z]{2}$'),
  ibge_code text not null default '' check (ibge_code = '' or ibge_code ~ '^[0-9]{7}$'),
  tax_regime_crt text not null check (tax_regime_crt in ('1', '2', '3', '4')),
  income_tax_regime text not null default '' check (income_tax_regime in ('', 'real', 'presumido', 'arbitrado', 'outro')),
  ibs_cbs_simples_option text not null default '' check (ibs_cbs_simples_option in ('', 'simples', 'regular')),
  ibs_cbs_option_start date,
  version integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, kind),
  foreign key (headquarters_id, headquarters_kind) references public.company_establishments (id, kind) on delete restrict,
  check ((kind = 'headquarters' and headquarters_id is null) or (kind = 'branch' and headquarters_id is not null)),
  check ((ibs_cbs_simples_option = '' and ibs_cbs_option_start is null)
    or (ibs_cbs_simples_option <> '' and ibs_cbs_option_start is not null)),
  check (ibs_cbs_simples_option = '' or tax_regime_crt in ('1', '2'))
);

create unique index company_establishments_one_headquarters
  on public.company_establishments (kind) where kind = 'headquarters';

create function public.company_establishment_increment_version()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.version := old.version + 1;
  new.updated_at := now();
  return new;
end;
$$;

create trigger company_establishment_version_before_update
before update on public.company_establishments
for each row execute function public.company_establishment_increment_version();

alter table public.company_establishments enable row level security;
create policy "Authenticated users can view establishments"
  on public.company_establishments for select to authenticated
  using (auth.uid() is not null);
create policy "Managers can create establishments"
  on public.company_establishments for insert to authenticated
  with check (auth.uid() is not null and public.current_work_order_role() in ('admin', 'manager'));
create policy "Managers can edit establishments"
  on public.company_establishments for update to authenticated
  using (auth.uid() is not null and public.current_work_order_role() in ('admin', 'manager'))
  with check (auth.uid() is not null and public.current_work_order_role() in ('admin', 'manager'));

revoke all on public.company_establishments from public, anon, authenticated;
grant select on public.company_establishments to authenticated;
grant insert (kind, headquarters_id, cnpj, legal_name, trade_name, state_registration, municipal_registration,
  cnae_main, phone, email, postal_code, street, number, complement, neighborhood, city, state, ibge_code,
  tax_regime_crt, income_tax_regime, ibs_cbs_simples_option, ibs_cbs_option_start)
  on public.company_establishments to authenticated;
grant update (cnpj, legal_name, trade_name, state_registration, municipal_registration, cnae_main,
  phone, email, postal_code, street, number, complement, neighborhood, city, state, ibge_code,
  tax_regime_crt, income_tax_regime, ibs_cbs_simples_option, ibs_cbs_option_start)
  on public.company_establishments to authenticated;
