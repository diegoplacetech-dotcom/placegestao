import { FormEvent, useCallback, useEffect, useState } from "react";
import { SupabaseClient } from "@supabase/supabase-js";
import { CustomerKind, formatTaxId, isValidCnpj, isValidCpf, normalizeTaxId } from "./customer-document";
import { fetchAll } from "./customer-history";

export type Supplier = {
  id: string;
  name: string;
  tax_id: string;
  trade_name: string | null;
  state_registration: string | null;
  phone: string | null;
  email: string | null;
  postal_code: string | null;
  street: string | null;
  number: string | null;
  complement: string | null;
  neighborhood: string | null;
  city: string | null;
  state: string | null;
  is_active: boolean;
  created_at: string;
};

const supplierColumns = "id,name,tax_id,trade_name,state_registration,phone,email,postal_code,street,number,complement,neighborhood,city,state,is_active,created_at";

export function loadSuppliers(supabase: SupabaseClient) {
  return fetchAll<Supplier>((start, end) => supabase.from("suppliers")
    .select(supplierColumns).order("name").order("id").range(start, end));
}

type SupplierDraft = {
  kind: CustomerKind;
  name: string;
  tax_id: string;
  trade_name: string;
  state_registration: string;
  phone: string;
  email: string;
  postal_code: string;
  street: string;
  number: string;
  complement: string;
  neighborhood: string;
  city: string;
  state: string;
  is_active: boolean;
};

function draftFrom(supplier?: Supplier): SupplierDraft {
  return {
    kind: supplier?.tax_id.length === 11 ? "individual" : "company",
    name: supplier?.name ?? "",
    tax_id: supplier?.tax_id ?? "",
    trade_name: supplier?.trade_name ?? "",
    state_registration: supplier?.state_registration ?? "",
    phone: supplier?.phone ?? "",
    email: supplier?.email ?? "",
    postal_code: supplier?.postal_code ?? "",
    street: supplier?.street ?? "",
    number: supplier?.number ?? "",
    complement: supplier?.complement ?? "",
    neighborhood: supplier?.neighborhood ?? "",
    city: supplier?.city ?? "",
    state: supplier?.state ?? "",
    is_active: supplier?.is_active ?? true,
  };
}

