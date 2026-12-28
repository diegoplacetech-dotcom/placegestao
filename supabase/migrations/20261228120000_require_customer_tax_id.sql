create or replace function public.customer_tax_id_is_valid(p_type text, p_tax_id text)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_values integer[] := '{}';
  v_weights integer[];
  v_sum integer;
  v_remainder integer;
  v_digit integer;
  v_i integer;
  v_length integer;
begin
  if p_type = 'individual' then
    if p_tax_id is null or p_tax_id !~ '^[0-9]{11}$' or p_tax_id ~ '^([0-9])\1{10}$' then
      return false;
    end if;
    v_length := 9;
  elsif p_type = 'company' then
    if p_tax_id is null or p_tax_id !~ '^[A-Z0-9]{12}[0-9]{2}$' or p_tax_id ~ '^([0-9])\1{13}$' then
      return false;
    end if;
    v_length := 12;
  else
    return false;
  end if;

  for v_i in 1..char_length(p_tax_id) loop
    v_values := array_append(v_values, ascii(substr(p_tax_id, v_i, 1)) - 48);
  end loop;
  for v_digit in 1..2 loop
    if p_type = 'company' then
      v_weights := case when v_digit = 1 then array[5,4,3,2,9,8,7,6,5,4,3,2]
        else array[6,5,4,3,2,9,8,7,6,5,4,3,2] end;
    end if;
    v_sum := 0;
    for v_i in 1..(v_length + v_digit - 1) loop
      v_sum := v_sum + v_values[v_i] * case when p_type = 'individual'
        then v_length + v_digit + 1 - v_i else v_weights[v_i] end;
    end loop;
    v_remainder := v_sum % 11;
    v_remainder := case when v_remainder < 2 then 0 else 11 - v_remainder end;
    if v_values[v_length + v_digit] <> v_remainder then return false; end if;
  end loop;
  return true;
end;
$$;

do $$
begin
  if exists (
    select 1 from public.customers where tax_id is not null
    group by customer_type, tax_id having count(*) > 1
  ) then
    raise exception 'Existem clientes com CPF ou CNPJ duplicado. Resolva as duplicidades antes de aplicar esta migration.';
  end if;
end;
$$;

create unique index customers_unique_tax_id
  on public.customers (customer_type, tax_id) where tax_id is not null;

create or replace function public.validate_customer_tax_id()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not public.customer_tax_id_is_valid(new.customer_type, new.tax_id) then
    raise exception 'Informe um CPF ou CNPJ válido para o cliente.' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger customers_validate_tax_id_insert
  before insert on public.customers
  for each row execute function public.validate_customer_tax_id();
create trigger customers_validate_tax_id_update
  before update of tax_id, customer_type on public.customers
  for each row execute function public.validate_customer_tax_id();

create or replace function public.validate_order_or_sale_customer_tax_id()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.customer_id is not null and not exists (
    select 1 from public.customers c
    where c.id = new.customer_id and public.customer_tax_id_is_valid(c.customer_type, c.tax_id)
  ) then
    raise exception 'Atualize o CPF ou CNPJ do cliente antes de continuar.' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger work_orders_validate_customer_tax_id
  before insert or update of customer_id on public.work_orders
  for each row execute function public.validate_order_or_sale_customer_tax_id();
create trigger sales_validate_customer_tax_id
  before insert or update of customer_id on public.sales
  for each row execute function public.validate_order_or_sale_customer_tax_id();

create or replace function public.create_work_order_with_customer(p_order jsonb, p_customer jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_customer_id uuid;
  v_customer_name text;
  v_customer_phone text;
  v_customer_type text;
  v_tax_id text;
begin
  if auth.uid() is null or coalesce(public.current_work_order_role(), '') not in ('admin', 'manager', 'sales', 'staff', 'attendant') then
    raise exception 'Seu perfil não pode abrir ordens de serviço.';
  end if;
  if jsonb_typeof(p_order) is distinct from 'object' or jsonb_typeof(p_customer) is distinct from 'object' then
    raise exception 'Informe os dados da ordem e do cliente.';
  end if;
  v_customer_name := trim(coalesce(p_customer ->> 'name', ''));
  v_customer_phone := trim(coalesce(p_customer ->> 'phone', ''));
  v_customer_type := p_customer ->> 'customer_type';
  v_tax_id := p_customer ->> 'tax_id';
  if char_length(v_customer_name) not between 1 and 120 then
    raise exception 'O nome do cliente deve conter de 1 a 120 caracteres.';
  end if;
  if char_length(v_customer_phone) not between 1 and 30 then
    raise exception 'O telefone do cliente deve conter de 1 a 30 caracteres.';
  end if;
  if not public.customer_tax_id_is_valid(v_customer_type, v_tax_id) then
    raise exception 'Informe um CPF ou CNPJ válido para o cliente.';
  end if;
  insert into public.customers (name, phone, customer_type, tax_id)
  values (v_customer_name, v_customer_phone, v_customer_type, v_tax_id)
  returning id into v_customer_id;
  return public.create_work_order(p_order || jsonb_build_object('customer_id', v_customer_id));
end;
$$;
