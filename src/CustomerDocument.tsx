import { FormEvent, useEffect, useRef, useState } from "react";
import { SupabaseClient } from "@supabase/supabase-js";
import { CustomerKind, formatTaxId, hasValidCustomerDocument, isValidCnpj, isValidCpf, normalizeTaxId } from "./customer-document";

export type CustomerReference = {
  id: string;
  name: string;
  phone: string;
  customer_type: CustomerKind;
  tax_id: string | null;
  is_active: boolean;
};

export function CustomerDocumentInput({ supabase, kind, value, onChange, onFound, excludeId, name, required }: {
  supabase: SupabaseClient;
  kind: CustomerKind;
  value: string;
  onChange: (value: string) => void;
  onFound: (customer: CustomerReference) => void;
  excludeId?: string;
  name?: string;
  required?: boolean;
}) {
  const [match, setMatch] = useState<CustomerReference | null>(null);
  const [error, setError] = useState("");
  const latest = useRef({ onFound });
  latest.current = { onFound };
  const normalized = normalizeTaxId(value, kind);
  const valid = kind === "company" ? isValidCnpj(normalized) : isValidCpf(normalized);

  useEffect(() => {
    let active = true;
    setError("");
    setMatch(null);
    if (!valid) return () => { active = false; };
    async function lookup() {
      const { data, error: lookupError } = await supabase.from("customers")
        .select("id,name,phone,customer_type,tax_id,is_active")
        .eq("customer_type", kind).eq("tax_id", normalized).limit(2);
      if (!active) return;
      if (lookupError) {
        setError(`Não foi possível consultar o documento: ${lookupError.message}`);
        return;
      }
      const results = (data as CustomerReference[]).filter((customer) => customer.id !== excludeId);
      if (results.length > 1) {
        setError("Há mais de um cliente com este documento. Resolva a duplicidade antes de continuar.");
      } else if (results[0]) {
        setMatch(results[0]);
      }
    }
    void lookup();
    return () => { active = false; };
  }, [supabase, kind, normalized, valid, excludeId]);

  return <>
    <input name={name} required={required} value={value} onChange={(event) => onChange(formatTaxId(event.target.value, kind))}
      inputMode={kind === "individual" ? "numeric" : "text"} autoComplete="off"
      maxLength={kind === "individual" ? 14 : 18}
      placeholder={kind === "individual" ? "000.000.000-00" : "00.000.000/0000-00"} />
    {error && <span className="lookup-message error" role="alert">{error}</span>}
    {match && <div className="modal-backdrop customer-document-popup" role="alertdialog" aria-modal="true" aria-labelledby="customer-found-title">
      <div className="modal-card">
        <h2 id="customer-found-title">Cliente já cadastrado</h2>
        <p>{match.name} · {match.phone}</p>
        <p>{match.is_active ? "Este documento já pertence ao cliente acima." : "Este cliente está inativo. Reative o cadastro na página Clientes antes de utilizá-lo."}</p>
        {match.is_active
          ? <button type="button" className="button primary" onClick={() => { latest.current.onFound(match); setMatch(null); }}>Continuar com este cliente</button>
          : <button type="button" className="button secondary" onClick={() => setMatch(null)}>Fechar</button>}
      </div>
    </div>}
  </>;
}

export function CustomerDocumentUpdate({ supabase, customer, onUpdated, onClose }: {
  supabase: SupabaseClient;
  customer: CustomerReference;
  onUpdated: (customer: CustomerReference) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(customer.tax_id ?? "");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const taxId = normalizeTaxId(value, customer.customer_type);
    if (!hasValidCustomerDocument({ ...customer, tax_id: taxId })) {
      setError(`Informe um ${customer.customer_type === "company" ? "CNPJ" : "CPF"} válido.`);
      return;
    }
    setSaving(true);
    const { data, error: saveError } = await supabase.from("customers").update({ tax_id: taxId })
      .eq("id", customer.id).select("id,name,phone,customer_type,tax_id,is_active").single();
    setSaving(false);
    if (saveError) {
      setError(saveError.code === "23505" ? "Documento já cadastrado para outro cliente." : `Não foi possível atualizar o documento: ${saveError.message}`);
      return;
    }
    onUpdated(data as CustomerReference);
  }

  return <div className="modal-backdrop customer-document-popup" role="dialog" aria-modal="true" aria-labelledby="customer-update-title">
    <form className="modal-card" onSubmit={(event) => void save(event)}>
      <h2 id="customer-update-title">Atualizar documento</h2>
      <p>{customer.name}: informe um {customer.customer_type === "company" ? "CNPJ" : "CPF"} válido antes de continuar.</p>
      <label>{customer.customer_type === "company" ? "CNPJ" : "CPF"}
        <CustomerDocumentInput supabase={supabase} kind={customer.customer_type} value={value} onChange={setValue}
          excludeId={customer.id} onFound={onUpdated} />
      </label>
      {error && <div className="alert error" role="alert">{error}</div>}
      <div className="modal-actions"><button type="button" className="button secondary" onClick={onClose}>Cancelar</button>
        <button type="submit" className="button primary" disabled={saving}>{saving ? "Salvando…" : "Salvar documento"}</button></div>
    </form>
  </div>;
}
