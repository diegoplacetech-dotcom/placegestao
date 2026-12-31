alter table public.company_establishments
  add constraint company_headquarters_state_registration_required
  check (kind <> 'headquarters' or state_registration ~ '[^[:space:]]') not valid;
