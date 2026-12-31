import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { SupabaseClient } from "@supabase/supabase-js";
import { CustomerKind, documentDigits, formatTaxId, isValidCnpj, isValidCpf, normalizeTaxId } from "./customer-document";
import { fetchAll } from "./customer-history";
import { CompanyDetails, lookupCompany } from "./company-lookup";
import { formatPostalCode, lookupPostalCode } from "./postal-code";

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

type SupplierField = Exclude<keyof SupplierDraft, "kind" | "is_active">;
type LookupStatus = { status: "idle" | "loading" | "success" | "error"; message: string };
const companyFields = ["name", "trade_name", "phone", "email", "postal_code", "street", "number", "complement", "neighborhood", "city", "state"] as const satisfies ReadonlyArray<keyof CompanyDetails & SupplierField>;
const postalFields = ["street", "neighborhood", "city", "state"] as const satisfies ReadonlyArray<SupplierField>;
const fieldLimits: Record<typeof companyFields[number], number> = {
  name: 120, trade_name: 120, phone: 30, email: 254, postal_code: 10,
  street: 120, number: 20, complement: 100, neighborhood: 100, city: 100, state: 2,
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

export function PartSupplierField({ supabase, value, onChange, disabled }: {
  supabase: SupabaseClient; value: string; onChange: (id: string) => void; disabled: boolean;
}) {
  const [options, setOptions] = useState<Supplier[]>([]);
  const [creating, setCreating] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setFailed(false);
    void loadSuppliers(supabase).then(rows => {
      if (active) setOptions(rows.filter(row => row.is_active));
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [supabase, retry]);
  const selected = options.some(row => row.id === value);
  return <div className="part-supplier-field">
    <label>Fornecedor<select required disabled={disabled} value={selected ? value : ""} onChange={e => onChange(e.target.value)}>
      <option value="">Selecione o fornecedor</option>
      {options.map(row => <option key={row.id} value={row.id}>{row.name} · {row.tax_id}</option>)}
    </select></label>
    <button type="button" className="button secondary" title="Cadastrar fornecedor" aria-label="Cadastrar fornecedor"
      disabled={disabled} onClick={() => setCreating(true)}>+</button>
    {failed && <button type="button" className="text-button" onClick={() => setRetry(n => n+1)}>Falha ao carregar. Tentar novamente</button>}
    {creating && createPortal(<Suppliers supabase={supabase} quick={{
      close: () => setCreating(false),
      created: row => {
        setOptions(current => [...current, row]);
        onChange(row.id);
        setCreating(false);
      },
    }} />, document.body)}
  </div>;
}

type QuickCreate = { close: () => void; created: (supplier: Supplier) => void };

export function Suppliers({ supabase, quick }: { supabase: SupabaseClient; quick?: QuickCreate }) {
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<SupplierDraft | null>(() => quick ? draftFrom() : null);
  const [editing, setEditing] = useState<Supplier | null>(null);
  const [deleting, setDeleting] = useState<Supplier | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [cnpjLookup, setCnpjLookup] = useState<LookupStatus>({ status: "idle", message: "" });
  const [postalLookup, setPostalLookup] = useState<LookupStatus>({ status: "idle", message: "" });
  const [postalRequest, setPostalRequest] = useState<{ cep: string } | null>(null);
  const manualFields = useRef(new Set<SupplierField>());
  const autoCompanyFields = useRef(new Set<SupplierField>());
  const postalFieldsEdited = useRef(new Set<SupplierField>());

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

  useEffect(() => { if (!quick) void load(); }, [load, !!quick]);

  const supplierKind = draft?.kind;
  const supplierTaxId = draft ? normalizeTaxId(draft.tax_id, draft.kind) : "";
  const isDraftOpen = draft !== null;

  useEffect(() => {
    if (supplierKind !== "company" || supplierTaxId.length !== 14) {
      setCnpjLookup({ status: "idle", message: "" });
      return;
    }
    if (!isValidCnpj(supplierTaxId)) {
      setCnpjLookup({ status: "error", message: "Confira o CNPJ: os dígitos verificadores não são válidos." });
      return;
    }
    if (editing?.tax_id === supplierTaxId) {
      setCnpjLookup({ status: "idle", message: "" });
      return;
    }

    setCnpjLookup({ status: "loading", message: "Consultando os dados públicos do CNPJ…" });
    const controller = new AbortController();
    let timedOut = false;
    const timeoutId = window.setTimeout(() => { timedOut = true; controller.abort(); }, 12000);
    const debounceId = window.setTimeout(() => {
      void (async () => {
        try {
          const result = await lookupCompany(supplierTaxId, controller.signal);
          if (controller.signal.aborted) return;
          const values = { ...result, postal_code: formatPostalCode(result.postal_code) };
          const tooLong = companyFields.some((field) => values[field].length > fieldLimits[field] && !manualFields.current.has(field));
          setDraft((current) => {
            if (!current || current.kind !== "company" || normalizeTaxId(current.tax_id, "company") !== supplierTaxId) return current;
            const updated = { ...current };
            for (const field of companyFields) {
              const value = values[field];
              if (value && value.length <= fieldLimits[field] && !manualFields.current.has(field)) {
                updated[field] = value;
                autoCompanyFields.current.add(field);
              }
            }
            return updated;
          });
          setCnpjLookup({ status: "success", message: tooLong
            ? "Dados localizados, mas alguns excedem o limite do cadastro. Complete e revise os campos."
            : "Dados localizados. Revise as informações antes de salvar." });
        } catch (issue) {
          if (controller.signal.aborted && !timedOut) return;
          setCnpjLookup({ status: "error", message: timedOut
            ? "A consulta excedeu o tempo limite. Você pode preencher os dados manualmente."
            : issue instanceof TypeError || issue instanceof SyntaxError
            ? "Não foi possível consultar o CNPJ. Você pode preencher os dados manualmente."
            : issue instanceof Error ? issue.message : "Não foi possível consultar o CNPJ. Você pode preencher os dados manualmente." });
        } finally {
          window.clearTimeout(timeoutId);
        }
      })();
    }, 450);
    return () => { window.clearTimeout(debounceId); window.clearTimeout(timeoutId); controller.abort(); };
  }, [supplierKind, supplierTaxId, editing]);

  useEffect(() => {
    if (!isDraftOpen || !postalRequest) return;
    const { cep } = postalRequest;
    const controller = new AbortController();
    let timedOut = false;
    const timeoutId = window.setTimeout(() => { timedOut = true; controller.abort(); }, 12000);
    const debounceId = window.setTimeout(() => {
      void (async () => {
        try {
          const address = await lookupPostalCode(cep, controller.signal);
          if (controller.signal.aborted) return;
          const incomplete = postalFields.some((field) => !address[field] || address[field].length > fieldLimits[field]);
          setDraft((current) => {
            if (!current || documentDigits(current.postal_code) !== cep) return current;
            const updated = { ...current };
            for (const field of postalFields) {
              if (!postalFieldsEdited.current.has(field)) {
                updated[field] = address[field].length <= fieldLimits[field] ? address[field] : "";
              }
            }
            return updated;
          });
          setPostalLookup({ status: "success", message: incomplete
            ? "CEP localizado, mas alguns dados não foram informados ou excedem o limite. Complete e revise o endereço."
            : "Endereço localizado. Confira os dados e informe o número e complemento." });
        } catch (issue) {
          if (controller.signal.aborted && !timedOut) return;
          setPostalLookup({ status: "error", message: timedOut
            ? "A consulta de CEP excedeu o tempo limite. Preencha o endereço manualmente."
            : issue instanceof TypeError || issue instanceof SyntaxError
            ? "Não foi possível consultar o CEP. Preencha o endereço manualmente."
            : issue instanceof Error ? issue.message : "Não foi possível consultar o CEP. Preencha o endereço manualmente." });
        } finally {
          window.clearTimeout(timeoutId);
        }
      })();
    }, 450);
    return () => { window.clearTimeout(debounceId); window.clearTimeout(timeoutId); controller.abort(); };
  }, [isDraftOpen, postalRequest]);

  function open(supplier?: Supplier) {
    setEditing(supplier ?? null);
    const nextDraft = draftFrom(supplier);
    manualFields.current.clear();
    if (supplier) for (const field of companyFields) if (nextDraft[field]) manualFields.current.add(field);
    autoCompanyFields.current.clear();
    postalFieldsEdited.current.clear();
    setCnpjLookup({ status: "idle", message: "" });
    setPostalLookup({ status: "idle", message: "" });
    setPostalRequest(null);
    setDraft(nextDraft);
    setError("");
    setNotice("");
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || saving || cnpjLookup.status === "loading" || postalLookup.status === "loading") return;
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
        : await supabase.from("suppliers").insert(values).select(supplierColumns).single();
      if (result.error) {
        setError(result.error.code === "23505" ? "Este CPF/CNPJ já está cadastrado para outro fornecedor." : `Não foi possível salvar o fornecedor: ${result.error.message}`);
        return;
      }
      if (quick) {
        quick.created(result.data as Supplier);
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

  function changeField(field: SupplierField, value: string) {
    manualFields.current.add(field);
    if (postalFields.some((postalField) => postalField === field)) postalFieldsEdited.current.add(field);
    if (field === "postal_code") {
      value = formatPostalCode(value);
      const cep = documentDigits(value);
      postalFieldsEdited.current.clear();
      for (const postalField of postalFields) manualFields.current.add(postalField);
      setPostalRequest(cep.length === 8 ? { cep } : null);
      setPostalLookup(cep.length === 8
        ? { status: "loading", message: "Consultando CEP no ViaCEP…" }
        : { status: "idle", message: cep ? "Digite os oito dígitos do CEP e confira o endereço." : "" });
    }
    const clearFields = field === "tax_id" && draft && normalizeTaxId(draft.tax_id, draft.kind) !== normalizeTaxId(value, draft.kind)
      ? [...autoCompanyFields.current].filter((autoField) => !manualFields.current.has(autoField)) : [];
    if (field === "tax_id") autoCompanyFields.current.clear();
    setDraft((current) => {
      if (!current) return current;
      const updated = { ...current, [field]: value };
      for (const autoField of clearFields) updated[autoField] = "";
      return updated;
    });
  }

  function changeKind(kind: CustomerKind) {
    const clearFields = [...autoCompanyFields.current].filter((field) => !manualFields.current.has(field));
    autoCompanyFields.current.clear();
    setDraft((current) => {
      if (!current) return current;
      const updated = { ...current, kind, tax_id: "" };
      for (const field of clearFields) updated[field] = "";
      return updated;
    });
  }

  return <>
    {notice && <div className="alert success sales-notice" role="status">{notice}</div>}
    {error && !draft && !deleting && <div className="alert error sales-notice" role="alert">{error}</div>}
    {!quick && <section className="panel data-panel">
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
    </section>}
    {draft && <div className="modal-backdrop"><form className="modal-card customer-modal" role="dialog" aria-modal="true" aria-labelledby="supplier-form-title" onSubmit={(event) => { event.stopPropagation(); void save(event); }}>
      <div className="modal-heading"><div><span className="eyebrow">FORNECEDOR</span><h2 id="supplier-form-title">{editing ? "Editar fornecedor" : "Novo fornecedor"}</h2></div><button type="button" className="icon-button" aria-label="Fechar" disabled={saving} onClick={quick?.close ?? (() => setDraft(null))}>×</button></div>
      <div className="customer-grid">
        <label>Tipo de pessoa<select value={draft.kind} onChange={(event) => changeKind(event.target.value === "individual" ? "individual" : "company")}><option value="company">Pessoa jurídica</option><option value="individual">Pessoa física</option></select></label>
        <label>{draft.kind === "company" ? "CNPJ" : "CPF"}<input required maxLength={draft.kind === "company" ? 18 : 14} value={formatTaxId(draft.tax_id, draft.kind)} onChange={(event) => changeField("tax_id", event.target.value)} />{draft.kind === "company" && <span className="field-hint">O CNPJ será consultado na BrasilAPI.</span>}{draft.kind === "company" && cnpjLookup.message && <span className={`lookup-message ${cnpjLookup.status}`} role="status" aria-live="polite">{cnpjLookup.message}</span>}</label>
        <label>Nome / razão social<input required maxLength={120} value={draft.name} onChange={(event) => changeField("name", event.target.value)} /></label>
        <label>Nome fantasia<input maxLength={120} value={draft.trade_name} onChange={(event) => changeField("trade_name", event.target.value)} /></label>
        <label>Inscrição estadual<input maxLength={30} value={draft.state_registration} onChange={(event) => changeField("state_registration", event.target.value)} /></label>
        <label>Telefone<input type="tel" maxLength={30} value={draft.phone} onChange={(event) => changeField("phone", event.target.value)} /></label>
        <label>E-mail<input type="email" maxLength={254} value={draft.email} onChange={(event) => changeField("email", event.target.value)} /></label>
        <label>CEP<input maxLength={9} inputMode="numeric" placeholder="00000-000" value={draft.postal_code} onChange={(event) => changeField("postal_code", event.target.value)} /><span className="field-hint">O CEP será consultado no ViaCEP.</span>{postalLookup.message && <span className={`lookup-message ${postalLookup.status}`} role="status" aria-live="polite">{postalLookup.message}</span>}</label>
        <label>Logradouro<input maxLength={120} value={draft.street} onChange={(event) => changeField("street", event.target.value)} /></label>
        <label>Número<input maxLength={20} value={draft.number} onChange={(event) => changeField("number", event.target.value)} /></label>
        <label>Complemento<input maxLength={100} value={draft.complement} onChange={(event) => changeField("complement", event.target.value)} /></label>
        <label>Bairro<input maxLength={100} value={draft.neighborhood} onChange={(event) => changeField("neighborhood", event.target.value)} /></label>
        <label>Cidade<input maxLength={100} value={draft.city} onChange={(event) => changeField("city", event.target.value)} /></label>
        <label>UF<input maxLength={2} value={draft.state} onChange={(event) => changeField("state", event.target.value.toUpperCase())} /></label>
      </div>
      {!quick && <label className="supplier-active"><input type="checkbox" checked={draft.is_active} onChange={(event) => change({ is_active: event.target.checked })} /> Fornecedor ativo para novas compras</label>}
      {error && <div className="alert error" role="alert">{error}</div>}
      <div className="modal-actions"><button type="button" className="button secondary" disabled={saving} onClick={quick?.close ?? (() => setDraft(null))}>Cancelar</button><button type="submit" className="button primary" disabled={saving || cnpjLookup.status === "loading" || postalLookup.status === "loading"}>{saving ? "Salvando…" : cnpjLookup.status === "loading" ? "Consultando CNPJ…" : postalLookup.status === "loading" ? "Consultando CEP…" : "Salvar fornecedor"}</button></div>
    </form></div>}
    {deleting && <div className="modal-backdrop"><div className="modal-card" role="alertdialog" aria-modal="true" aria-labelledby="supplier-delete-title">
      <h2 id="supplier-delete-title">Excluir fornecedor?</h2><p>{deleting.name}. Fornecedores com compras vinculadas não podem ser excluídos; você pode inativá-los.</p>
      {error && <div className="alert error" role="alert">{error}</div>}
      <div className="modal-actions"><button type="button" className="button secondary" disabled={saving} onClick={() => setDeleting(null)}>Cancelar</button><button type="button" className="button primary" disabled={saving} onClick={() => void remove()}>{saving ? "Excluindo…" : "Excluir"}</button></div>
    </div></div>}
  </>;
}
