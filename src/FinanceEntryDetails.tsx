import { dueState } from "./finance-ledger";
import { FormEvent, useRef, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { allocateCostCenters, parseMoney } from "./finance";
import { FinanceData, FinanceEntry, FinanceRpc, financeMoney, financeToday } from "./finance-ui";

type Props = {
  supabase: SupabaseClient;
  userId: string;
  data: FinanceData;
  entry: FinanceEntry;
  canAdjust: boolean;
  busy: boolean;
  run: FinanceRpc;
  setError: (message: string) => void;
  onEdit: () => void;
  onClose: () => void;
};

export function FinanceEntryDetails({ supabase, userId, data, entry, canAdjust, busy, run, setError, onEdit, onClose }: Props) {
  const [amount, setAmount] = useState((Number(entry.amount) - Number(entry.settled_amount)).toFixed(2));
  const [date, setDate] = useState(financeToday());
  const [method, setMethod] = useState(entry.payment_method ?? "");
  const [account, setAccount] = useState(entry.bank_account_id ?? "");
  const [reason, setReason] = useState("");
  const [reverseId, setReverseId] = useState("");
  const [reverseReason, setReverseReason] = useState("");
  const [through, setThrough] = useState("");
  const [futureDescription, setFutureDescription] = useState("");
  const [futureAmount, setFutureAmount] = useState("");
  const [futureReason, setFutureReason] = useState("");
  const [futureDue, setFutureDue] = useState("");
  const [futureCompetence, setFutureCompetence] = useState("");
  const [futureFields, setFutureFields] = useState<Record<string, boolean>>({});
  const [futureValues, setFutureValues] = useState<Record<string, string>>({});
  const [allocationReason, setAllocationReason] = useState("");
  const [percentages, setPercentages] = useState<Record<string, string>>(() => Object.fromEntries(
    data.allocations.filter((allocation) => allocation.entry_id === entry.id)
      .map((allocation) => [allocation.cost_center_id, (allocation.basis_points / 100).toFixed(2)]),
  ));
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const pendingUpload = useRef<{ file: File; path: string } | null>(null);
  const cancelled = Boolean(entry.cancelled_at);
  const settled = Number(entry.settled_amount);
  const total = Number(entry.amount);
  const settlements = data.settlements.filter((item) => item.entry_id === entry.id);

  async function settle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      const cents = parseMoney(amount);
      if (cents <= 0) throw new Error("Informe um valor maior que zero.");
      if (await run("finance_settle", {
        p_entry_id: entry.id, p_amount: (cents / 100).toFixed(2), p_settled_on: date,
        p_payment_method: method.trim(), p_bank_account_id: account || null,
      }, true)) setAmount("");
    } catch (issue) { setError(issue instanceof Error ? issue.message : "Valor inválido."); }
  }

  async function saveAllocation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      const centers = Object.entries(percentages).filter(([, value]) => value.trim()).map(([id, value]) => ({
        id, basisPoints: parseMoney(value),
      }));
      allocateCostCenters(Math.round(total * 100), centers);
      await run("finance_set_allocations", {
        p_entry_id: entry.id, p_allocations: centers.map((center) => ({ cost_center_id: center.id, basis_points: center.basisPoints })),
        p_reason: allocationReason.trim(),
      }, true);
    } catch (issue) { setError(issue instanceof Error ? issue.message : "Rateio inválido."); }
  }

  async function editFuture(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const changes: Record<string, string | null> = {};
    if (futureDescription.trim()) changes.description = futureDescription.trim();
    try {
      if (futureAmount.trim()) changes.amount = (parseMoney(futureAmount) / 100).toFixed(2);
      if (futureDue) changes.due_date = futureDue;
      if (futureCompetence) changes.competence = futureCompetence;
      for (const [key, enabled] of Object.entries(futureFields)) {
        if (enabled) changes[key] = futureValues[key]?.trim() || null;
      }
      if (!Object.keys(changes).length) throw new Error("Informe ao menos um campo para as próximas ocorrências.");
      await run("finance_edit_series", {
        p_series_id: entry.series_id, p_from_entry_id: entry.id, p_changes: changes, p_reason: futureReason.trim(),
      }, true);
    } catch (issue) { setError(issue instanceof Error ? issue.message : "Alteração inválida."); }
  }

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || uploading) return;
    const extensions: Record<string, string> = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
    const extension = extensions[file.type];
    if (!extension || file.size < 1 || file.size > 10485760 || file.name.length > 255) {
      setError("Selecione PDF, JPEG, PNG ou WebP de até 10 MB, com nome de até 255 caracteres.");
      return;
    }
    if (pendingUpload.current && pendingUpload.current.file !== file) {
      setError("Conclua ou consulte o anexo pendente antes de escolher outro arquivo.");
      return;
    }
    const pending = pendingUpload.current ?? { file, path: `${entry.id}/${userId}/${crypto.randomUUID()}.${extension}` };
    pendingUpload.current = pending;
    setUploading(true);
    try {
      const uploadResult = await supabase.storage.from("finance-attachments").upload(pending.path, file, { contentType: file.type, upsert: false });
      if (uploadResult.error) {
        const registered = await run("finance_register_attachment", {
          p_entry_id: entry.id, p_object_path: pending.path, p_file_name: file.name,
        });
        if (registered) { pendingUpload.current = null; setFile(null); }
        else setError(`Não foi possível confirmar o envio: ${uploadResult.error.message}. Tente novamente com o mesmo arquivo.`);
      } else {
        const registered = await run("finance_register_attachment", {
          p_entry_id: entry.id, p_object_path: pending.path, p_file_name: file.name,
        });
        if (registered) { pendingUpload.current = null; setFile(null); }
      }
    } catch (issue) {
      setError(`Não foi possível confirmar o envio: ${issue instanceof Error ? issue.message : "erro de conexão"}. Tente novamente com o mesmo arquivo.`);
    } finally { setUploading(false); }
  }

  async function download(path: string, name: string) {
    try {
      const { data: blob, error } = await supabase.storage.from("finance-attachments").download(path);
      if (error || !blob) throw new Error(error?.message ?? "Arquivo não retornado.");
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url; link.download = name; link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (issue) { setError(`Não foi possível baixar o anexo: ${issue instanceof Error ? issue.message : "erro de conexão"}.`); }
  }

  return <section className="panel nfe-form sales-payment-form">
    <div className="form-section-heading"><h2>{entry.description}</h2><button className="button secondary" type="button" onClick={onClose}>Voltar</button></div>
    <strong className={dueState(entry,financeToday())==="overdue"?"ledger-overdue":""}>
      {dueState(entry,financeToday())==="overdue"?"Vencido em ":"Vencimento em "}{entry.due_date.split("-").reverse().join("/")}
    </strong>
    <span>Plano de contas · {data.categories.find(x=>x.id===entry.category_id)?.name || "Sem classificação"}</span>
    <p className="field-hint">Original: {financeMoney(Number(entry.original_amount))} · Atual: {financeMoney(total)} · Baixado: {financeMoney(settled)} · Saldo: {financeMoney(total - settled)}</p>
    {!cancelled && <button className="button secondary" type="button" disabled={busy} onClick={onEdit}>Editar ocorrência</button>}
    {!cancelled && settled < total && <form className="form-section" onSubmit={(event) => void settle(event)}>
      <h3>Registrar baixa parcial ou total</h3><div className="customer-grid">
        <label>Valor (R$)<input required inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} /></label>
        <label>Data<input required type="date" min="1900-01-01" max="9999-12-31" value={date} onChange={(event) => setDate(event.target.value)} /></label>
        <label>Forma de pagamento<input required maxLength={60} value={method} onChange={(event) => setMethod(event.target.value)} /></label>
        <label>Conta bancária<select value={account} onChange={(event) => setAccount(event.target.value)}><option value="">Sem conta</option>{data.accounts.filter((item) => item.is_active).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      </div><button className="button primary" disabled={busy}>Confirmar baixa</button>
    </form>}
    <div className="form-section"><h3>Baixas e estornos</h3>
      {!settlements.length ? <p className="field-hint">Nenhuma baixa registrada.</p> : settlements.map((item) => {
        const reversed = data.reversals.some((reversal) => reversal.settlement_id === item.id);
        return <div className="finance-history-row" key={item.id}><span>{item.settled_on} · {financeMoney(Number(item.amount))} · {item.payment_method} {reversed && "· Estornada"}</span>
          {!reversed && <button type="button" className="text-button" onClick={() => { setReverseId(item.id); setReverseReason(""); }}>Estornar</button>}
        </div>;
      })}
      {reverseId && <form onSubmit={(event) => { event.preventDefault(); void run("finance_reverse", { p_settlement_id: reverseId, p_reason: reverseReason.trim() }, true).then((success) => { if (success) setReverseId(""); }); }}>
        <label>Motivo do estorno<input required maxLength={500} value={reverseReason} onChange={(event) => setReverseReason(event.target.value)} /></label>
        <div className="purchase-actions"><button className="button primary" disabled={busy}>Confirmar estorno</button><button type="button" className="button secondary" onClick={() => setReverseId("")}>Voltar</button></div>
      </form>}
    </div>
    {!cancelled && (entry.source_type === "manual" || entry.source_type === "purchase") && settled === 0 && <form className="form-section" onSubmit={(event) => {
      event.preventDefault(); void run("finance_cancel_entry", { p_entry_id: entry.id, p_reason: reason.trim() }, true);
    }}><h3>Cancelar lançamento</h3>{entry.source_type === "purchase" && <p className="field-hint">Somente a conta será cancelada. A compra e o estoque serão mantidos.</p>}<label>Motivo<input required maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} /></label><button className="button secondary" disabled={busy}>Cancelar lançamento</button></form>}
    {entry.series_id && <div className="form-section"><h3>Série de lançamentos</h3>
      <form onSubmit={(event) => { event.preventDefault(); void run("finance_generate_series", { p_series_id: entry.series_id, p_through: through }); }}>
        <label>Gerar ocorrências até<input required type="date" min="1900-01-01" max="9999-12-31" value={through} onChange={(event) => setThrough(event.target.value)} /></label><button className="button secondary" disabled={busy}>Gerar futuras</button>
      </form>
      <form onSubmit={(event) => void editFuture(event)}><p className="field-hint">Altere esta e as próximas ocorrências. As quitadas são preservadas; novas datas seguem a frequência da série.</p>
        <div className="customer-grid"><label>Nova descrição (opcional)<input maxLength={240} value={futureDescription} onChange={(event) => setFutureDescription(event.target.value)} /></label>
          {canAdjust && <label>Novo valor por ocorrência (opcional)<input inputMode="decimal" value={futureAmount} onChange={(event) => setFutureAmount(event.target.value)} /></label>}
          <label>Novo vencimento desta ocorrência (opcional)<input type="date" min="1900-01-01" max="9999-12-31" value={futureDue} onChange={(event) => setFutureDue(event.target.value)} /></label>
          <label>Nova competência desta ocorrência (opcional)<input type="date" min="1900-01-01" max="9999-12-31" value={futureCompetence} onChange={(event) => setFutureCompetence(event.target.value)} /></label>
          <label>Motivo<input required maxLength={500} value={futureReason} onChange={(event) => setFutureReason(event.target.value)} /></label></div>
        <p className="field-hint">Marque os campos adicionais que deseja alterar; selecione vazio para removê-los.</p>
        <div className="customer-grid">
          {([
            ["category_id", "Plano de contas", data.categories.filter((item) => item.direction === entry.direction && item.is_active)],
            ["bank_account_id", "Conta bancária", data.accounts.filter((item) => item.is_active)],
            [entry.direction === "payable" ? "supplier_id" : "customer_id", entry.direction === "payable" ? "Fornecedor" : "Cliente",
              (entry.direction === "payable" ? data.suppliers : data.customers).filter((item) => item.is_active)],
          ] as const).map(([field, label, options]) => <div key={field}>
            <label className="purchase-review"><input type="checkbox" checked={Boolean(futureFields[field])} onChange={(event) => setFutureFields({ ...futureFields, [field]: event.target.checked })} /> Alterar {label.toLowerCase()}</label>
            {futureFields[field] && <label>{label}<select value={futureValues[field] ?? ""} onChange={(event) => setFutureValues({ ...futureValues, [field]: event.target.value })}><option value="">Remover</option>{options.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}</select></label>}
          </div>)}
          {entry.direction === "payable" && <div><label className="purchase-review"><input type="checkbox" checked={Boolean(futureFields.expense_kind)} onChange={(event) => setFutureFields({ ...futureFields, expense_kind: event.target.checked })} /> Alterar classificação</label>
            {futureFields.expense_kind && <label>Despesa<select value={futureValues.expense_kind ?? ""} onChange={(event) => setFutureValues({ ...futureValues, expense_kind: event.target.value })}><option value="">Remover</option><option value="fixed">Fixa</option><option value="variable">Variável</option></select></label>}</div>}
          {([["payment_method", "Forma de pagamento"], ["notes", "Observações"]] as const).map(([field, label]) => <div key={field}>
            <label className="purchase-review"><input type="checkbox" checked={Boolean(futureFields[field])} onChange={(event) => setFutureFields({ ...futureFields, [field]: event.target.checked })} /> Alterar {label.toLowerCase()}</label>
            {futureFields[field] && <label>{label}<input maxLength={field === "notes" ? 4000 : 60} value={futureValues[field] ?? ""} onChange={(event) => setFutureValues({ ...futureValues, [field]: event.target.value })} /></label>}
          </div>)}
        </div>
        <button className="button secondary" disabled={busy}>Alterar futuras</button>
      </form>
    </div>}
    {entry.direction === "payable" && !cancelled && <form className="form-section" onSubmit={(event) => void saveAllocation(event)}>
      <h3>Rateio por centro de custo</h3>
      {data.centers.filter((center) => center.is_active || percentages[center.id]).map((center) => <label key={center.id}>{center.name} (%)
        <input inputMode="decimal" value={percentages[center.id] ?? ""} readOnly={!canAdjust} onChange={(event) => setPercentages({ ...percentages, [center.id]: event.target.value })} />{!center.is_active && <span className="field-hint">Inativo: remova ou reative antes de salvar.</span>}</label>)}
      {!data.centers.length && <p className="field-hint">Cadastre centros de custo para realizar o rateio.</p>}
      {canAdjust && data.centers.length > 0 && <><label>Motivo<input required maxLength={500} value={allocationReason} onChange={(event) => setAllocationReason(event.target.value)} /></label><button className="button secondary" disabled={busy}>Salvar rateio</button></>}
    </form>}
    <div className="form-section"><h3>Anexos privados</h3>
      {data.attachments.filter((item) => item.entry_id === entry.id).map((item) => <button key={item.id} className="text-button" type="button" onClick={() => void download(item.object_path, item.file_name)}>{item.file_name} · baixar</button>)}
      {!cancelled && <form onSubmit={(event) => void upload(event)}><label>Arquivo PDF ou imagem, até 10 MB<input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" disabled={uploading || Boolean(pendingUpload.current)} onChange={(event) => setFile(event.target.files?.[0] ?? null)} /></label><button className="button secondary" disabled={!file || busy || uploading}>{uploading ? "Enviando…" : pendingUpload.current ? "Tentar novamente" : "Anexar"}</button></form>}
    </div>
  </section>;
}