export function Suppliers({ supabase }: { supabase: SupabaseClient }) {
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<SupplierDraft | null>(null);
  const [editing, setEditing] = useState<Supplier | null>(null);
  const [deleting, setDeleting] = useState<Supplier | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setSuppliers(await loadSuppliers(supabase));
      setLoaded(true);
    } catch (issue) {
      setLoaded(false);
      setError(`Não foi possível carregar os fornecedores: ${issue instanceof Error ? issue.message : "Erro desconhecido."}`);
    } finally {
      setLoading(false);
    }
  }, [supabase]);

  useEffect(() => { void load(); }, [load]);

  function open(supplier?: Supplier) {
    setEditing(supplier ?? null);
    setDraft(draftFrom(supplier));
    setError("");
    setNotice("");
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || saving) return;
    const taxId = normalizeTaxId(draft.tax_id, draft.kind);
    if (!(draft.kind === "company" ? isValidCnpj(taxId) : isValidCpf(taxId))) {
      setError("Informe um CPF ou CNPJ válido.");
      return;
    }
    if (!draft.name.trim()) {
      setError("Informe o nome ou razão social do fornecedor.");
      return;
    }
    if (draft.state && !/^[A-Z]{2}$/.test(draft.state)) {
      setError("Informe a UF com duas letras.");
      return;
    }
    const duplicate = suppliers.find((supplier) => supplier.tax_id === taxId && supplier.id !== editing?.id);
    if (duplicate) {
      setError(`Este CPF/CNPJ já pertence a ${duplicate.name}. Edite o cadastro existente.`);
      return;
    }
    const optional = (value: string) => value.trim() || null;
    const values = {
      name: draft.name.trim(), tax_id: taxId, trade_name: optional(draft.trade_name),
      state_registration: optional(draft.state_registration), phone: optional(draft.phone),
      email: optional(draft.email), postal_code: optional(draft.postal_code), street: optional(draft.street),
      number: optional(draft.number), complement: optional(draft.complement), neighborhood: optional(draft.neighborhood),
      city: optional(draft.city), state: optional(draft.state), is_active: draft.is_active,
    };
    setSaving(true);
    setError("");
    try {
      const result = editing
        ? await supabase.from("suppliers").update(values).eq("id", editing.id).select("id").single()
        : await supabase.from("suppliers").insert(values).select("id").single();
      if (result.error) {
        setError(result.error.code === "23505" ? "Este CPF/CNPJ já está cadastrado para outro fornecedor." : `Não foi possível salvar o fornecedor: ${result.error.message}`);
        return;
      }
      setDraft(null);
      setNotice(editing ? "Fornecedor atualizado." : "Fornecedor cadastrado.");
      await load();
    } catch (issue) {
      setError(`Não foi possível salvar o fornecedor: ${issue instanceof Error ? issue.message : "Erro de conexão."}`);
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!deleting || saving) return;
    setSaving(true);
    setError("");
    try {
      const { error: issue } = await supabase.from("suppliers").delete().eq("id", deleting.id).select("id").single();
      if (issue) {
        setError(issue.code === "23503" ? "Este fornecedor possui compras vinculadas e não pode ser excluído. Você pode inativá-lo." : `Não foi possível excluir o fornecedor: ${issue.message}`);
        return;
      }
      setDeleting(null);
      setNotice("Fornecedor excluído.");
      await load();
    } catch (issue) {
      setError(`Não foi possível excluir o fornecedor: ${issue instanceof Error ? issue.message : "Erro de conexão."}`);
    } finally {
      setSaving(false);
    }
  }

  const normalizedQuery = query.trim().toUpperCase();
  const documentQuery = normalizedQuery.replace(/[^A-Z0-9]/g, "");
  const filtered = suppliers.filter((supplier) => [supplier.name, supplier.trade_name, supplier.tax_id, supplier.phone, supplier.email]
    .some((value) => value?.toUpperCase().includes(normalizedQuery))
    || (documentQuery.length > 0 && supplier.tax_id.includes(documentQuery)));
  const change = (patch: Partial<SupplierDraft>) => setDraft((current) => current && { ...current, ...patch });

  return <>
    {notice && <div className="alert success sales-notice" role="status">{notice}</div>}
    {error && !draft && !deleting && <div className="alert error sales-notice" role="alert">{error}</div>}
    <section className="panel data-panel">
      <div className="panel-heading">
        <div><h2>Fornecedores cadastrados <span className="heading-count">{suppliers.length}</span></h2><p>Gerencie os fornecedores utilizados nas entradas de compras.</p></div>
        <div className="purchase-actions">
          <label className="search-box"><input aria-label="Buscar fornecedor" placeholder="Buscar fornecedor..." value={query} onChange={(event) => setQuery(event.target.value)} /></label>
          <button type="button" className="button primary" onClick={() => open()} disabled={!loaded || loading}>Cadastrar fornecedor</button>
        </div>
      </div>
      {loading ? <p className="nfe-empty">Carregando fornecedores…</p> : !loaded
        ? <p className="nfe-empty"><button type="button" className="button secondary" onClick={() => void load()}>Tentar novamente</button></p>
        : filtered.length === 0 ? <p className="nfe-empty">{query ? "Nenhum fornecedor encontrado." : "Nenhum fornecedor cadastrado."}</p>
          : <div className="table-wrap"><table><thead><tr><th>FORNECEDOR</th><th>CPF/CNPJ</th><th>TELEFONE</th><th>E-MAIL</th><th>SITUAÇÃO</th><th>AÇÕES</th></tr></thead><tbody>
            {filtered.map((supplier) => <tr key={supplier.id}>
              <td><strong>{supplier.name}</strong>{supplier.trade_name && <small className="cell-sub">{supplier.trade_name}</small>}</td>
              <td>{formatTaxId(supplier.tax_id, supplier.tax_id.length === 11 ? "individual" : "company")}</td>
              <td>{supplier.phone || "—"}</td><td>{supplier.email || "—"}</td>
              <td><span className={`badge ${supplier.is_active ? "neutral" : "warning"}`}>{supplier.is_active ? "Ativo" : "Inativo"}</span></td>
              <td><div className="customer-actions"><button type="button" className="text-button" onClick={() => open(supplier)}>Editar / Mostrar</button><button type="button" className="text-button customer-delete" onClick={() => { setError(""); setDeleting(supplier); }}>Excluir</button></div></td>
            </tr>)}
          </tbody></table></div>}
    </section>
    {draft && <div className="modal-backdrop"><form className="modal-card customer-modal" role="dialog" aria-modal="true" aria-labelledby="supplier-form-title" onSubmit={(event) => void save(event)}>
      <div className="modal-heading"><div><span className="eyebrow">FORNECEDOR</span><h2 id="supplier-form-title">{editing ? "Editar fornecedor" : "Novo fornecedor"}</h2></div><button type="button" className="icon-button" aria-label="Fechar" disabled={saving} onClick={() => setDraft(null)}>×</button></div>
      <div className="customer-grid">
        <label>Tipo de pessoa<select value={draft.kind} onChange={(event) => change({ kind: event.target.value === "individual" ? "individual" : "company", tax_id: "" })}><option value="company">Pessoa jurídica</option><option value="individual">Pessoa física</option></select></label>
        <label>{draft.kind === "company" ? "CNPJ" : "CPF"}<input required maxLength={draft.kind === "company" ? 18 : 14} value={formatTaxId(draft.tax_id, draft.kind)} onChange={(event) => change({ tax_id: event.target.value })} /></label>
        <label>Nome / razão social<input required maxLength={120} value={draft.name} onChange={(event) => change({ name: event.target.value })} /></label>
        <label>Nome fantasia<input maxLength={120} value={draft.trade_name} onChange={(event) => change({ trade_name: event.target.value })} /></label>
        <label>Inscrição estadual<input maxLength={30} value={draft.state_registration} onChange={(event) => change({ state_registration: event.target.value })} /></label>
        <label>Telefone<input type="tel" maxLength={30} value={draft.phone} onChange={(event) => change({ phone: event.target.value })} /></label>
        <label>E-mail<input type="email" maxLength={254} value={draft.email} onChange={(event) => change({ email: event.target.value })} /></label>
        <label>CEP<input maxLength={10} value={draft.postal_code} onChange={(event) => change({ postal_code: event.target.value })} /></label>
        <label>Logradouro<input maxLength={120} value={draft.street} onChange={(event) => change({ street: event.target.value })} /></label>
        <label>Número<input maxLength={20} value={draft.number} onChange={(event) => change({ number: event.target.value })} /></label>
        <label>Complemento<input maxLength={100} value={draft.complement} onChange={(event) => change({ complement: event.target.value })} /></label>
        <label>Bairro<input maxLength={100} value={draft.neighborhood} onChange={(event) => change({ neighborhood: event.target.value })} /></label>
        <label>Cidade<input maxLength={100} value={draft.city} onChange={(event) => change({ city: event.target.value })} /></label>
        <label>UF<input maxLength={2} value={draft.state} onChange={(event) => change({ state: event.target.value.toUpperCase() })} /></label>
      </div>
      <label className="supplier-active"><input type="checkbox" checked={draft.is_active} onChange={(event) => change({ is_active: event.target.checked })} /> Fornecedor ativo para novas compras</label>
      {error && <div className="alert error" role="alert">{error}</div>}
      <div className="modal-actions"><button type="button" className="button secondary" disabled={saving} onClick={() => setDraft(null)}>Cancelar</button><button type="submit" className="button primary" disabled={saving}>{saving ? "Salvando…" : "Salvar fornecedor"}</button></div>
    </form></div>}
    {deleting && <div className="modal-backdrop"><div className="modal-card" role="alertdialog" aria-modal="true" aria-labelledby="supplier-delete-title">
      <h2 id="supplier-delete-title">Excluir fornecedor?</h2><p>{deleting.name}. Fornecedores com compras vinculadas não podem ser excluídos; você pode inativá-los.</p>
      {error && <div className="alert error" role="alert">{error}</div>}
      <div className="modal-actions"><button type="button" className="button secondary" disabled={saving} onClick={() => setDeleting(null)}>Cancelar</button><button type="button" className="button primary" disabled={saving} onClick={() => void remove()}>{saving ? "Excluindo…" : "Excluir"}</button></div>
    </div></div>}
  </>;
}
