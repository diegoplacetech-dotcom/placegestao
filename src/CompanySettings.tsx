import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { SupabaseClient } from "@supabase/supabase-js";
import { CompanyDetails, lookupCompany } from "./company-lookup";
import { documentDigits, formatTaxId, isValidCnpj, normalizeTaxId } from "./customer-document";
import { fetchAll } from "./customer-history";
import { formatPostalCode } from "./postal-code";
import { CompanyLogo } from "./CompanyLogo";

type Establishment = {
  id: string;
  kind: "headquarters" | "branch";
  headquarters_id: string | null;
  cnpj: string;
  legal_name: string;
  trade_name: string;
  state_registration: string;
  municipal_registration: string;
  cnae_main: string;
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
  tax_regime_crt: string;
  income_tax_regime: string;
  ibs_cbs_simples_option: string;
  ibs_cbs_option_start: string | null;
  version: number;
};

type CompanyDraft = Omit<Establishment, "id" | "kind" | "headquarters_id" | "version" | "ibs_cbs_option_start"> & {
  ibs_cbs_option_start: string;
};
type DraftField = keyof CompanyDraft;
type LookupStatus = { status: "idle" | "loading" | "success" | "error"; message: string };
const columns = "id,kind,headquarters_id,cnpj,legal_name,trade_name,state_registration,municipal_registration,cnae_main,phone,email,postal_code,street,number,complement,neighborhood,city,state,ibge_code,tax_regime_crt,income_tax_regime,ibs_cbs_simples_option,ibs_cbs_option_start,version";
const lookupFields: Array<[keyof CompanyDetails, DraftField, number]> = [
  ["name", "legal_name", 120], ["trade_name", "trade_name", 120], ["cnae_main", "cnae_main", 7],
  ["phone", "phone", 30], ["email", "email", 254], ["postal_code", "postal_code", 9],
  ["street", "street", 160], ["number", "number", 20], ["complement", "complement", 100],
  ["neighborhood", "neighborhood", 100], ["city", "city", 100], ["state", "state", 2], ["ibge_code", "ibge_code", 7],
];
const crtLabels: Record<string, string> = {
  "1": "Simples Nacional",
  "2": "Simples Nacional — excesso de sublimite",
  "3": "Regime normal",
  "4": "Simples Nacional — MEI",
};

function draftFrom(company?: Establishment): CompanyDraft {
  return {
    cnpj: company?.cnpj ?? "",
    legal_name: company?.legal_name ?? "",
    trade_name: company?.trade_name ?? "",
    state_registration: company?.state_registration ?? "",
    municipal_registration: company?.municipal_registration ?? "",
    cnae_main: company?.cnae_main ?? "",
    phone: company?.phone ?? "",
    email: company?.email ?? "",
    postal_code: formatPostalCode(company?.postal_code ?? ""),
    street: company?.street ?? "",
    number: company?.number ?? "",
    complement: company?.complement ?? "",
    neighborhood: company?.neighborhood ?? "",
    city: company?.city ?? "",
    state: company?.state ?? "",
    ibge_code: company?.ibge_code ?? "",
    tax_regime_crt: company?.tax_regime_crt ?? "",
    income_tax_regime: company?.income_tax_regime ?? "",
    ibs_cbs_simples_option: company?.ibs_cbs_simples_option ?? "",
    ibs_cbs_option_start: company?.ibs_cbs_option_start ?? "",
  };
}

