import { FormEvent, useCallback, useEffect, useState } from "react";
import { SupabaseClient } from "@supabase/supabase-js";
import { CustomerReference } from "./CustomerDocument";
import { fetchAll } from "./customer-history";
import { DraftItem, ItemInput, parseNfeItems } from "./nfe-draft";

type NfeDraft = {
  id: string;
  customer_id: string;
  sale_id: string | null;
  operation: "sale" | "return";
  direction: "incoming" | "outgoing";
  nature: string;
  referenced_key: string | null;
  items: DraftItem[];
  notes: string;
  created_at: string;
};
type DraftForm = Omit<NfeDraft, "id" | "created_at" | "items" | "referenced_key" | "sale_id"> & {
  sale_id: string;
  referenced_key: string;
  items: ItemInput[];
};
type SaleOption = { id: string; sale_number: number; sale_type: "pdv" | "nfce"; total_amount: number; created_at: string };
type SaleItem = { product_name: string; sku: string; quantity: number; unit_price: number };
type ProductOption = { id: string; name: string; sku: string; sale_price: number };

const emptyDraft = (): DraftForm => ({
  customer_id: "", sale_id: "", operation: "sale", direction: "outgoing",
  nature: "", referenced_key: "", items: [], notes: "",
});
const draftColumns = "id,customer_id,sale_id,operation,direction,nature,referenced_key,items,notes,created_at";
const currency = (value: number) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value);

