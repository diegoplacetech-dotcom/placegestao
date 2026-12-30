export type CompanyDetails = {
  name: string;
  trade_name: string;
  phone: string;
  email: string;
  postal_code: string;
  street: string;
  number: string;
  complement: string;
  neighborhood: string;
  city: string;
  state: string;
  ibge_code: string;
  cnae_main: string;
};

function recordString(record: Record<string, unknown>, key: string) {
  const value = record[key];
  return typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
}

function formatPhone(value: string) {
  const digits = value.replace(/\D/g, "");
  if (digits.length === 10) return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  if (digits.length === 11) return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
  return value;
}

export async function lookupCompany(cnpj: string, signal: AbortSignal): Promise<CompanyDetails> {
  const response = await fetch(`https://brasilapi.com.br/api/cnpj/v1/${encodeURIComponent(cnpj)}`, { signal });
  if (response.status === 404) throw new Error("CNPJ não encontrado na consulta pública.");
  if (!response.ok) throw new Error("Consulta temporariamente indisponível. Você pode preencher os dados manualmente.");
  const result: unknown = await response.json();
  if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("A consulta retornou dados em formato inesperado.");
  const record = result as Record<string, unknown>;
  const reportedCnpj = recordString(record, "cnpj").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!recordString(record, "razao_social") || (reportedCnpj && reportedCnpj !== cnpj)) {
    throw new Error("A consulta retornou dados inconsistentes. Você pode preencher os dados manualmente.");
  }
  return {
    name: recordString(record, "razao_social"),
    trade_name: recordString(record, "nome_fantasia"),
    phone: formatPhone(recordString(record, "ddd_telefone_1")),
    email: recordString(record, "email"),
    postal_code: recordString(record, "cep"),
    street: recordString(record, "logradouro"),
    number: recordString(record, "numero"),
    complement: recordString(record, "complemento"),
    neighborhood: recordString(record, "bairro"),
    city: recordString(record, "municipio"),
    state: recordString(record, "uf").toUpperCase(),
    ibge_code: recordString(record, "codigo_municipio_ibge"),
    cnae_main: /^\d{1,7}$/.test(recordString(record, "cnae_fiscal"))
      ? recordString(record, "cnae_fiscal").padStart(7, "0") : "",
  };
}
