import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { SupabaseClient } from "@supabase/supabase-js";
import { isValidCnpj, isValidCpf } from "./customer-document";
import { fetchAll } from "./customer-history";
import { installmentBalance, occurrenceDate, parseMoney, splitInstallments } from "./finance";
import { financeMoney, financeToday } from "./finance-ui";
import { parsePurchaseXml, PurchaseForm, PurchaseItem, PurchaseProduct, purchaseItemsTotalCents, stockQuantity } from "./purchase";
import { loadSuppliers, Supplier } from "./Suppliers";
import type { QueueRow } from "./PartPurchases";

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
type Installment = { amount: string; due_date: string };
type PurchasePayment = {
  mode: "cash" | "installments" | "credit"; method: string; freight: string; discount: string; extra: string;
  supplier_credit: string;
  paid_on: string | null; installments: Installment[];
};

const emptyItem = (): PurchaseItem => ({
  description: "", supplier_code: "", barcode: "", commercial_unit: "UN", quantity: "1",
  conversion_factor: "1", unit_cost: "0", product_id: "", new_product: null,
});
const emptyForm = (): PurchaseForm => ({
  source: "manual", access_key: "", supplier_name: "", supplier_document: "",
  invoice_number: "", invoice_series: "0", issue_date: "", items: [emptyItem()],
});

