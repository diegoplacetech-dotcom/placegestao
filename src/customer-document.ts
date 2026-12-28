export type CustomerKind = "individual" | "company";

export function documentDigits(value: string) {
  return value.replace(/\D/g, "");
}

export function normalizeTaxId(value: string, customerType: CustomerKind) {
  return customerType === "company"
    ? value.toUpperCase().replace(/[^A-Z0-9]/g, "")
    : documentDigits(value);
}

export function formatTaxId(value: string, customerType: CustomerKind) {
  const normalized = normalizeTaxId(value, customerType).slice(0, customerType === "company" ? 14 : 11);
  if (customerType === "company") {
    return normalized
      .replace(/^([A-Z0-9]{2})([A-Z0-9])/, "$1.$2")
      .replace(/^([A-Z0-9]{2})\.([A-Z0-9]{3})([A-Z0-9])/, "$1.$2.$3")
      .replace(/\.([A-Z0-9]{3})([A-Z0-9])/, ".$1/$2")
      .replace(/([A-Z0-9]{4})([A-Z0-9]{1,2})$/, "$1-$2");
  }
  return normalized
    .replace(/^(\d{3})(\d)/, "$1.$2")
    .replace(/^(\d{3})\.(\d{3})(\d)/, "$1.$2.$3")
    .replace(/(\d{3})(\d{1,2})$/, "$1-$2");
}

export function isValidCpf(value: string) {
  const cpf = documentDigits(value);
  if (!/^\d{11}$/.test(cpf) || /^(\d)\1{10}$/.test(cpf)) return false;
  const calculateDigit = (source: string, factor: number) => {
    const sum = [...source].reduce((total, digit, index) => total + Number(digit) * (factor - index), 0);
    const remainder = (sum * 10) % 11;
    return remainder === 10 ? 0 : remainder;
  };
  return calculateDigit(cpf.slice(0, 9), 10) === Number(cpf[9])
    && calculateDigit(cpf.slice(0, 10), 11) === Number(cpf[10]);
}

export function isValidCnpj(value: string) {
  const cnpj = value.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!/^[A-Z0-9]{12}\d{2}$/.test(cnpj) || /^(\d)\1{13}$/.test(cnpj)) return false;
  const values = [...cnpj].map((character) => character.charCodeAt(0) - 48);
  const digit = (source: number[], weights: number[]) => {
    const remainder = source.reduce((total, value, index) => total + value * weights[index], 0) % 11;
    return remainder < 2 ? 0 : 11 - remainder;
  };
  const first = digit(values.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return first === values[12]
    && digit([...values.slice(0, 12), first], [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]) === values[13];
}

export function hasValidCustomerDocument(customer: { customer_type: CustomerKind; tax_id: string | null }) {
  return !!customer.tax_id && (customer.customer_type === "company" ? isValidCnpj(customer.tax_id) : isValidCpf(customer.tax_id));
}