export function CompanySettings({ supabase, canEdit }: { supabase: SupabaseClient; canEdit: boolean }) {
  const [companies, setCompanies] = useState<Establishment[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState<CompanyDraft | null>(null);
  const [kind, setKind] = useState<Establishment["kind"]>("headquarters");
  const [editing, setEditing] = useState<Establishment | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [formError, setFormError] = useState("");
  const [notice, setNotice] = useState("");
  const [lookup, setLookup] = useState<LookupStatus>({ status: "idle", message: "" });
  const manualFields = useRef(new Set<DraftField>());
  const autoFields = useRef(new Set<DraftField>());

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const rows = await fetchAll<Establishment>((start, end) => supabase.from("company_establishments")
        .select(columns).order("created_at").order("id").range(start, end));
      setCompanies(rows);
      setLoaded(true);
      return true;
    } catch (issue) {
      setLoaded(false);
      setError(`Não foi possível carregar os dados da empresa: ${issue instanceof Error ? issue.message : "erro de conexão"}. Verifique se a migração de empresas foi aplicada.`);
      return false;
    } finally {
      setLoading(false);
    }
  }, [supabase]);

  useEffect(() => { void load(); }, [load]);

  const cnpj = draft ? normalizeTaxId(draft.cnpj, "company") : "";
  const isOpen = draft !== null;
  useEffect(() => {
    if (!isOpen || !canEdit || cnpj.length !== 14) {
      setLookup({ status: "idle", message: "" });
      return;
    }
    if (!isValidCnpj(cnpj)) {
      setLookup({ status: "error", message: "Confira o CNPJ: os dígitos verificadores não são válidos." });
      return;
    }
    if (editing?.cnpj === cnpj) {
      setLookup({ status: "idle", message: "" });
      return;
    }
    setLookup({ status: "loading", message: "Consultando os dados públicos do CNPJ…" });
    const controller = new AbortController();
    let timedOut = false;
    const timeoutId = window.setTimeout(() => { timedOut = true; controller.abort(); }, 12000);
    const debounceId = window.setTimeout(() => {
      void (async () => {
        try {
          const result = await lookupCompany(cnpj, controller.signal);
          if (controller.signal.aborted) return;
          let incomplete = false;
          const updates: Array<[DraftField, string]> = [];
          for (const [source, field, limit] of lookupFields) {
            const value = source === "postal_code" ? formatPostalCode(result[source]) : result[source];
            if (!value || manualFields.current.has(field)) continue;
            if (value.length > limit || (field === "ibge_code" && !/^\d{7}$/.test(value))) {
              incomplete = true;
              continue;
            }
            updates.push([field, value]);
          }
          setDraft((current) => {
            if (!current || normalizeTaxId(current.cnpj, "company") !== cnpj) return current;
            const updated = { ...current };
            for (const [field, value] of updates) {
              if (!manualFields.current.has(field)) {
                updated[field] = value;
                autoFields.current.add(field);
              }
            }
            return updated;
          });
          setLookup({ status: "success", message: incomplete
            ? "Dados localizados, mas alguns campos precisam ser preenchidos manualmente. Confira também os regimes com a contabilidade."
            : "Dados localizados. Confira os dados e informe os regimes com a contabilidade." });
        } catch (issue) {
          if (controller.signal.aborted && !timedOut) return;
          setLookup({ status: "error", message: timedOut
            ? "A consulta excedeu o tempo limite. Preencha os dados manualmente."
            : issue instanceof TypeError || issue instanceof SyntaxError
            ? "Não foi possível consultar o CNPJ. Preencha os dados manualmente."
            : issue instanceof Error ? issue.message : "Não foi possível consultar o CNPJ. Preencha os dados manualmente." });
        } finally {
          window.clearTimeout(timeoutId);
        }
      })();
    }, 450);
    return () => { window.clearTimeout(debounceId); window.clearTimeout(timeoutId); controller.abort(); };
  }, [isOpen, canEdit, cnpj, editing?.cnpj]);

  function open(company: Establishment | null, requestedKind: Establishment["kind"]) {
    const next = draftFrom(company ?? undefined);
    manualFields.current.clear();
    if (company) for (const [, field] of lookupFields) if (next[field]) manualFields.current.add(field);
    autoFields.current.clear();
    setKind(requestedKind);
    setEditing(company);
    setDraft(next);
    setFormError("");
    setNotice("");
    setLookup({ status: "idle", message: "" });
  }

  function change(field: DraftField, value: string) {
    manualFields.current.add(field);
    const clearFields = field === "cnpj" && draft && normalizeTaxId(draft.cnpj, "company") !== normalizeTaxId(value, "company")
      ? [...autoFields.current].filter((autoField) => !manualFields.current.has(autoField)) : [];
    if (field === "cnpj") autoFields.current.clear();
    setDraft((current) => {
      if (!current) return current;
      const updated = { ...current, [field]: value };
      for (const autoField of clearFields) updated[autoField] = "";
      if (field === "ibs_cbs_simples_option" && !value) updated.ibs_cbs_option_start = "";
      return updated;
    });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || !canEdit || saving || lookup.status === "loading") return;
    const normalizedCnpj = normalizeTaxId(draft.cnpj, "company");
    const postalCode = documentDigits(draft.postal_code);
    if (!isValidCnpj(normalizedCnpj)) { setFormError("Informe um CNPJ válido."); return; }
    if (!draft.legal_name.trim()) { setFormError("Informe a razão social."); return; }
    if (kind === "headquarters" && !draft.state_registration.trim()) { setFormError("Informe a inscrição estadual da matriz."); return; }
    if (postalCode && postalCode.length !== 8) { setFormError("Informe o CEP com oito dígitos."); return; }
    if (draft.state && !/^[A-Z]{2}$/.test(draft.state)) { setFormError("Informe a UF com duas letras."); return; }
    if (draft.cnae_main && !/^\d{7}$/.test(draft.cnae_main)) { setFormError("Informe o CNAE principal com sete dígitos."); return; }
    if (draft.ibge_code && !/^\d{7}$/.test(draft.ibge_code)) { setFormError("Informe o código IBGE com sete dígitos."); return; }
    if (!["1", "2", "3", "4"].includes(draft.tax_regime_crt)) { setFormError("Selecione o regime tributário CRT."); return; }
    if (draft.ibs_cbs_simples_option && !["1", "2"].includes(draft.tax_regime_crt)) { setFormError("A opção de IBS/CBS no Simples é aplicável apenas aos CRTs 1 ou 2. Confira com a contabilidade."); return; }
    if (draft.ibs_cbs_simples_option && !draft.ibs_cbs_option_start) { setFormError("Informe o início de vigência da opção de IBS/CBS."); return; }
    const headquarters = companies.find((company) => company.kind === "headquarters");
    if (!editing && kind === "branch" && !headquarters) { setFormError("Cadastre a matriz antes de cadastrar uma filial."); return; }
    const values = {
      cnpj: normalizedCnpj, legal_name: draft.legal_name.trim(), trade_name: draft.trade_name.trim(),
      state_registration: draft.state_registration.trim(), municipal_registration: draft.municipal_registration.trim(),
      cnae_main: draft.cnae_main, phone: draft.phone.trim(), email: draft.email.trim(), postal_code: postalCode,
      street: draft.street.trim(), number: draft.number.trim(), complement: draft.complement.trim(),
      neighborhood: draft.neighborhood.trim(), city: draft.city.trim(), state: draft.state,
      ibge_code: draft.ibge_code, tax_regime_crt: draft.tax_regime_crt, income_tax_regime: draft.income_tax_regime,
      ibs_cbs_simples_option: draft.ibs_cbs_simples_option,
      ibs_cbs_option_start: draft.ibs_cbs_simples_option ? draft.ibs_cbs_option_start : null,
    };
    setSaving(true);
    setFormError("");
    try {
      const result = editing
        ? await supabase.from("company_establishments").update(values).eq("id", editing.id).eq("version", editing.version).select("id").maybeSingle()
        : await supabase.from("company_establishments").insert({ ...values, kind, headquarters_id: kind === "branch" ? headquarters?.id : null }).select("id").single();
      if (result.error) {
        setFormError(result.error.code === "23505" ? "CNPJ já cadastrado ou matriz já existente. Atualize a lista e confira os dados." : `Não foi possível salvar: ${result.error.message}`);
        return;
      }
      if (!result.data) { setFormError("Os dados foram alterados por outra pessoa ou sua permissão mudou. Feche e atualize a lista antes de tentar novamente."); return; }
      setDraft(null);
      const refreshed = await load();
      setNotice(refreshed ? "Dados da empresa salvos." : "Dados salvos, mas não foi possível atualizar a lista.");
    } catch (issue) {
      setFormError(`Não foi possível salvar os dados: ${issue instanceof Error ? issue.message : "erro de conexão"}.`);
    } finally {
      setSaving(false);
    }
  }

  const headquarters = companies.find((company) => company.kind === "headquarters");
  return <>
    <section className="panel data-panel company-settings">
      <div className="panel-heading"><div><h2>Dados da empresa</h2><p>Cadastre uma matriz e, quando necessário, suas filiais.</p></div></div>
      <div className="company-settings-content">
        <CompanyLogo supabase={supabase} canEdit={canEdit} />
        <p className="company-settings-warning">Matriz e filiais ainda não têm estoques ou operações separados. Este cadastro não calcula tributos nem emite NF-e, NFC-e ou NFS-e.</p>
        <p>Os regimes são informados manualmente; a consulta do CNPJ não confirma opções tributárias. Confira os dados e a vigência com a contabilidade.</p>
        {notice && <div className="alert success" role="status">{notice}</div>}
        {error && <div className="alert error" role="alert">{error} <button type="button" className="text-button" onClick={() => void load()}>Tentar novamente</button></div>}
        {loading ? <p>Carregando empresas…</p> : loaded && companies.length === 0 ? <p>Nenhuma empresa cadastrada.</p> : null}
        {loaded && companies.length > 0 && <div className="table-wrap"><table><thead><tr><th>ESTABELECIMENTO</th><th>CNPJ</th><th>CRT INFORMADO</th><th></th></tr></thead><tbody>
          {companies.map((company) => <tr key={company.id}><td><strong>{company.legal_name}</strong><small className="cell-sub">{company.kind === "headquarters" ? "Matriz" : "Filial"}</small></td><td>{formatTaxId(company.cnpj, "company")}</td><td>{company.tax_regime_crt} — {crtLabels[company.tax_regime_crt]}</td><td><button type="button" className="text-button" onClick={() => open(company, company.kind)}>{canEdit ? "Editar / Mostrar" : "Mostrar"}</button></td></tr>)}
        </tbody></table></div>}
        {canEdit && <div className="purchase-actions">
          {!headquarters && <button type="button" className="button primary" disabled={!loaded || loading} onClick={() => open(null, "headquarters")}>Cadastrar matriz</button>}
          {headquarters && <button type="button" className="button secondary" disabled={!loaded || loading} onClick={() => open(null, "branch")}>Cadastrar filial</button>}
        </div>}
        {!canEdit && <p>Somente administradores e gerentes podem alterar esses dados.</p>}
      </div>
    </section>
    {draft && <div className="modal-backdrop"><form className="modal-card customer-modal" role="dialog" aria-modal="true" aria-labelledby="company-form-title" onSubmit={(event) => void save(event)}>
      <div className="modal-heading"><div><span className="eyebrow">EMPRESA</span><h2 id="company-form-title">{editing ? "Dados da" : "Cadastrar"} {kind === "headquarters" ? "matriz" : "filial"}</h2></div><button type="button" className="icon-button" aria-label="Fechar" disabled={saving} onClick={() => setDraft(null)}>×</button></div>
      <fieldset className="company-fields" disabled={!canEdit || saving}>
        <section className="form-section"><div className="form-section-heading"><h3>Identificação</h3><span>CNPJ consultado na BrasilAPI</span></div><div className="customer-grid">
          <label>CNPJ<input required maxLength={18} value={formatTaxId(draft.cnpj, "company")} onChange={(event) => change("cnpj", event.target.value)} />{lookup.message && <span className={`lookup-message ${lookup.status}`} role="status" aria-live="polite">{lookup.message}</span>}</label>
          <label>Razão social<input required maxLength={120} value={draft.legal_name} onChange={(event) => change("legal_name", event.target.value)} /></label>
          <label>Nome fantasia<input maxLength={120} value={draft.trade_name} onChange={(event) => change("trade_name", event.target.value)} /></label>
          <label>CNAE principal <span className="optional">(7 dígitos)</span><input inputMode="numeric" maxLength={7} value={draft.cnae_main} onChange={(event) => change("cnae_main", documentDigits(event.target.value).slice(0, 7))} /></label>
          <label>Inscrição estadual {kind === "headquarters" && <span className="optional">(obrigatória para a matriz)</span>}<input required={kind === "headquarters"} maxLength={30} value={draft.state_registration} onChange={(event) => change("state_registration", event.target.value)} /></label>
          <label>Inscrição municipal<input maxLength={30} value={draft.municipal_registration} onChange={(event) => change("municipal_registration", event.target.value)} /></label>
          <label>Telefone<input type="tel" maxLength={30} value={draft.phone} onChange={(event) => change("phone", event.target.value)} /></label>
          <label>E-mail<input type="email" maxLength={254} value={draft.email} onChange={(event) => change("email", event.target.value)} /></label>
        </div></section>
        <section className="form-section"><div className="form-section-heading"><h3>Endereço</h3><span>Revise e complete os dados</span></div><div className="customer-grid">
          <label>CEP<input inputMode="numeric" maxLength={9} value={draft.postal_code} onChange={(event) => change("postal_code", formatPostalCode(event.target.value))} placeholder="00000-000" /></label>
          <label>UF<input maxLength={2} value={draft.state} onChange={(event) => change("state", event.target.value.toUpperCase())} /></label>
          <label className="span-2">Logradouro<input maxLength={160} value={draft.street} onChange={(event) => change("street", event.target.value)} /></label>
          <label>Número<input maxLength={20} value={draft.number} onChange={(event) => change("number", event.target.value)} /></label>
          <label>Complemento<input maxLength={100} value={draft.complement} onChange={(event) => change("complement", event.target.value)} /></label>
          <label>Bairro<input maxLength={100} value={draft.neighborhood} onChange={(event) => change("neighborhood", event.target.value)} /></label>
          <label>Cidade<input maxLength={100} value={draft.city} onChange={(event) => change("city", event.target.value)} /></label>
          <label>Código IBGE do município<input inputMode="numeric" maxLength={7} value={draft.ibge_code} onChange={(event) => change("ibge_code", documentDigits(event.target.value).slice(0, 7))} /></label>
        </div></section>
        <section className="form-section"><div className="form-section-heading"><h3>Dados tributários informados</h3><span>Confirme com a contabilidade</span></div><div className="customer-grid">
          <label>Regime tributário (CRT)<select required value={draft.tax_regime_crt} onChange={(event) => change("tax_regime_crt", event.target.value)}><option value="">Selecione</option><option value="1">1 — Simples Nacional</option><option value="2">2 — Simples Nacional, excesso de sublimite</option><option value="3">3 — Regime normal</option><option value="4">4 — Simples Nacional — MEI</option></select></label>
          <label>Regime de apuração do IRPJ <span className="optional">(quando aplicável)</span><select value={draft.income_tax_regime} onChange={(event) => change("income_tax_regime", event.target.value)}><option value="">Não informado / não aplicável</option><option value="real">Lucro real</option><option value="presumido">Lucro presumido</option><option value="arbitrado">Lucro arbitrado</option><option value="outro">Outro — confirmar com a contabilidade</option></select></label>
          <label>Opção IBS/CBS no Simples Nacional <span className="optional">(quando aplicável)</span><select value={draft.ibs_cbs_simples_option} onChange={(event) => change("ibs_cbs_simples_option", event.target.value)}><option value="">Não informada / não aplicável</option><option value="simples">Apuração no Simples Nacional</option><option value="regular">Regime regular fora do Simples</option></select></label>
          <label>Início de vigência da opção<input type="date" required={Boolean(draft.ibs_cbs_simples_option)} disabled={!draft.ibs_cbs_simples_option} value={draft.ibs_cbs_option_start} onChange={(event) => change("ibs_cbs_option_start", event.target.value)} /></label>
        </div><p className="fiscal-note">O cadastro guarda apenas os dados informados, sem histórico de regimes, cálculo ou validação de enquadramento fiscal. A escolha não é comunicada aos órgãos fiscais. <a href="https://www.gov.br/memp/pt-br/assuntos/noticias/receita-federal-alerta-comeca-hoje-o-prazo-para-opcao-pelo-simples-nacional-e-para-a-escolha-do-modelo-de-recolhimento-do-ibs-e-da-cbs-em-2027" target="_blank" rel="noreferrer">Orientações oficiais sobre IBS/CBS no Simples Nacional</a>.</p></section>
      </fieldset>
      {formError && <div className="alert error" role="alert">{formError}</div>}
      <div className="modal-actions"><button type="button" className="button secondary" disabled={saving} onClick={() => setDraft(null)}>{canEdit ? "Cancelar" : "Fechar"}</button>{canEdit && <button type="submit" className="button primary" disabled={saving || lookup.status === "loading"}>{saving ? "Salvando…" : lookup.status === "loading" ? "Consultando CNPJ…" : "Salvar dados"}</button>}</div>
    </form></div>}
  </>;
}
