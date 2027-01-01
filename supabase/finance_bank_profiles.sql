-- Apply after finance_candidate.sql. Existing account IDs and financial links stay intact.
alter table public.finance_bank_accounts
  add column bank_code text check (bank_code ~ '^[0-9]{3}$'),
  add column bank_name text check (length(trim(bank_name)) between 1 and 100),
  add column ispb text check (ispb ~ '^[0-9]{8}$'),
  add column agency text check (agency ~ '^[0-9]{1,12}$'),
  add column agency_digit text check (agency_digit ~ '^[0-9A-Z]{1,2}$'),
  add column service_point text check (service_point ~ '^[0-9]{1,8}$'),
  add column account_number text check (account_number ~ '^[0-9]{1,24}$'),
  add column account_digit text check (account_digit ~ '^[0-9A-Z]{1,2}$'),
  add column account_type text check (account_type in ('checking','savings','payment')),
  add column holder_name text check (length(trim(holder_name)) between 1 and 120),
  add column holder_document text check (holder_document is null or
    public.customer_tax_id_is_valid(case when length(holder_document)=11 then 'individual' else 'company' end,holder_document)),
  add column billing_contract text check (billing_contract ~ '^[0-9A-Z./-]{1,30}$'),
  add column billing_modality text check (billing_modality ~ '^[0-9]{1,6}$'),
  add column wallet text check (wallet ~ '^[0-9A-Z./-]{1,15}$'),
  add column document_kind text check (document_kind ~ '^[A-Z0-9]{1,8}$'),
  add column api_environment text not null default 'sandbox' check (api_environment in ('sandbox','production')),
  add column revision integer not null default 0,
  add column updated_at timestamptz not null default now(),
  add column updated_by uuid,
  add constraint bank_profile_complete check (bank_code is null or
    (bank_name is not null and agency is not null and account_number is not null and account_type is not null
     and holder_name is not null and holder_document is not null));

create unique index finance_bank_profile_identity on public.finance_bank_accounts
  (bank_code,agency,account_number,coalesce(account_digit,''),account_type)
  where bank_code is not null;

create function public.finance_bank_revision() returns trigger
language plpgsql set search_path='' as $$
begin
  new.updated_at:=now();
  new.updated_by:=auth.uid();
  new.revision:=case when tg_op='INSERT' then 1 else old.revision+1 end;
  return new;
end;
$$;
revoke all on function public.finance_bank_revision() from public,anon,authenticated;
create trigger finance_bank_revision before insert or update on public.finance_bank_accounts
for each row execute function public.finance_bank_revision();

create function public.finance_save_bank_profile(p_id uuid,p_revision integer,p_data jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  v public.finance_bank_accounts%rowtype;
  current_revision integer;
begin
  if public.finance_can_access() is not true then raise exception 'Sem acesso financeiro.'; end if;
  if p_id is null or p_revision is null or jsonb_typeof(p_data) is distinct from 'object' then
    raise exception 'Cadastro bancário inválido.';
  end if;
  if p_data - array['name','is_active','bank_name','bank_code','ispb','agency','agency_digit','service_point',
    'account_number','account_digit','account_type','holder_name','holder_document','billing_contract',
    'billing_modality','wallet','document_kind','api_environment'] <> '{}'::jsonb then
    raise exception 'Campo bancário não permitido.';
  end if;
  select * into v from jsonb_populate_record(null::public.finance_bank_accounts,p_data);
  if v.bank_code is null then raise exception 'Informe o código do banco.'; end if;
  if v.bank_code='756' and v.billing_contract is not null and v.billing_contract !~ '^[0-9]+$' then
    raise exception 'Confira o número do contrato de cobrança Sicoob.';
  end if;
  select revision into current_revision from public.finance_bank_accounts where id=p_id for update;
  if not found then
    if p_revision<>-1 then raise exception 'Conta não encontrada. Atualize a lista.'; end if;
    insert into public.finance_bank_accounts(id,name,is_active) values(p_id,trim(v.name),v.is_active);
  elsif current_revision<>p_revision then
    raise exception 'A conta já foi alterada. Atualize a lista antes de editar.';
  end if;
  update public.finance_bank_accounts set
    name=trim(v.name),is_active=v.is_active,bank_name=trim(v.bank_name),bank_code=v.bank_code,ispb=v.ispb,
    agency=v.agency,agency_digit=v.agency_digit,service_point=v.service_point,
    account_number=v.account_number,account_digit=v.account_digit,account_type=v.account_type,
    holder_name=trim(v.holder_name),holder_document=v.holder_document,billing_contract=v.billing_contract,
    billing_modality=v.billing_modality,wallet=v.wallet,document_kind=v.document_kind,api_environment=v.api_environment
    where id=p_id;
  return p_id;
exception
  when unique_violation then raise exception 'Já existe uma conta com esse nome ou esses dados bancários.';
  when check_violation or not_null_violation then raise exception 'Confira os dados do banco, da conta e do beneficiário.';
end;
$$;
revoke all on function public.finance_save_bank_profile(uuid,integer,jsonb) from public,anon;
grant execute on function public.finance_save_bank_profile(uuid,integer,jsonb) to authenticated;
