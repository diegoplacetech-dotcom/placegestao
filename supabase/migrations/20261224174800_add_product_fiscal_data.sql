alter table public.products
  add column if not exists cost_price numeric(12, 2) not null default 0
    check (cost_price >= 0),
  add column if not exists barcode text
    check (barcode is null or barcode ~ '^([0-9]{8}|[0-9]{12}|[0-9]{13}|[0-9]{14})$'),
  add column if not exists brand text
    check (brand is null or char_length(brand) <= 80),
  add column if not exists model text
    check (model is null or char_length(model) <= 80),
  add column if not exists unit text not null default 'UN'
    check (char_length(trim(unit)) between 1 and 6),
  add column if not exists tax_unit text not null default 'UN'
    check (char_length(trim(tax_unit)) between 1 and 6),
  add column if not exists tax_conversion_factor numeric(14, 6) not null default 1
    check (tax_conversion_factor > 0),
  add column if not exists ncm text
    check (ncm is null or ncm ~ '^[0-9]{8}$'),
  add column if not exists cest text
    check (cest is null or cest ~ '^[0-9]{7}$'),
  add column if not exists icms_origin smallint
    check (icms_origin is null or icms_origin between 0 and 8),
  add column if not exists icms_cst text
    check (icms_cst is null or icms_cst ~ '^[0-9]{2}$'),
  add column if not exists icms_csosn text
    check (icms_csosn is null or icms_csosn ~ '^[0-9]{3}$'),
  add column if not exists ipi_cst text
    check (ipi_cst is null or ipi_cst ~ '^[0-9]{2}$'),
  add column if not exists pis_cst text
    check (pis_cst is null or pis_cst ~ '^[0-9]{2}$'),
  add column if not exists cofins_cst text
    check (cofins_cst is null or cofins_cst ~ '^[0-9]{2}$'),
  add column if not exists ibs_cbs_cst text
    check (ibs_cbs_cst is null or ibs_cbs_cst ~ '^[0-9]{3}$'),
  add column if not exists cclasstrib text
    check (cclasstrib is null or cclasstrib ~ '^[0-9]{6}$');