export function NfeDrafts({ supabase, customers, products }: {
  supabase: SupabaseClient;
  customers: CustomerReference[];
  products: ProductOption[];
}) {
  const [drafts, setDrafts] = useState<NfeDraft[]>([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [form, setForm] = useState<DraftForm | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [sales, setSales] = useState<SaleOption[]>([]);
  const [salesLoading, setSalesLoading] = useState(false);
  const [salesError, setSalesError] = useState("");
  const [productId, setProductId] = useState("");
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<NfeDraft | null>(null);

  const loadDrafts = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const rows = await fetchAll<NfeDraft>((start, end) => supabase.from("nfe_drafts")
        .select(draftColumns).order("created_at", { ascending: false }).order("id").range(start, end));
      setDrafts(rows);
      setLoaded(true);
    } catch (issue) {
      setError(`Não foi possível carregar os rascunhos: ${issue instanceof Error ? issue.message : "Erro desconhecido."}`);
    } finally {
      setLoading(false);
    }
  }, [supabase]);

  useEffect(() => { void loadDrafts(); }, [loadDrafts]);

  useEffect(() => {
    let active = true;
    setSales([]);
    setSalesError("");
    if (!form?.customer_id) {
      setSalesLoading(false);
      return () => { active = false; };
    }
    setSalesLoading(true);
    void fetchAll<SaleOption>((start, end) => supabase.from("sales")
      .select("id,sale_number,sale_type,total_amount,created_at").is("cancelled_at",null)
      .eq("customer_id", form.customer_id).order("created_at", { ascending: false }).order("id").range(start, end))
      .then((rows) => { if (active) setSales(rows); }, (issue: unknown) => {
        if (active) setSalesError(`Não foi possível consultar as vendas: ${issue instanceof Error ? issue.message : "Erro desconhecido."}`);
      }).finally(() => { if (active) setSalesLoading(false); });
    return () => { active = false; };
  }, [supabase, form?.customer_id]);

  function startCreate() {
    setForm(emptyDraft());
    setEditingId(null);
    setProductId("");
    setError("");
    setNotice("");
  }

  function startEdit(draft: NfeDraft) {
    setForm({
      customer_id: draft.customer_id, sale_id: draft.sale_id ?? "", operation: draft.operation,
      direction: draft.direction, nature: draft.nature, referenced_key: draft.referenced_key ?? "",
      items: draft.items.map((item) => ({ ...item, quantity: String(item.quantity), unit_price: String(item.unit_price) })),
      notes: draft.notes,
    });
    setEditingId(draft.id);
    setProductId("");
    setError("");
    setNotice("");
  }

  function updateItem(index: number, patch: Partial<ItemInput>) {
    setForm((current) => current && ({ ...current, items: current.items.map((item, i) => i === index ? { ...item, ...patch } : item) }));
  }

  function addProduct() {
    const product = products.find((item) => item.id === productId);
    if (!product) {
      setError("Selecione um produto para adicionar.");
      return;
    }
    setForm((current) => current && ({ ...current, items: [...current.items, {
      description: product.name, sku: product.sku, quantity: "1", unit_price: String(product.sale_price),
    }] }));
    setProductId("");
    setError("");
  }

  async function importSaleItems() {
    if (!form?.sale_id || form.items.length) return;
    setImporting(true);
    setError("");
    try {
      const rows = await fetchAll<SaleItem>((start, end) => supabase.from("sale_items")
        .select("product_name,sku,quantity,unit_price").eq("sale_id", form.sale_id)
        .order("created_at").order("id").range(start, end));
      if (!rows.length) {
        setError("A venda selecionada não possui itens para importar.");
      } else if (rows.length > 200) {
        setError("A venda possui mais de 200 itens; inclua os itens manualmente em rascunhos separados.");
      } else {
        setForm((current) => current && current.sale_id === form.sale_id && current.items.length === 0
          ? { ...current, items: rows.map((item) => ({ description: item.product_name, sku: item.sku, quantity: String(item.quantity), unit_price: String(item.unit_price) })) }
          : current);
      }
    } catch (issue) {
      setError(`Não foi possível importar os itens: ${issue instanceof Error ? issue.message : "Erro desconhecido."}`);
    } finally {
      setImporting(false);
    }
  }

  async function saveDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form || saving) return;
    setError("");
    if (!customers.some((customer) => customer.id === form.customer_id)) {
      setError("Selecione uma pessoa cadastrada.");
      return;
    }
    if (form.sale_id && !sales.some((sale) => sale.id === form.sale_id)) {
      setError("Confirme a venda vinculada para a pessoa selecionada.");
      return;
    }
    if (form.referenced_key && !/^\d{44}$/.test(form.referenced_key)) {
      setError("A chave da nota referenciada deve conter 44 dígitos.");
      return;
    }
    const parsed = parseNfeItems(form.items);
    if (!parsed.ok) { setError(parsed.error); return; }
    const values = {
      customer_id: form.customer_id, sale_id: form.sale_id || null, operation: form.operation,
      direction: form.direction, nature: form.nature.trim(), referenced_key: form.referenced_key || null,
      items: parsed.items, notes: form.notes.trim(),
    };
    setSaving(true);
    const result = editingId
      ? await supabase.from("nfe_drafts").update(values).eq("id", editingId).select("id").single()
      : await supabase.from("nfe_drafts").insert(values).select("id").single();
    if (result.error) {
      setError(`Não foi possível salvar o rascunho: ${result.error.message}`);
    } else {
      setForm(null);
      setNotice("Rascunho salvo. Nenhuma nota foi emitida e o estoque não foi alterado.");
      await loadDrafts();
    }
    setSaving(false);
  }

  async function deleteDraft() {
    if (!deleteTarget || saving) return;
    setSaving(true);
    setError("");
    const { data, error: issue } = await supabase.from("nfe_drafts").delete().eq("id", deleteTarget.id).select("id").maybeSingle();
    if (issue) setError(`Não foi possível excluir o rascunho: ${issue.message}`);
    else if (!data) setError("O rascunho não foi excluído. Atualize a lista e confira suas permissões.");
    else {
      setDeleteTarget(null);
      setNotice("Rascunho excluído.");
      await loadDrafts();
    }
    setSaving(false);
  }

  const itemTotal = form?.items.reduce((sum, item) => sum + (Number(item.quantity) || 0) * (Number(item.unit_price) || 0), 0) ?? 0;
  return <div className="nfe-drafts">
    <div className="alert error sales-fiscal-warning"><strong>Somente rascunhos — sem valor fiscal.</strong> Não há provedor configurado: nenhuma NF-e é emitida ou enviada à SEFAZ. Salvar ou excluir rascunhos não altera o estoque.</div>
    {notice && <div className="alert success sales-notice" role="status">{notice}</div>}
    {error && <div className="alert error sales-notice" role="alert">{error}</div>}
    {form ? <form className="panel nfe-form sales-payment-form" onSubmit={(event) => void saveDraft(event)}>
      <div className="form-section-heading"><h2>{editingId ? "Editar rascunho" : "Novo rascunho de NF-e"}</h2></div>
      <p className="field-hint">Dados preliminares apenas. Tributos, frete, descontos e regras fiscais não são calculados ou validados.</p>
      <div className="customer-grid">
        <label>Operação<select value={form.operation} onChange={(event) => {
          const operation = event.target.value === "return" ? "return" : "sale";
          setForm({ ...form, operation, direction: "outgoing", referenced_key: operation === "sale" ? "" : form.referenced_key });
        }}><option value="sale">Venda</option><option value="return">Devolução</option></select></label>
        <label>Movimentação<select value={form.direction} disabled={form.operation === "sale"} onChange={(event) => setForm({ ...form, direction: event.target.value === "incoming" ? "incoming" : "outgoing" })}><option value="outgoing">Saída</option><option value="incoming">Entrada</option></select></label>
        <label className="span-2">Pessoa vinculada (cliente ou fornecedor cadastrado em Clientes)<select required value={form.customer_id} onChange={(event) => {
          if (form.sale_id && form.items.length) setNotice("Venda desvinculada. Os itens foram mantidos; revise-os para a nova pessoa.");
          setForm({ ...form, customer_id: event.target.value, sale_id: "" });
        }}><option value="">Selecione</option>{customers.map((customer) => <option key={customer.id} value={customer.id}>{customer.name}{customer.is_active ? "" : " · inativo"}</option>)}</select></label>
        <label>Venda vinculada (opcional)<select value={form.sale_id} disabled={!form.customer_id || salesLoading || Boolean(salesError)} onChange={(event) => {
          if (form.items.length) setNotice("O vínculo mudou, mas os itens foram mantidos. Revise-os ou remova-os para importar novamente.");
          setForm({ ...form, sale_id: event.target.value });
        }}><option value="">Rascunho avulso</option>{sales.map((sale) => <option key={sale.id} value={sale.id}>{sale.sale_type.toUpperCase()} #{sale.sale_number} · {currency(sale.total_amount)}</option>)}</select></label>
        <label>Natureza da operação (opcional)<input value={form.nature} maxLength={120} onChange={(event) => setForm({ ...form, nature: event.target.value })} /></label>
        {form.operation === "return" && <label className="span-2">Chave da NF-e original (opcional, 44 dígitos)<input inputMode="numeric" maxLength={44} value={form.referenced_key} onChange={(event) => setForm({ ...form, referenced_key: event.target.value.replace(/\D/g, "") })} /></label>}
      </div>
      {salesLoading && <p className="field-hint">Carregando vendas…</p>}
      {salesError && <div className="alert error" role="alert">{salesError}</div>}
      <p className="field-hint">Só é possível vincular vendas identificadas para a pessoa selecionada. Vendas anônimas não são vinculadas automaticamente.</p>
      <div className="form-section">
        <div className="form-section-heading"><h3>Itens do rascunho</h3></div>
        <div className="nfe-item-actions">
          <label>Produto do catálogo<select value={productId} onChange={(event) => setProductId(event.target.value)}><option value="">Selecione</option>{products.map((product) => <option key={product.id} value={product.id}>{product.name} · {product.sku}</option>)}</select></label>
          <button type="button" className="button secondary" onClick={addProduct}>Adicionar produto</button>
          <button type="button" className="button secondary" onClick={() => setForm({ ...form, items: [...form.items, { description: "", sku: "", quantity: "1", unit_price: "0" }] })}>Adicionar item manual</button>
          <button type="button" className="button secondary" disabled={!form.sale_id || form.items.length > 0 || importing} onClick={() => void importSaleItems()}>{importing ? "Importando…" : "Importar itens da venda"}</button>
        </div>
        <p className="field-hint">A importação exige uma lista vazia e não modifica a venda original.</p>
        {form.items.map((item, index) => <div className="nfe-item" key={index}>
          <label>Descrição<input required maxLength={120} value={item.description} onChange={(event) => updateItem(index, { description: event.target.value })} /></label>
          <label>Código<input maxLength={40} value={item.sku} onChange={(event) => updateItem(index, { sku: event.target.value })} /></label>
          <label>Quantidade<input required type="number" min="0.001" max="999999" step="0.001" value={item.quantity} onChange={(event) => updateItem(index, { quantity: event.target.value })} /></label>
          <label>Valor unitário<input required type="number" min="0" max="999999999" step="0.01" value={item.unit_price} onChange={(event) => updateItem(index, { unit_price: event.target.value })} /></label>
          <button type="button" className="text-button customer-delete" onClick={() => setForm({ ...form, items: form.items.filter((_, i) => i !== index) })}>Remover</button>
        </div>)}
        <strong>Estimativa dos itens: {currency(itemTotal)}</strong>
      </div>
      <label>Observações<input maxLength={4000} value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} /></label>
      <div className="modal-actions"><button type="button" className="button secondary" disabled={saving} onClick={() => { setForm(null); setError(""); }}>Cancelar</button><button type="submit" className="button primary" disabled={saving || importing || salesLoading}>{saving ? "Salvando…" : "Salvar rascunho"}</button></div>
    </form> : <section className="panel data-panel">
      <div className="panel-heading"><div><h2>Rascunhos de NF-e</h2><p>Vendas e devoluções ainda não emitidas.</p></div><button type="button" className="button primary" onClick={startCreate}>Novo rascunho</button></div>
      {loading ? <p className="nfe-empty">Carregando rascunhos…</p> : !loaded ? <div className="nfe-empty"><button type="button" className="button secondary" onClick={() => void loadDrafts()}>Tentar novamente</button></div> : drafts.length === 0 ? <p className="nfe-empty">Nenhum rascunho cadastrado.</p> : <div className="table-wrap"><table><thead><tr><th>RASCUNHO</th><th>PESSOA</th><th>OPERAÇÃO</th><th>DATA</th><th>SITUAÇÃO</th><th>AÇÕES</th></tr></thead><tbody>
        {drafts.map((draft) => <tr key={draft.id}><td><strong>#{draft.id.slice(0, 8)}</strong></td><td>{customers.find((customer) => customer.id === draft.customer_id)?.name ?? "Pessoa não encontrada"}</td><td>{draft.operation === "sale" ? "Venda" : `Devolução · ${draft.direction === "incoming" ? "entrada" : "saída"}`}</td><td>{new Intl.DateTimeFormat("pt-BR").format(new Date(draft.created_at))}</td><td><span className="badge warning">Rascunho</span></td><td><div className="customer-actions"><button type="button" className="text-button" onClick={() => startEdit(draft)}>Abrir / editar</button><button type="button" className="text-button customer-delete" onClick={() => { setDeleteTarget(draft); setError(""); }}>Excluir</button></div></td></tr>)}
      </tbody></table></div>}
    </section>}
    {deleteTarget && <div className="modal-backdrop"><section className="modal-card" role="alertdialog" aria-modal="true" aria-labelledby="nfe-delete-title">
      <h2 id="nfe-delete-title">Excluir rascunho?</h2><p>Esta ação exclui apenas o rascunho, sem alterar vendas ou estoque.</p>
      {error && <div className="alert error" role="alert">{error}</div>}
      <div className="modal-actions"><button type="button" className="button secondary" disabled={saving} onClick={() => setDeleteTarget(null)}>Cancelar</button><button type="button" className="button primary" disabled={saving} onClick={() => void deleteDraft()}>{saving ? "Excluindo…" : "Excluir rascunho"}</button></div>
    </section></div>}
  </div>;
}
