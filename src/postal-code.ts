export type PostalAddress = {
  street: string;
  neighborhood: string;
  city: string;
  state: string;
  ibge_code: string;
};

export function formatPostalCode(value: string) {
  const digits = value.replace(/\D/g, "").slice(0, 8);
  return digits.length > 5 ? `${digits.slice(0, 5)}-${digits.slice(5)}` : digits;
}

export async function lookupPostalCode(cep: string, signal: AbortSignal): Promise<PostalAddress> {
  const response = await fetch(`https://viacep.com.br/ws/${encodeURIComponent(cep)}/json/`, { signal });
  if (!response.ok) throw new Error("Consulta de CEP indisponível. Preencha o endereço manualmente.");
  const data: unknown = await response.json();
  if (!data || typeof data !== "object") throw new Error("A consulta de CEP retornou dados inválidos. Preencha o endereço manualmente.");
  const result = data as Record<string, unknown>;
  if (result.erro === true) throw new Error("CEP não encontrado. Confira o número ou preencha o endereço manualmente.");
  if (typeof result.cep !== "string" || result.cep.replace(/\D/g, "") !== cep ||
      typeof result.logradouro !== "string" || typeof result.bairro !== "string" ||
      typeof result.localidade !== "string" || typeof result.uf !== "string" ||
      typeof result.ibge !== "string") {
    throw new Error("A consulta de CEP retornou dados inválidos. Preencha o endereço manualmente.");
  }
  return {
    street: result.logradouro,
    neighborhood: result.bairro,
    city: result.localidade,
    state: result.uf,
    ibge_code: result.ibge,
  };
}
