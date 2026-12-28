import { FormEvent, useState } from "react";
import { parseMoney } from "./finance";
import { FinanceData, FinanceDirection, FinanceEntry, FinanceRpc, financeToday } from "./finance-ui";

type Props = {
  data: FinanceData;
  entry: FinanceEntry | null;
  canAdjust: boolean;
  busy: boolean;
  run: FinanceRpc;
  onClose: () => void;
};

export function FinanceEntryForm({ data, entry, canAdjust, busy, run, onClose }: Props) {
  const [direction, setDirection] = useState<FinanceDirection>(entry?.direction ?? "payable");
  const [description, setDescription] = useState(entry?.description ?? "");
  const [amount, setAmount] = useState(entry ? Number(entry.amount).toFixed(2) : "");
  const [competence, setCompetence] = useState(entry?.competence ?? financeToday());
  const [dueDate, setDueDate] = useState(entry?.due_date ?? financeToday());
  const [customer, setCustomer] = useState(entry?.customer_id ?? "");
  const [supplier, setSupplier] = useState(entry?.supplier_id ?? "");
  const [category, setCategory] = useState(entry?.category_id ?? "");
  const [account, setAccount] = useState(entry?.bank_account_id ?? "");
  const [expenseKind, setExpenseKind] = useState(entry?.expense_kind ?? "");
  const [method, setMethod] = useState(entry?.payment_method ?? "");
  const [notes, setNotes] = useState(entry?.notes ?? "");
  const [mode, setMode] = useState<"single" | "installments" | "recurring" | "purchase">("single");
  const [frequency, setFrequency] = useState("monthly");
  const [count, setCount] = useState("");
  const [endDate, setEndDate] = useState("");
  const [through, setThrough] = useState("");
  const [receipt, setReceipt] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [reason, setReason] = useState("");
  const [validation, setValidation] = useState("");
  const linked = Boolean(entry && entry.source_type !== "manual");
  const fixedOrderAmount = entry?.source_type === "work_order_payment";
  const availableReceipts = data.receipts.filter((item) =>
    !data.entries.some((existing) => existing.source_type === "purchase" && existing.source_id === item.id && !existing.cancelled_at));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setValidation("");
    try {
      const cents = parseMoney(amount);
      if (cents <= 0) throw new Error("Informe um valor maior que zero.");
      const payload = {
        direction, description: description.trim(), amount: (cents / 100).toFixed(2),
        competence, due_date: dueDate, customer_id: customer || null, supplier_id: supplier || null,
        category_id: category || null, bank_account_id: account || null,
        expense_kind: direction === "payable" ? expenseKind || null : null,
        payment_method: method || null, notes,
      };
      let success: boolean;
      if (entry) {
        success = await run("finance_edit_entry", { p_entry_id: entry.id, p_data: payload, p_reason: reason.trim() }, true);
      } else if (mode === "purchase") {
        if (!reviewed) throw new Error("Confirme que revisou a nota, o valor e o vencimento.");
        success = await run("finance_create_purchase_payable", { p_receipt_id: receipt, p_data: payload, p_reviewed: true }, true);
      } else if (mode === "single") {
        success = await run("finance_create_entry", { p_data: payload }, true);
      } else {
        if (mode === "installments" && !count) throw new Error("Informe a quantidade de parcelas.");
        if (mode === "recurring" && !count && !endDate && !through) {
          throw new Error("Para uma recorrência sem prazo, informe até quando gerar.");
        }
        success = await run("finance_create_series", { p_data: {
          series_type: mode, frequency, start_date: dueDate, end_date: endDate || null,
          count: count ? Number(count) : null, amount: payload.amount,
          generate_through: through || null, template: payload,
        } }, true);
      }
      if (success) onClose();
    } catch (issue) {
      setValidation(issue instanceof Error ? issue.message : "Não foi possível validar o lançamento.");
    }
  }

  return <form className="panel nfe-form sales-payment-form" onSubmit={(event) => void submit(event)}>
    <div className="form-section-heading"><h2>{entry ? "Editar lançamento" : "Novo lançamento"}</h2></div>
    <p className="field-hint">{fixedOrderAmount
      ? "O valor de parcelas de ordens de serviço não pode ser alterado no financeiro."
      : "Valores de vendas e ordens de serviço são preservados na origem; alterações financeiras exigem motivo."}</p>
    {validation && <div className="alert error" role="alert">{validation}</div>}
    <fieldset className="purchase-fields" disabled={busy}>
      <div className="customer-grid">
        <label>Tipo<select value={direction} disabled={Boolean(entry)} onChange={(event) => {
          setDirection(event.target.value as FinanceDirection); setCategory(""); setCustomer(""); setSupplier(""); setMode("single");
        }}><option value="payable">A pagar</option><option value="receivable">A receber</option></select></label>
        {!entry && <label>Forma de lançamento<select value={mode} onChange={(event) => { setMode(event.target.value as typeof mode); setReviewed(false); }}>
          <option value="single">Único</option><option value="installments">Parcelado</option><option value="recurring">Recorrente</option>
          {direction === "payable" && <option value="purchase">Compra registrada</option>}
        </select></label>}
        {mode === "purchase" && !entry && <label>Nota de compra<select required value={receipt} onChange={(event) => { setReceipt(event.target.value); setReviewed(false); }}>
          <option value="">Selecione</option>{availableReceipts.map((item) => <option key={item.id} value={item.id}>{item.supplier_name} · nota {item.invoice_number}/{item.invoice_series}</option>)}
        </select></label>}
        <label className="span-2">Descrição<input required maxLength={240} value={description} onChange={(event) => setDescription(event.target.value)} /></label>
        <label>{mode === "installments" && !entry ? "Valor total das parcelas" : "Valor (R$)"}<input required inputMode="decimal" value={amount} readOnly={Boolean(entry && (!canAdjust || fixedOrderAmount))} onChange={(event) => { setAmount(event.target.value); setReviewed(false); }} /></label>
        <label>Competência<input type="date" min="1900-01-01" max="9999-12-31" required value={competence} onChange={(event) => setCompetence(event.target.value)} /></label>
        <label>{mode === "single" || entry ? "Vencimento" : "Primeiro vencimento"}<input type="date" min="1900-01-01" max="9999-12-31" required value={dueDate} onChange={(event) => { setDueDate(event.target.value); setReviewed(false); }} /></label>
        {direction === "receivable" && <label>Cliente<select value={customer} disabled={linked} onChange={(event) => setCustomer(event.target.value)}><option value="">Sem cliente</option>
          {data.customers.filter((item) => item.is_active || item.id === customer).map((item) => <option key={item.id} value={item.id}>{item.name}{item.is_active ? "" : " (inativo)"}</option>)}</select></label>}
        {direction === "payable" && mode !== "purchase" && <label>Fornecedor<select value={supplier} disabled={linked} onChange={(event) => setSupplier(event.target.value)}><option value="">Sem fornecedor</option>
          {data.suppliers.filter((item) => item.is_active || item.id === supplier).map((item) => <option key={item.id} value={item.id}>{item.name}{item.is_active ? "" : " (inativo)"}</option>)}</select></label>}
        <label>Categoria<select value={category} onChange={(event) => setCategory(event.target.value)}><option value="">Sem categoria</option>
          {data.categories.filter((item) => item.direction === direction && (item.is_active || item.id === category)).map((item) => <option key={item.id} value={item.id}>{item.name}{item.is_active ? "" : " (inativa)"}</option>)}</select></label>
        <label>Conta bancária<select value={account} onChange={(event) => setAccount(event.target.value)}><option value="">Sem conta</option>
          {data.accounts.filter((item) => item.is_active || item.id === account).map((item) => <option key={item.id} value={item.id}>{item.name}{item.is_active ? "" : " (inativa)"}</option>)}</select></label>
        {direction === "payable" && <label>Despesa<select value={expenseKind} onChange={(event) => setExpenseKind(event.target.value as typeof expenseKind)}><option value="">Não classificada</option><option value="fixed">Fixa</option><option value="variable">Variável</option></select></label>}
        <label>Forma de pagamento<input maxLength={60} value={method} onChange={(event) => setMethod(event.target.value)} placeholder="Ex.: Pix, boleto" /></label>
        <label className="span-2">Observações<textarea maxLength={4000} value={notes} onChange={(event) => setNotes(event.target.value)} /></label>
        {!entry && (mode === "installments" || mode === "recurring") && <>
          <label>Frequência<select value={frequency} onChange={(event) => setFrequency(event.target.value)}>
            <option value="daily">Diária</option><option value="weekly">Semanal</option><option value="biweekly">Quinzenal</option>
            <option value="monthly">Mensal</option><option value="quarterly">Trimestral</option><option value="yearly">Anual</option>
          </select></label>
          <label>Quantidade {mode === "recurring" ? "(opcional)" : ""}<input type="number" min="1" max="600" step="1" required={mode === "installments"} value={count} onChange={(event) => setCount(event.target.value)} /></label>
          <label>Data final (opcional)<input type="date" min="1900-01-01" max="9999-12-31" value={endDate} onChange={(event) => setEndDate(event.target.value)} /></label>
          {mode === "recurring" && !count && !endDate && <label>Gerar até<input type="date" min="1900-01-01" max="9999-12-31" required value={through} onChange={(event) => setThrough(event.target.value)} /></label>}
        </>}
        {entry && <label className="span-2">Motivo da edição<input required maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} /></label>}
      </div>
      {mode === "purchase" && !entry && <label className="purchase-review"><input type="checkbox" checked={reviewed} onChange={(event) => setReviewed(event.target.checked)} /> Revisei a nota, o valor e o vencimento. O valor não é calculado automaticamente pelos itens da compra.</label>}
    </fieldset>
    <div className="modal-actions"><button type="button" className="button secondary" disabled={busy} onClick={onClose}>Voltar</button><button className="button primary" disabled={busy}>{busy ? "Salvando…" : "Salvar"}</button></div>
  </form>;
}
