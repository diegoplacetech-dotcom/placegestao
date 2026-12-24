alter table public.customers
  add column customer_type text not null default 'individual',
  add column tax_id text,
  add column trade_name text,
  add column state_registration text,
  add column municipal_registration text,
  add column icms_registration_status text,
  add column postal_code text,
  add column street text,
  add column number text,
  add column complement text,
  add column neighborhood text,
  add column city text,
  add column state text,
  add column ibge_code text,
  add constraint customers_customer_type_check
    check (customer_type in ('individual', 'company')),
  add constraint customers_tax_id_format_check
    check (
      (customer_type = 'individual' and (tax_id is null or tax_id ~ '^[0-9]{11}$'))
      or
      (customer_type = 'company' and tax_id is not null and tax_id ~ '^[A-Z0-9]{12}[0-9]{2}$')
    ),
  add constraint customers_icms_registration_status_check
    check (icms_registration_status is null or icms_registration_status in ('taxpayer', 'exempt', 'non_taxpayer')),
  add constraint customers_postal_code_format_check
    check (postal_code is null or postal_code ~ '^[0-9]{8}$'),
  add constraint customers_state_format_check
    check (state is null or state ~ '^[A-Z]{2}$'),
  add constraint customers_ibge_code_format_check
    check (ibge_code is null or ibge_code ~ '^[0-9]{7}$'),
  add constraint customers_fiscal_text_lengths_check
    check (
      (trade_name is null or char_length(trade_name) <= 120)
      and (state_registration is null or char_length(state_registration) <= 30)
      and (municipal_registration is null or char_length(municipal_registration) <= 30)
      and (street is null or char_length(street) <= 160)
      and (number is null or char_length(number) <= 20)
      and (complement is null or char_length(complement) <= 100)
      and (neighborhood is null or char_length(neighborhood) <= 100)
      and (city is null or char_length(city) <= 100)
    );
