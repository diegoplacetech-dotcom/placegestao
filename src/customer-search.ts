import type { Customer } from "./CustomerDetails";

export type CustomerSearchField = "all" | "name" | "document" | "phone" | "email" | "address";

function text(value: string) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("pt-BR");
}

export function matchesCustomer(customer: Customer, query: string, field: CustomerSearchField) {
  const search = text(query.trim());
  if (!search) return true;
  const includes = (values: Array<string | null>) => values.some((value) => value && text(value).includes(search));
  const numberQuery = /^[\d\s()+.\-/]+$/.test(search) ? search.replace(/\D/g, "") : "";
  const alphanumericQuery = /^[a-z0-9\s./-]+$/.test(search) ? search.replace(/[^a-z0-9]/g, "") : "";
  const matchesNumber = (value: string | null) => Boolean(numberQuery && value && value.replace(/\D/g, "").includes(numberQuery));
  const matchesDocument = (value: string | null) => Boolean(alphanumericQuery && value && text(value).replace(/[^a-z0-9]/g, "").includes(alphanumericQuery));

  const matchesName = () => includes([customer.name, customer.trade_name]);
  const matchesDocuments = () => [customer.tax_id, customer.state_registration, customer.municipal_registration].some(matchesDocument);
  const matchesPhone = () => includes([customer.phone]) || matchesNumber(customer.phone);
  const matchesEmail = () => includes([customer.email]);
  const matchesAddress = () => includes([customer.postal_code, customer.street, customer.number, customer.complement, customer.neighborhood, customer.city, customer.state, customer.ibge_code]) || matchesNumber(customer.postal_code);

  switch (field) {
    case "name": return matchesName();
    case "document": return matchesDocuments();
    case "phone": return matchesPhone();
    case "email": return matchesEmail();
    case "address": return matchesAddress();
    case "all": return matchesName() || matchesDocuments() || matchesPhone() || matchesEmail() || matchesAddress();
  }
}
