import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { SupabaseClient } from "@supabase/supabase-js";
import { isValidCnpj, isValidCpf } from "./customer-document";
import { fetchAll } from "./customer-history";
import { parsePurchaseXml, PurchaseForm, PurchaseItem, PurchaseProduct, stockQuantity } from "./purchase";
import { loadSuppliers, Supplier } from "./Suppliers";

type Receipt = {
  id: string;
  supplier_name: string;
  invoice_number: string;
  invoice_series: string;
  source: "manual" | "xml";
  created_at: string;
};
type ReceiptPayload = {
  p_request_id: string;
  p_source: "manual" | "xml";
  p_access_key: string | null;
  p_supplier_name: string;
  p_supplier_document: string;
  p_invoice_number: string;
  p_invoice_series: string;
  p_issue_date: string | null;
  p_items: Array<Omit<PurchaseItem, "barcode" | "product_id" | "new_product"> & {
    product_id: string | null;
    new_product: (Omit<NonNullable<PurchaseItem["new_product"]>, "barcode"> & { barcode: string | null }) | null;
  }>;
};

const emptyItem = (): PurchaseItem => ({
  description: "", supplier_code: "", barcode: "", commercial_unit: "UN", quantity: "1",
  conversion_factor: "1", unit_cost: "0", product_id: "", new_product: null,
});
const emptyForm = (): PurchaseForm => ({
  source: "manual", access_key: "", supplier_name: "", supplier_document: "",
  invoice_number: "", invoice_series: "0", issue_date: "", items: [emptyItem()],
});