export function Purchases({ supabase, refreshAppData, financePreview, canConfirmManual, registerProduct, batch, onExit }: {
  registerProduct?: (onCreated: (product: PurchaseProduct) => void) => void;
  batch?: QueueRow[];
  onExit?: (confirmed: boolean) => Promise<void>;
  supabase: SupabaseClient;
  refreshAppData: () => Promise<void>;
  financePreview: boolean;
  canConfirmManual: boolean;
}) {
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [products, setProducts] = useState<PurchaseProduct[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [form, setForm] = useState<PurchaseForm | null>(null);
  const [reviewed, setReviewed] = useState(false);
  const [pendingItem, setPendingItem] = useState(false);
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [step, setStep] = useState(1);
  const [mode, setMode] = useState<"cash" | "installments">("cash");
  const [method, setMethod] = useState("Pix");
  const [paidOn, setPaidOn] = useState(financeToday);
  const [freight, setFreight] = useState("0");
  const [discount, setDiscount] = useState("0");
  const [extra, setExtra] = useState("0");
  const [invoiceTotal, setInvoiceTotal] = useState("");
  const [credit, setCredit] = useState("0");
  const [creditBalance, setCreditBalance] = useState<number | null>(null);
  const [creditError, setCreditError] = useState(false);
  const [creditRefresh, setCreditRefresh] = useState(0);
  const [count, setCount] = useState("2");
  const [firstDue, setFirstDue] = useState(financeToday);
  const [installments, setInstallments] = useState<Installment[]>([]);
  const requestId = useRef("");
  const pendingPayload = useRef<ReceiptPayload | null>(null);
  const pendingPayment = useRef<PurchasePayment | null>(null);
  const manualWizard = form?.source === "manual" && financePreview;
  const supplierId = manualWizard ? suppliers.find((s) => s.tax_id === form?.supplier_document)?.id : undefined;
  useEffect(() => {
    let active = true;
    setCreditBalance(null); setCreditError(false); setCredit("0");
    if (supplierId) void fetchAll<{amount:number}>((a,b) => supabase.from("supplier_credit_moves")
      .select("amount").eq("supplier_id",supplierId).order("id").range(a,b))
      .then((entries) => { if (active) setCreditBalance(entries.reduce((sum,e)=>sum+Math.round(e.amount*100),0)); })
      .catch(() => { if (active) setCreditError(true); });
    return () => { active=false; };
  }, [supabase,supplierId,creditRefresh]);

  const loadReceipts = useCallback(async () => {
    setLoading(true);
    try {
      const [rows, catalog, supplierRows] = await Promise.all([
        batch ? [] : fetchAll<Receipt>((start, end) => supabase.from("purchase_receipts")
          .select("id,supplier_name,invoice_number,invoice_series,source,created_at")
          .order("created_at", { ascending: false }).order("id").range(start, end)),
        fetchAll<PurchaseProduct>((start, end) => supabase.from("products")
          .select("id,name,sku,barcode,unit,stock,cost_price").order("name").order("id").range(start, end)),
        loadSuppliers(supabase),
      ]);
      setReceipts(rows);
      setProducts(catalog);
      setSuppliers(supplierRows);
      if (batch) {
        const name = batch[0].supplier.trim().toLowerCase();
        const matches = supplierRows.filter((s) => s.is_active && name &&
          [s.name, s.trade_name].some((value) => value?.trim().toLowerCase() === name));
        const supplier = batch[0].supplier_id
          ? supplierRows.find(row => row.is_active && row.id === batch[0].supplier_id)
          : matches.length === 1 ? matches[0] : undefined;
        const items = batch.map((row) => {
          const product = catalog.find((entry) => entry.id === row.product_id);
          if (!product) throw new Error("Produto não encontrado. Atualize a lista de solicitações.");
          return { ...emptyItem(), product_id: product.id, description: product.name, supplier_code: product.sku,
            commercial_unit: product.unit, quantity: String(row.quantity - row.received_quantity),
            unit_cost: Number(row.unit_cost || product.cost_price).toFixed(2) };
        });
        requestId.current = crypto.randomUUID();
        setForm({ ...emptyForm(), supplier_name: supplier?.name ?? "", supplier_document: supplier?.tax_id ?? "", items });
      }
      setLoaded(true);
    } catch (issue) {
      setLoaded(false);
      setError(`Não foi possível carregar as compras, fornecedores e catálogo: ${issue instanceof Error ? issue.message : "Erro desconhecido."}`);
    } finally {
      setLoading(false);
    }
  }, [supabase, batch]);

  useEffect(() => { void loadReceipts(); }, [loadReceipts]);

  function start(next: PurchaseForm) {
    requestId.current = crypto.randomUUID();
    pendingPayload.current = null;
    pendingPayment.current = null;
    setForm(next.source === "manual" && financePreview ? { ...next, items: [] } : next);
    setStep(1);
    setPendingItem(false);
    setMode("cash");
    setMethod("Pix");
    setPaidOn(financeToday());
    setFreight("0");
    setDiscount("0");
    setExtra("0");
    setCount("2");
    setFirstDue(financeToday());
    setInstallments([]);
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

  function validateSupplier(current: PurchaseForm) {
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
    if (current.issue_date) occurrenceDate(current.issue_date, "monthly", 0);
    return document;
  }

  function buildPayload(current: PurchaseForm): ReceiptPayload {
    const document = validateSupplier(current);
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
    if (batch) {
      const costs = new Map<string, number>();
      current.items.forEach((item, i) => {
        const row = batch[i];
        if (!/^[1-9]\d{0,5}$/.test(item.quantity) || Number(item.quantity) > row.quantity - row.received_quantity)
          throw new Error(`Confira a quantidade recebida de ${item.description}.`);
        const cents = parseMoney(item.unit_cost);
        if (!cents) throw new Error(`Informe o custo de ${item.description}.`);
        if (costs.has(item.product_id) && costs.get(item.product_id) !== cents)
          throw new Error(`Confira o custo de ${item.description}. Use um custo único por produto.`);
        costs.set(item.product_id, cents);
      });
      if (totalCents(current) !== parseMoney(invoiceTotal)) throw new Error("O total calculado precisa ser igual ao valor da nota.");
    }
    return {
      ...(batch && { invoice_total: (parseMoney(invoiceTotal) / 100).toFixed(2) }),
      p_request_id: requestId.current, p_source: current.source, p_access_key: current.access_key || null,
      p_supplier_name: current.supplier_name.trim(), p_supplier_document: document,
      p_invoice_number: current.invoice_number, p_invoice_series: current.invoice_series,
      p_issue_date: current.issue_date || null, p_items: batch ? items.map((item, i) => ({
        ...item, part_id: batch[i].id, previous: batch[i].received_quantity,
      })) : items,
    };
  }

  function beforeCredit(current: PurchaseForm) {
    return purchaseItemsTotalCents(current.items) + parseMoney(freight) - parseMoney(discount) + parseMoney(extra);
  }
  function totalCents(current: PurchaseForm) {
    const used = parseMoney(credit);
    if (used > (creditBalance ?? 0)) throw new Error("O crédito informado excede o saldo do fornecedor.");
    const total = beforeCredit(current) - used;
    if (!Number.isSafeInteger(total) || total < 0 || (total === 0 && !used) || total > 999999999999) {
      throw new Error("Confira o total, os descontos e o crédito utilizado.");
    }
    return total;
  }

  function paymentPayload(current: PurchaseForm): PurchasePayment {
    const total = totalCents(current);
    const normalized = (value: string) => (parseMoney(value) / 100).toFixed(2);
    if (total === 0) return {
      mode: "credit", method: "Crédito do fornecedor", supplier_credit: normalized(credit),
      freight: normalized(freight), discount: normalized(discount), extra: normalized(extra), paid_on: null, installments: [],
    };
    let parts: Installment[];
    if (mode === "cash") {
      occurrenceDate(paidOn, "monthly", 0);
      parts = [{ amount: (total / 100).toFixed(2), due_date: paidOn }];
    } else {
      if (!/^\d+$/.test(count) || Number(count) < 1 || Number(count) > 60 || installments.length !== Number(count)) {
        throw new Error("Gere as parcelas antes de continuar.");
      }
      const { amounts, remaining } = installmentBalance(total, installments);
      if (remaining !== 0) throw new Error("A soma das parcelas deve ser igual ao total da compra.");
      parts = installments.map((part, index) => {
        occurrenceDate(part.due_date, "monthly", 0);
        return { amount: (amounts[index] / 100).toFixed(2), due_date: part.due_date };
      });
    }
    return {
      mode, supplier_credit: normalized(credit), method: mode === "cash" ? method : "Boleto", freight: normalized(freight),
      discount: normalized(discount), extra: normalized(extra), paid_on: mode === "cash" ? paidOn : null,
      installments: parts,
    };
  }

  function generateInstallments() {
    if (!form) return;
    try {
      if (!/^\d+$/.test(count) || Number(count) < 1 || Number(count) > 60) throw new Error("Informe entre 1 e 60 parcelas.");
      const amounts = splitInstallments(totalCents(form), Number(count));
      setInstallments(amounts.map((amount, index) => ({
        amount: (amount / 100).toFixed(2), due_date: occurrenceDate(firstDue, "monthly", index),
      })));
      setError("");
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "Não foi possível gerar as parcelas.");
    }
  }

  function nextStep() {
    if (!form) return;
    try {
      if (step === 1) validateSupplier(form);
      if (step === 2) { buildPayload(form); purchaseItemsTotalCents(form.items); }
      if (step === 3) paymentPayload(form);
      setError("");
      setReviewed(false);
      setStep((current) => Math.min(current + 1, 4));
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "Não foi possível validar esta etapa.");
    }
  }

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form || saving) return;
    if (manualWizard && step < 4) return;
    setError("");
    let payload = pendingPayload.current;
    if (!payload) {
      if (!reviewed) { setError("Confirme que revisou os produtos e as quantidades."); return; }
      try {
        payload = buildPayload(form);
        if (manualWizard) {
          if (!canConfirmManual) throw new Error("Seu perfil não pode confirmar compras manuais.");
          pendingPayment.current = paymentPayload(form);
        }
      } catch (issue) {
        setError(issue instanceof Error ? issue.message : "Não foi possível validar a compra.");
        return;
      }
      pendingPayload.current = payload;
    }
    setSaving(true);
    let confirmed = false;
    try {
      const { data, error: issue } = manualWizard
        ? await supabase.rpc(batch ? "confirm_part_invoice" : "confirm_manual_purchase", { p_request_id: payload.p_request_id, p_receipt: payload, p_payment: pendingPayment.current })
        : await supabase.rpc("confirm_purchase_receipt", payload);
      if (issue) {
        if (issue.code === "P0001" || issue.code.startsWith("22") || issue.code.startsWith("23")) {
          pendingPayload.current = null;
          pendingPayment.current = null;
          requestId.current = crypto.randomUUID();
          setReviewed(false);
        }
        const detail = issue.code === "23505" ? "Esta nota ou o SKU de um produto novo já está cadastrado." : issue.message;
        setError(`Não foi possível confirmar a entrada: ${detail} Confira o histórico antes de iniciar outra.`);
      } else if (typeof data !== "object" || data === null
        || typeof data.receipt_id !== "string" || typeof data.already_created !== "boolean") {
        setError("O servidor não confirmou a entrada. Tente novamente ou confira o histórico.");
      } else {
        confirmed = true;
        pendingPayload.current = null;
        pendingPayment.current = null;
        if (batch && onExit) { await onExit(true); return; }
        setForm(null);
        setNotice(manualWizard
          ? "Compra confirmada. Estoque e financeiro foram atualizados; preços e custos cadastrados não foram alterados."
          : "Entrada confirmada. O estoque foi atualizado; os preços e custos cadastrados não foram alterados.");
        await Promise.all([loadReceipts(), refreshAppData()]);
      }
    } catch (issue) {
      const detail = issue instanceof Error ? issue.message : "Erro de conexão.";
      setError(confirmed
        ? `Entrada confirmada, mas não foi possível atualizar os dados: ${detail} Consulte o histórico.`
        : `Não foi possível confirmar a entrada: ${detail} Tente novamente ou confira o histórico.`);
    } finally {
      setSaving(false);
    }
  }

  let totalPreview = "";
  let covered = false;
  let installmentPreview = "";
  if (form && manualWizard && step === 3) {
    try {
      const total = totalCents(form);
      totalPreview = financeMoney(total / 100);
      covered = total === 0;
      if (!covered && mode === "installments" && installments.length) {
        const { sum, remaining } = installmentBalance(total, installments);
        const difference = financeMoney(Math.abs(remaining) / 100);
        const status = remaining === 0 ? "Valores conferem." :
          remaining > 0 ? `Falta distribuir ${difference}.` : `Excede o total em ${difference}.`;
        installmentPreview = `Soma das parcelas: ${financeMoney(sum / 100)}. ${status}`;
      }
    } catch (issue) {
      const message = issue instanceof Error ? issue.message : "Não foi possível calcular o total.";
      if (totalPreview) installmentPreview = message;
      else totalPreview = message;
    }
  }

  let balance = "";
  let matchesInvoice = false;
  if (batch && form && step === 2) {
    try {
      const total = totalCents(form);
      balance = `Itens: ${financeMoney(purchaseItemsTotalCents(form.items) / 100)} · Total calculado: ${financeMoney(total / 100)}`;
      const diff = parseMoney(invoiceTotal) - total;
      balance += diff === 0 ? " · Valor confere" :
        ` · ${diff > 0 ? "Faltam" : "Excede em"} ${financeMoney(Math.abs(diff) / 100)}`;
      matchesInvoice = diff === 0;
    } catch (issue) {
      balance = balance ? balance + " · Informe o valor da nota." : issue instanceof Error ? issue.message : "Confira quantidades, custos e ajustes.";
    }
  }
  if (batch && !form) return <section className="panel part-tabs">
    <p>{error || "Carregando dados da nota…"}</p>
    <button type="button" className="text-button" onClick={() => void onExit?.(false)}>Voltar às peças</button>
  </section>;
  let suggestion = 0;
  let remainingCredit = "";
  if (creditBalance && form && (step === 2 || step === 3)) {
    try {
      suggestion = Math.min(creditBalance, Math.max(0,beforeCredit(form)));
      if (batch && invoiceTotal.trim()) {
        const difference = beforeCredit(form) - parseMoney(invoiceTotal);
        if (difference > 0) suggestion = Math.min(suggestion, difference);
      }
      remainingCredit = financeMoney((creditBalance - parseMoney(credit))/100);
    } catch { /* Valores em edição. */ }
  }
  const adjustments = <>
    <label>Frete (R$)<input inputMode="decimal" value={freight} onChange={(event) => setFreight(event.target.value)} /></label>
    <label>Desconto comercial sem crédito (R$)<input inputMode="decimal" value={discount} onChange={(event) => setDiscount(event.target.value)} /></label>
    <label>Outros acréscimos (R$)<input inputMode="decimal" value={extra} onChange={(event) => setExtra(event.target.value)} /></label>
    {creditError ? <p>Saldo indisponível. <button type="button" className="text-button" onClick={()=>setCreditRefresh(creditRefresh+1)}>Consultar novamente</button></p> :
      supplierId && creditBalance === null ? <p>Consultando crédito do fornecedor…</p> :
      supplierId && creditBalance === 0 ? <p>Sem crédito disponível para este fornecedor. <button type="button" className="text-button" onClick={() => setCreditRefresh(creditRefresh + 1)}>Atualizar saldo</button></p> :
      !!creditBalance && <div className="form-section span-2">
        <strong>Crédito disponível: {financeMoney(creditBalance/100)}</strong>
        <label>Crédito do fornecedor a abater (R$)<input inputMode="decimal" value={credit} onChange={(e)=>{ setCredit(e.target.value); setInstallments([]); }} /></label>
        <div className="purchase-actions"><button type="button" className="text-button" disabled={!suggestion}
          onClick={() => { setCredit((suggestion/100).toFixed(2).replace(".",",")); setInstallments([]); }}>Usar crédito de {financeMoney(suggestion/100)}</button>
          {remainingCredit && <span>Saldo após a compra: {remainingCredit}</span>}</div>
        <p className="field-hint">Informe os itens antes do abatimento. Não repita esse crédito no desconto comercial.</p>
      </div>}
  </>;
  return <div className="purchases">
    <div className="alert error sales-fiscal-warning">
      A consulta automática à SEFAZ ainda não está disponível. O XML importado não tem sua assinatura ou autorização fiscal verificada pelo sistema.
    </div>
    {notice && <div className="alert success sales-notice" role="status">{notice}</div>}
    {error && <div className="alert error sales-notice" role="alert">{error}</div>}
    {form ? <form className="panel nfe-form sales-payment-form" noValidate={Boolean(manualWizard)} onSubmit={(event) => void confirm(event)}>
      <div className="form-section-heading"><h2>{manualWizard
        ? `${batch ? "Nota de peças das OS" : "Entrada de compra"} · etapa ${step} de 4`
        : `Revisar entrada ${form.source === "xml" ? "do XML" : "avulsa"}`}</h2></div>
      <p className="field-hint">{manualWizard
        ? "1. Fornecedor e nota  →  2. Itens  →  3. Pagamento  →  4. Conferência"
        : "Confira a nota e as sugestões de associação. O estoque só muda após a confirmação."}</p>
      <fieldset disabled={saving || Boolean(pendingPayload.current)} className="purchase-fields">
        {(!manualWizard || step === 1) && <>
        {batch && <p>Fornecedor indicado nas solicitações: <strong>{batch[0].supplier || "Não informado"}</strong>. Confira o cadastro que emitiu a nota.</p>}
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
          {manualWizard && supplierId && <p role="status">{creditError ? "Não foi possível consultar o crédito." :
            creditBalance === null ? "Consultando saldo…" :
            `Crédito disponível de ${financeMoney(creditBalance / 100)}. ${creditBalance > 0 ? (batch ? "Aplique na conferência da nota, na etapa 2." : "Aplique no pagamento, na etapa 3.") : ""}`}</p>}
        </>}
        {batch && step === 2 && <div className="form-section">
          <h3>Conferência da nota {form.invoice_number} · {form.supplier_name}</h3>
          <p className="field-hint">Informe o que chegou. O saldo pendente ficará em A conferir. O custo unitário será atualizado nas solicitações e no cadastro do produto, sem ratear o frete.</p>
          <div className="table-wrap"><table className="invoice-parts"><thead><tr>
            <th>OS / Peça</th><th>Pendente</th><th>Recebida</th><th>Custo unitário (R$)</th><th>Subtotal</th>
          </tr></thead><tbody>{form.items.map((item, i) => {
            const row = batch[i];
            const remaining = row.quantity - row.received_quantity;
            let subtotal = "—";
            try { subtotal = financeMoney(purchaseItemsTotalCents([item]) / 100); } catch { /* Edição incompleta. */ }
            return <tr key={row.id}><td>#{row.work_orders.os_number} · {item.description}<small className="cell-sub">{item.supplier_code}</small></td>
              <td>{remaining}</td><td><input aria-label={`Quantidade recebida de ${item.description} OS ${row.work_orders.os_number}`} type="number" min="1" max={remaining} step="1"
                value={item.quantity} onChange={(e) => changeItem(i, { quantity: e.target.value })} /></td>
              <td><input inputMode="decimal" aria-label={`Custo de ${item.description} OS ${row.work_orders.os_number}`}
                value={item.unit_cost.replace(".", ",")} onChange={(e) => {
                  const cost = e.target.value.replace(",", ".");
                  changeForm({ items: form.items.map((entry) => entry.product_id === item.product_id ? { ...entry, unit_cost: cost } : entry) });
                }} /></td><td>{subtotal}</td></tr>;
          })}</tbody></table></div>
          <div className="customer-grid">
            <label>Valor total da nota (R$)<input inputMode="decimal" placeholder="0,00" value={invoiceTotal} onChange={(e) => setInvoiceTotal(e.target.value)} /></label>
            {adjustments}
          </div>
          <div role="status" className={matchesInvoice ? "alert success" : "purchase-sum"}>{balance}</div>
        </div>}
        {!batch && manualWizard && step === 2 && <PurchaseCart products={products} items={form.items} onPending={setPendingItem}
          onChange={(items) => { changeForm({ items }); setError(""); }}
          onRegister={(select) => registerProduct?.((product) => {
            setProducts((previous) => [product, ...previous.filter((p) => p.id !== product.id)]);
            select(product);
          })} />}
        {!manualWizard &&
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
        </div>}
        {manualWizard && step === 3 && <div className="form-section">
          <div className="form-section-heading"><h3>Pagamento da compra</h3></div>
          <p>Subtotal dos itens: <strong>{financeMoney(purchaseItemsTotalCents(form.items) / 100)}</strong></p>
          <div className="customer-grid">
            {batch ? <div className="span-2">
              <strong>Crédito aplicado {financeMoney(parseMoney(credit)/100)}</strong>
              <button type="button" className="text-button" disabled={saving || Boolean(pendingPayload.current)}
                onClick={() => setStep(2)}>Conferir nota e ajustar crédito</button>
            </div> : adjustments}
            {covered ? <p>Nota integralmente compensada pelo crédito. Nenhuma conta a pagar será criada.</p> : <>
            <label>Condição de pagamento<select value={mode} onChange={(event) => {
              setMode(event.target.value === "cash" ? "cash" : "installments"); setInstallments([]);
            }}><option value="cash">À vista — já pago</option><option value="installments">Boleto a prazo</option></select></label>
            {mode === "cash" ? <>
              <label>Forma de pagamento<select value={method} onChange={(event) => setMethod(event.target.value)}>
                <option>Pix</option><option>Dinheiro</option><option>Cartão de débito</option><option>Cartão de crédito</option><option>Transferência</option><option>Boleto</option>
              </select></label>
              <label>Data do pagamento<input type="date" min="1900-01-01" max="9999-12-31" value={paidOn} onChange={(event) => setPaidOn(event.target.value)} /></label>
            </> : <>
              <label>Quantidade de parcelas<input type="number" min="1" max="60" step="1" value={count} onChange={(event) => { setCount(event.target.value); setInstallments([]); }} /></label>
              <label>Primeiro vencimento<input type="date" min="1900-01-01" max="9999-12-31" value={firstDue} onChange={(event) => { setFirstDue(event.target.value); setInstallments([]); }} /></label>
            </>}
            </>}
          </div>
          <p><strong>Total da compra:</strong> {totalPreview}</p>
          {!covered && mode === "installments" && <>
            <p className="field-hint">Gere parcelas mensais iguais e ajuste os valores ou vencimentos quando necessário. Se alterar o total, confira ou gere novamente.</p>
            <button type="button" className="button secondary" onClick={generateInstallments}>Gerar parcelas</button>
            <p role="status">{installmentPreview}</p>
            {installments.map((part, index) => <div className="customer-grid" key={index}>
              <label>Parcela {index + 1} — valor (R$)<input inputMode="decimal" value={part.amount} onChange={(event) =>
                setInstallments((current) => current.map((entry, position) => position === index ? { ...entry, amount: event.target.value } : entry))} /></label>
              <label>Vencimento<input type="date" min="1900-01-01" max="9999-12-31" value={part.due_date} onChange={(event) =>
                setInstallments((current) => current.map((entry, position) => position === index ? { ...entry, due_date: event.target.value } : entry))} /></label>
            </div>)}
          </>}
        </div>}
        {manualWizard && step === 4 && <div className="form-section">
          <div className="form-section-heading"><h3>Confira antes de confirmar</h3></div>
          <p><strong>Fornecedor:</strong> {form.supplier_name} · {form.supplier_document}</p>
          <p><strong>Nota:</strong> {form.invoice_number} / {form.invoice_series} · Emissão: {form.issue_date || "não informada"}</p>
          {batch && <p>Valor conferido da nota: <strong>{financeMoney(parseMoney(invoiceTotal) / 100)}</strong>. A confirmação atualiza o custo dos produtos e das solicitações. Os preços de venda permanecem iguais.</p>}
          <div className="table-wrap"><table><thead><tr><th>ITEM</th><th>QUANTIDADE</th><th>CUSTO UNITÁRIO</th><th>ESTOQUE</th></tr></thead><tbody>
            {form.items.map((item, index) => <tr key={index}><td>{batch && `OS #${batch[index].work_orders.os_number} · `}{item.description}</td><td>{item.quantity} {item.commercial_unit}</td>
              <td>R$ {item.unit_cost}</td><td>{stockQuantity(item.quantity, item.conversion_factor)} · {item.new_product?.name ?? products.find((product) => product.id === item.product_id)?.name}</td></tr>)}
          </tbody></table></div>
          <p><strong>Subtotal:</strong> {financeMoney(purchaseItemsTotalCents(form.items) / 100)} · <strong>Frete:</strong> {financeMoney(parseMoney(freight) / 100)}
            {" "}· <strong>Desconto:</strong> {financeMoney(parseMoney(discount) / 100)} · <strong>Acréscimos:</strong> {financeMoney(parseMoney(extra) / 100)}</p>
          {parseMoney(credit)>0 && <p><strong>Crédito utilizado:</strong> {financeMoney(parseMoney(credit)/100)} · Saldo restante: {financeMoney(((creditBalance??0)-parseMoney(credit))/100)}</p>}
          <p><strong>Total:</strong> {financeMoney(totalCents(form) / 100)} · <strong>Pagamento:</strong> {!totalCents(form) ? "Quitado com crédito do fornecedor" : mode === "cash" ? `${method} à vista — quitado` : "Boleto a prazo"}</p>
          <ul>{paymentPayload(form).installments.map((part, index) => <li key={index}>Parcela {index + 1}: {financeMoney(parseMoney(part.amount) / 100)} — {part.due_date.split("-").reverse().join("/")}</li>)}</ul>
          <p className="field-hint">A confirmação registra a compra, atualiza o estoque e cria os lançamentos financeiros juntos.</p>
        </div>}
        {(!manualWizard || step === 4) && <label className="purchase-review"><input type="checkbox" checked={reviewed} onChange={(event) => setReviewed(event.target.checked)} /> {manualWizard ? "Revisei a compra, o estoque e o pagamento." : "Revisei os produtos e quantidades que entrarão no estoque."}</label>}
      </fieldset>
      <div className="modal-actions">
        <button type="button" className="button secondary" disabled={saving} onClick={() => { if (batch) return void onExit?.(false); setForm(null); pendingPayload.current = null; pendingPayment.current = null; void loadReceipts(); }}>{batch ? "Voltar à seleção" : "Cancelar e consultar histórico"}</button>
        {manualWizard && step > 1 && <button type="button" className="button secondary" disabled={saving || Boolean(pendingPayload.current)} onClick={() => { setError(""); setPendingItem(false); setStep(step - 1); }}>Voltar</button>}
        {manualWizard && step < 4
          ? <button type="button" className="button primary" disabled={step === 2 && (pendingItem || !form.items.length || (!!batch && !matchesInvoice))} onClick={nextStep}>{batch && step === 2 ? "Ir para pagamento" : "Próximo"}</button>
          : <button type="submit" className="button primary" disabled={saving}>{saving ? "Confirmando…" : pendingPayload.current ? "Tentar novamente" : "Confirmar entrada"}</button>}
      </div>
    </form> : <section className="panel data-panel">
      <div className="panel-heading"><div><h2>Entradas de compras</h2><p>Registre notas, associe produtos e confirme a entrada no estoque.</p></div>
        <div className="purchase-actions">
          <label className="button secondary purchase-file">{importing ? "Importando…" : "Importar XML"}<input type="file" accept=".xml,text/xml,application/xml" disabled={!loaded || loading || importing} onChange={(event) => { void importXml(event.target.files?.[0]); event.target.value = ""; }} /></label>
          <button type="button" className="button primary" disabled={!loaded || loading || importing || (financePreview && !canConfirmManual)} onClick={() => start(emptyForm())}>Entrada avulsa</button>
        </div>
      </div>
      {financePreview && !canConfirmManual && <p className="field-hint">A confirmação de compra manual é restrita a administradores, gerentes e financeiro.</p>}
      {loading ? <p className="nfe-empty">Carregando entradas…</p> : !loaded
        ? <p className="nfe-empty"><button type="button" className="button secondary" onClick={() => void loadReceipts()}>Tentar novamente</button></p>
        : receipts.length === 0 ? <p className="nfe-empty">Nenhuma entrada registrada.</p>
          : <div className="table-wrap"><table><thead><tr><th>FORNECEDOR</th><th>NOTA / SÉRIE</th><th>ORIGEM</th><th>ENTRADA</th></tr></thead><tbody>
            {receipts.map((receipt) => <tr key={receipt.id}><td><strong>{receipt.supplier_name}</strong></td><td>{receipt.invoice_number} / {receipt.invoice_series}</td><td>{receipt.source === "xml" ? "XML" : "Avulsa"}</td><td>{new Intl.DateTimeFormat("pt-BR").format(new Date(receipt.created_at))}</td></tr>)}
          </tbody></table></div>}
    </section>}
  </div>;
}