export function Purchases({ supabase, refreshAppData }: {
  supabase: SupabaseClient;
  refreshAppData: () => Promise<void>;
}) {
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [products, setProducts] = useState<PurchaseProduct[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [form, setForm] = useState<PurchaseForm | null>(null);
  const [reviewed, setReviewed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const requestId = useRef("");
  const pendingPayload = useRef<ReceiptPayload | null>(null);

  const loadReceipts = useCallback(async () => {
    setLoading(true);
    try {
      const [rows, catalog, supplierRows] = await Promise.all([
        fetchAll<Receipt>((start, end) => supabase.from("purchase_receipts")
          .select("id,supplier_name,invoice_number,invoice_series,source,created_at")
          .order("created_at", { ascending: false }).order("id").range(start, end)),
        fetchAll<PurchaseProduct>((start, end) => supabase.from("products")
          .select("id,name,sku,barcode,unit,stock").order("name").order("id").range(start, end)),
        loadSuppliers(supabase),
      ]);
      setReceipts(rows);
      setProducts(catalog);
      setSuppliers(supplierRows);
      setLoaded(true);
    } catch (issue) {
      setLoaded(false);
      setError(`Não foi possível carregar as compras, fornecedores e catálogo: ${issue instanceof Error ? issue.message : "Erro desconhecido."}`);
    } finally {
      setLoading(false);
    }
  }, [supabase]);

  useEffect(() => { void loadReceipts(); }, [loadReceipts]);

  function start(next: PurchaseForm) {
    requestId.current = crypto.randomUUID();
    pendingPayload.current = null;
    setForm(next);
    setReviewed(false);
    setError("");
    setNotice("");
  }

  async function importXml(file: File | undefined) {
    if (!file || importing) return;
    setError("");
    if (file.size > 2_000_000) {
      setError("O arquivo XML deve ter no máximo 2 MB.");
      return;
    }
    setImporting(true);
    try {
      start(parsePurchaseXml(await file.text(), products));
    } catch (issue) {
      setError(`Não foi possível importar o XML: ${issue instanceof Error ? issue.message : "Erro desconhecido."}`);
    } finally {
      setImporting(false);
    }
  }

  function changeForm(patch: Partial<PurchaseForm>) {
    setReviewed(false);
    setForm((current) => current && { ...current, ...patch });
  }

  function changeItem(index: number, patch: Partial<PurchaseItem>) {
    setReviewed(false);
    setForm((current) => current && {
      ...current, items: current.items.map((item, position) => position === index ? { ...item, ...patch } : item),
    });
  }

  function buildPayload(current: PurchaseForm): ReceiptPayload {
    const document = current.supplier_document.toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (!current.supplier_name.trim() || current.supplier_name.trim().length > 120
      || !((/^\d{11}$/.test(document) && isValidCpf(document)) || isValidCnpj(document))
      || !/^\d{1,9}$/.test(current.invoice_number) || !/^\d{1,3}$/.test(current.invoice_series)
      || (current.access_key && !/^[0-9A-Z]{44}$/.test(current.access_key))
      || (current.source === "xml" && !current.access_key)) {
      throw new Error("Confira fornecedor, CPF/CNPJ, número, série e chave da nota.");
    }
    const supplier = suppliers.find((entry) => entry.tax_id === document);
    if (supplier && !supplier.is_active) throw new Error("O fornecedor está inativo. Reative o cadastro antes de registrar a compra.");
    if (current.source === "manual" && !supplier) throw new Error("Selecione um fornecedor cadastrado para a entrada avulsa.");
    if (!current.items.length || current.items.length > 200) throw new Error("Informe entre 1 e 200 itens.");
    const items = current.items.map((item) => {
      if (!item.description.trim() || item.description.trim().length > 120 || item.supplier_code.length > 60
        || !item.commercial_unit.trim() || item.commercial_unit.trim().length > 6
        || stockQuantity(item.quantity, item.conversion_factor) === null
        || !/^\d{1,10}(?:\.\d{1,10})?$/.test(item.unit_cost)) {
        throw new Error("Confira a descrição, unidade, quantidade, fator de conversão e custo dos itens. O resultado deve ser inteiro no estoque.");
      }
      const product = item.new_product;
      if ((!item.product_id && !product) || (item.product_id && product)) throw new Error("Associe ou cadastre um produto para cada item.");
      if (item.product_id && !products.some((entry) => entry.id === item.product_id)) throw new Error("Produto associado não encontrado. Atualize os dados.");
      if (product && (!product.name.trim() || product.name.trim().length > 120 || !product.sku.trim()
        || product.sku.trim().length > 40 || !product.category.trim() || product.category.trim().length > 60
        || !product.unit.trim() || product.unit.trim().length > 6 || !/^\d{1,10}(?:\.\d{1,2})?$/.test(product.sale_price)
        || (product.barcode && !/^(?:\d{8}|\d{12,14})$/.test(product.barcode)))) {
        throw new Error("Confira nome, SKU, categoria, unidade, preço e código de barras do novo produto.");
      }
      return {
        description: item.description.trim(), supplier_code: item.supplier_code.trim(),
        commercial_unit: item.commercial_unit.trim(), quantity: item.quantity,
        conversion_factor: item.conversion_factor, unit_cost: item.unit_cost,
        product_id: item.product_id || null,
        new_product: product ? { ...product, barcode: product.barcode || null } : null,
      };
    });
    return {
      p_request_id: requestId.current, p_source: current.source, p_access_key: current.access_key || null,
      p_supplier_name: current.supplier_name.trim(), p_supplier_document: document,
      p_invoice_number: current.invoice_number, p_invoice_series: current.invoice_series,
      p_issue_date: current.issue_date || null, p_items: items,
    };
  }

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form || saving) return;
    setError("");
    let payload = pendingPayload.current;
    if (!payload) {
      if (!reviewed) { setError("Confirme que revisou os produtos e as quantidades."); return; }
      try {
        payload = buildPayload(form);
      } catch (issue) {
        setError(issue instanceof Error ? issue.message : "Não foi possível validar a compra.");
        return;
      }
      pendingPayload.current = payload;
    }
    setSaving(true);
    try {
      const { data, error: issue } = await supabase.rpc("confirm_purchase_receipt", payload);
      if (issue) {
        if (issue.code === "P0001" || issue.code.startsWith("22") || issue.code.startsWith("23")) {
          pendingPayload.current = null;
          requestId.current = crypto.randomUUID();
          setReviewed(false);
        }
        const detail = issue.code === "23505" ? "Esta nota ou o SKU de um produto novo já está cadastrado." : issue.message;
        setError(`Não foi possível confirmar a entrada: ${detail} Confira o histórico antes de iniciar outra.`);
      } else if (typeof data !== "object" || data === null
        || typeof data.receipt_id !== "string" || typeof data.already_created !== "boolean") {
        setError("O servidor não confirmou a entrada. Tente novamente ou confira o histórico.");
      } else {
        pendingPayload.current = null;
        setForm(null);
        setNotice("Entrada confirmada. O estoque foi atualizado; os preços e custos cadastrados não foram alterados.");
        await Promise.all([loadReceipts(), refreshAppData()]);
      }
    } catch (issue) {
      setError(`Não foi possível confirmar a entrada: ${issue instanceof Error ? issue.message : "Erro de conexão."} Tente novamente ou confira o histórico.`);
    } finally {
      setSaving(false);
    }
  }

  return <div className="purchases">
    <div className="alert error sales-fiscal-warning">
      A consulta automática à SEFAZ ainda não está disponível. O XML importado não tem sua assinatura ou autorização fiscal verificada pelo sistema.
    </div>
    {notice && <div className="alert success sales-notice" role="status">{notice}</div>}
    {error && <div className="alert error sales-notice" role="alert">{error}</div>}
    {form ? <form className="panel nfe-form sales-payment-form" onSubmit={(event) => void confirm(event)}>
      <div className="form-section-heading"><h2>Revisar entrada {form.source === "xml" ? "do XML" : "avulsa"}</h2></div>
      <p className="field-hint">Confira a nota e as sugestões de associação. O estoque só muda após a confirmação.</p>
      <fieldset disabled={saving || Boolean(pendingPayload.current)} className="purchase-fields">
        <div className="customer-grid">
          {form.source === "manual" ? <label>Fornecedor cadastrado<select required value={form.supplier_document} onChange={(event) => {
            const supplier = suppliers.find((entry) => entry.tax_id === event.target.value);
            changeForm({ supplier_name: supplier?.name ?? "", supplier_document: supplier?.tax_id ?? "" });
          }}><option value="">Selecione um fornecedor</option>{suppliers.filter((supplier) => supplier.is_active).map((supplier) => <option key={supplier.id} value={supplier.tax_id}>{supplier.name} · {supplier.tax_id}</option>)}</select></label>
            : <label>Fornecedor no XML<input readOnly value={form.supplier_name} /></label>}
          <label>CPF/CNPJ do fornecedor<input readOnly value={form.supplier_document} /></label>
          <label>Número da nota<input required inputMode="numeric" maxLength={9} value={form.invoice_number} onChange={(event) => changeForm({ invoice_number: event.target.value.replace(/\D/g, "") })} /></label>
          <label>Série<input required inputMode="numeric" maxLength={3} value={form.invoice_series} onChange={(event) => changeForm({ invoice_series: event.target.value.replace(/\D/g, "") })} /></label>
          <label>Data de emissão<input type="date" value={form.issue_date} onChange={(event) => changeForm({ issue_date: event.target.value })} /></label>
          <label>Chave de acesso (opcional na entrada avulsa)<input maxLength={44} value={form.access_key} onChange={(event) => changeForm({ access_key: event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "") })} /></label>
        </div>
        <p className="field-hint">{form.source === "manual"
          ? "Para uma entrada avulsa, cadastre ou reative o fornecedor na página Fornecedores antes de selecioná-lo."
          : suppliers.some((supplier) => supplier.tax_id === form.supplier_document)
            ? "Fornecedor associado pelo CPF/CNPJ do XML. Confira se o cadastro está ativo."
            : "Se o CPF/CNPJ for válido, nome e documento serão cadastrados automaticamente ao confirmar a entrada. Complete os demais dados em Fornecedores."}</p>
        <div className="form-section">
          <div className="form-section-heading"><h3>Itens e produtos do estoque</h3></div>
          {form.items.map((item, index) => <div className="purchase-item" key={index}>
            <div className="customer-grid">
              <label>Descrição na nota<input required maxLength={120} value={item.description} onChange={(event) => changeItem(index, { description: event.target.value })} /></label>
              <label>Código do fornecedor<input maxLength={60} value={item.supplier_code} onChange={(event) => changeItem(index, { supplier_code: event.target.value })} /></label>
              <label>Unidade da nota<input required maxLength={6} value={item.commercial_unit} onChange={(event) => changeItem(index, { commercial_unit: event.target.value })} /></label>
              <label>Quantidade na nota<input required type="number" min="0.0001" step="0.0001" value={item.quantity} onChange={(event) => changeItem(index, { quantity: event.target.value })} /></label>
              <label>Fator de conversão<input required type="number" min="0.000001" step="0.000001" value={item.conversion_factor} onChange={(event) => changeItem(index, { conversion_factor: event.target.value })} /></label>
              <label>Custo unitário na nota<input required type="number" min="0" step="0.0000000001" value={item.unit_cost} onChange={(event) => changeItem(index, { unit_cost: event.target.value })} /></label>
              <label className="span-2">Produto no estoque<select value={item.new_product ? "__new__" : item.product_id} onChange={(event) => {
                if (event.target.value === "__new__") changeItem(index, {
                  product_id: "", new_product: { name: item.description, sku: item.supplier_code.slice(0, 40), category: "", unit: item.commercial_unit, sale_price: "0", barcode: item.barcode },
                });
                else changeItem(index, { product_id: event.target.value, new_product: null });
              }}><option value="">Selecione um produto</option><option value="__new__">Cadastrar novo produto</option>{products.map((product) => <option key={product.id} value={product.id}>{product.name} · {product.sku} · {product.stock} {product.unit}</option>)}</select></label>
            </div>
            <p className="field-hint">GTIN da nota: {item.barcode || "não informado"} · Entrada no estoque: {stockQuantity(item.quantity, item.conversion_factor) ?? "conversão inválida"} unidades. Confira a associação sugerida.</p>
            {item.new_product && <div className="customer-grid">
              {(["name", "sku", "category", "unit", "sale_price", "barcode"] as const).map((field) => <label key={field}>{{
                name: "Nome do novo produto", sku: "SKU", category: "Categoria", unit: "Unidade de estoque", sale_price: "Preço de venda", barcode: "Código de barras",
              }[field]}<input value={item.new_product?.[field] ?? ""} onChange={(event) => {
                if (item.new_product) changeItem(index, { new_product: { ...item.new_product, [field]: event.target.value } });
              }} /></label>)}
            </div>}
            <button type="button" className="text-button customer-delete" onClick={() => changeForm({ items: form.items.filter((_, position) => position !== index) })}>Remover item</button>
          </div>)}
          <button type="button" className="button secondary" onClick={() => changeForm({ items: [...form.items, emptyItem()] })} disabled={form.items.length >= 200}>Adicionar item</button>
        </div>
        <label className="purchase-review"><input type="checkbox" checked={reviewed} onChange={(event) => setReviewed(event.target.checked)} /> Revisei os produtos e quantidades que entrarão no estoque.</label>
      </fieldset>
      <div className="modal-actions">
        <button type="button" className="button secondary" disabled={saving} onClick={() => { setForm(null); pendingPayload.current = null; void loadReceipts(); }}>Cancelar e consultar histórico</button>
        <button type="submit" className="button primary" disabled={saving}>{saving ? "Confirmando…" : pendingPayload.current ? "Tentar novamente" : "Confirmar entrada"}</button>
      </div>
    </form> : <section className="panel data-panel">
      <div className="panel-heading"><div><h2>Entradas de compras</h2><p>Registre notas, associe produtos e confirme a entrada no estoque.</p></div>
        <div className="purchase-actions">
          <label className="button secondary purchase-file">{importing ? "Importando…" : "Importar XML"}<input type="file" accept=".xml,text/xml,application/xml" disabled={!loaded || loading || importing} onChange={(event) => { void importXml(event.target.files?.[0]); event.target.value = ""; }} /></label>
          <button type="button" className="button primary" disabled={!loaded || loading || importing} onClick={() => start(emptyForm())}>Entrada avulsa</button>
        </div>
      </div>
      {loading ? <p className="nfe-empty">Carregando entradas…</p> : !loaded
        ? <p className="nfe-empty"><button type="button" className="button secondary" onClick={() => void loadReceipts()}>Tentar novamente</button></p>
        : receipts.length === 0 ? <p className="nfe-empty">Nenhuma entrada registrada.</p>
          : <div className="table-wrap"><table><thead><tr><th>FORNECEDOR</th><th>NOTA / SÉRIE</th><th>ORIGEM</th><th>ENTRADA</th></tr></thead><tbody>
            {receipts.map((receipt) => <tr key={receipt.id}><td><strong>{receipt.supplier_name}</strong></td><td>{receipt.invoice_number} / {receipt.invoice_series}</td><td>{receipt.source === "xml" ? "XML" : "Avulsa"}</td><td>{new Intl.DateTimeFormat("pt-BR").format(new Date(receipt.created_at))}</td></tr>)}
          </tbody></table></div>}
    </section>}
  </div>;
}