function PurchaseCart({ products, items, onChange, onRegister, onPending }: {
  products: PurchaseProduct[];
  items: PurchaseItem[];
  onChange: (items: PurchaseItem[]) => void;
  onRegister: (select: (product: PurchaseProduct) => void) => void;
  onPending: (pending: boolean) => void;
}) {
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<PurchaseProduct | null>(null);
  const [quantity, setQuantity] = useState("1");
  const [cost, setCost] = useState("");
  const [warning, setWarning] = useState("");
  const [editing, setEditing] = useState<number | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const quantityInput = useRef<HTMLInputElement>(null);
  const term = search.trim().toLowerCase();
  const matches = products.filter((product) =>
    [product.name, product.sku, product.barcode].some((value) => value?.toLowerCase().includes(term)));
  const total = items.length ? purchaseItemsTotalCents(items) : 0;

  function select(product: PurchaseProduct, index: number | null = null) {
    const line = index === null ? null : items[index];
    setSelected(product);
    setQuantity(line?.quantity ?? "1");
    setCost((line?.unit_cost ?? Number(product.cost_price).toFixed(2)).replace(".", ","));
    setEditing(index);
    setWarning("");
    onPending(true);
    requestAnimationFrame(() => { quantityInput.current?.focus(); quantityInput.current?.select(); });
  }

  function reset() {
    setSelected(null);
    setEditing(null);
    setSearch("");
    setWarning("");
    onPending(false);
    requestAnimationFrame(() => searchInput.current?.focus());
  }

  function add() {
    if (!selected) return;
    if (!/^\d{1,6}$/.test(quantity) || !Number(quantity)) return setWarning("Informe uma quantidade inteira de 1 a 999999.");
    const unitCost = cost.trim().replace(",", ".");
    if (!/^\d{1,10}(?:\.\d{1,10})?$/.test(unitCost)) return setWarning("Confira o custo unitário.");
    const line: PurchaseItem = {
      ...emptyItem(), product_id: selected.id, description: selected.name, supplier_code: selected.sku,
      barcode: selected.barcode ?? "", commercial_unit: selected.unit, quantity, unit_cost: unitCost,
    };
    const next = editing === null ? [...items, line] : items.map((item, i) => i === editing ? line : item);
    try {
      purchaseItemsTotalCents(next);
      onChange(next);
      reset();
    } catch (issue) {
      setWarning(issue instanceof Error ? issue.message : "Confira os itens.");
    }
  }

  return <div className="form-section purchase-cart">
    {!selected ? <>
      <div className="form-section-heading"><h3>Adicionar produto</h3>
        <button type="button" className="button secondary" onClick={() => onRegister(select)}>+ Cadastrar produto</button>
      </div>
      <label>Buscar no estoque<input ref={searchInput} autoFocus type="search" placeholder="Nome, SKU ou código de barras"
        value={search} onChange={(event) => setSearch(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          const exact = matches.filter((p) => p.sku.toLowerCase() === term || p.barcode === term);
          if (term && exact.length === 1) select(exact[0]);
          else if (matches.length === 1) select(matches[0]);
        }} /></label>
      <div className="purchase-results">
        {matches.map((p) => <button type="button" key={p.id} onClick={() => select(p)}>
          <span><strong>{p.name}</strong> · {p.sku}</span><span>Estoque: {p.stock} {p.unit}</span>
        </button>)}
        {!matches.length && <p className="field-hint">Nenhum produto encontrado. Use “Cadastrar produto” para incluí-lo no estoque.</p>}
      </div>
    </> : <>
      <div className="form-section-heading"><h3>{selected.name} · {selected.sku}</h3>
        <button type="button" className="text-button" onClick={reset}>{editing === null ? "Trocar produto" : "Cancelar edição"}</button>
      </div>
      <div className="purchase-add" onKeyDown={(event) => {
        if (event.key === "Enter" && event.target instanceof HTMLInputElement) { event.preventDefault(); add(); }
      }}>
        <label>Quantidade ({selected.unit})<input ref={quantityInput} inputMode="numeric" value={quantity} onChange={(e) => setQuantity(e.target.value)} /></label>
        <label>Custo unitário (R$)<input inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} /></label>
        <button type="button" className="button primary" onClick={add}>{editing === null ? "Adicionar item" : "Salvar alteração"}</button>
      </div>
      {warning && <p role="alert" className="alert error">{warning}</p>}
    </>}
    <div className="purchase-sum" role="status"><span>Itens adicionados ({items.length})</span>
      <strong>Total acumulado: {financeMoney(total / 100)}</strong></div>
    {!items.length ? <p className="field-hint">Selecione um produto e confirme a quantidade para iniciar a lista.</p> :
      <div className="table-wrap"><table className="cart-table"><thead><tr>
        <th>Produto</th><th>Qtd.</th><th>Custo unitário</th><th>Subtotal</th><th>Ações</th>
      </tr></thead><tbody>{items.map((line, i) => <tr key={i}>
        <td><strong>{line.description}</strong><small className="cell-sub">{line.supplier_code}</small></td>
        <td>{line.quantity} {line.commercial_unit}</td><td>R$ {line.unit_cost.replace(".", ",")}</td>
        <td>{financeMoney(purchaseItemsTotalCents([line]) / 100)}</td>
        <td><button type="button" className="text-button" disabled={!!selected} onClick={() => {
          const product = products.find((p) => p.id === line.product_id);
          if (product) select(product, i);
        }}>Editar</button>{" "}
        <button type="button" className="text-button customer-delete" disabled={!!selected}
          onClick={() => onChange(items.filter((_, index) => index !== i))}>Remover</button></td>
      </tr>)}</tbody></table></div>}
  </div>;
}
