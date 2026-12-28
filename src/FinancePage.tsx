import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll } from "./customer-history";
import { financeStatus } from "./finance";
import { FinanceEntryForm } from "./FinanceEntryForm";
import { FinanceEntryDetails } from "./FinanceEntryDetails";
import { FinanceDictionaries } from "./FinanceDictionaries";
import {
  FinanceAllocation, FinanceAttachment, FinanceCategory, FinanceData, FinanceEntry, FinanceNamed,
  FinanceReceipt, FinanceReversal, FinanceSeries, FinanceSettlement, definiteFinanceFailure, financeMoney, financeToday, validFinanceResult,
} from "./finance-ui";

type Pending = { name: string; args: Record<string, unknown>; fingerprint: string };
const emptyData: FinanceData = {
  entries: [], customers: [], suppliers: [], categories: [], accounts: [], centers: [],
  settlements: [], reversals: [], attachments: [], allocations: [], receipts: [], series: [],
};
const labels = {
  pending: "Pendente", due_today: "Vence hoje", overdue: "Vencido", partial: "Parcialmente pago",
  paid: "Pago/Recebido", cancelled: "Cancelado",
};
type Status = keyof typeof labels;
const entryStatus = (entry: FinanceEntry, today: string) => financeStatus({
  amountCents: Math.round(Number(entry.amount) * 100), settledCents: Math.round(Number(entry.settled_amount) * 100),
  dueDate: entry.due_date, today, cancelled: Boolean(entry.cancelled_at),
});

export function Finance({ supabase, userId, role, refreshAppData }: {
  supabase: SupabaseClient; userId: string; role: string; refreshAppData: () => Promise<void>;
}) {
  const [data, setData] = useState<FinanceData>(emptyData);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tab, setTab] = useState<"entries" | "dictionaries">("entries");
  const [direction, setDirection] = useState<"all" | "payable" | "receivable">("all");
  const [status, setStatus] = useState<"all" | Status>("all");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState("");
  const pendingRef = useRef<Pending | null>(null);
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const storageKey = `placetech.finance.pending.${userId}`;
  const canAdjust = role === "admin" || role === "finance";
  const today = financeToday();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [entries, customers, suppliers, categories, accounts, centers, settlements, reversals, attachments, allocations, receipts, series] = await Promise.all([
        fetchAll<FinanceEntry>((start, end) => supabase.from("finance_entries").select("id,direction,description,amount,original_amount,settled_amount,competence,due_date,customer_id,supplier_id,category_id,bank_account_id,expense_kind,payment_method,notes,source_type,source_id,series_id,occurrence_index,cancelled_at").order("due_date").order("id").range(start, end)),
        fetchAll<FinanceNamed>((start, end) => supabase.from("customers").select("id,name,is_active").order("id").range(start, end)),
        fetchAll<FinanceNamed>((start, end) => supabase.from("suppliers").select("id,name,is_active").order("id").range(start, end)),
        fetchAll<FinanceCategory>((start, end) => supabase.from("finance_categories").select("id,name,is_active,direction").order("id").range(start, end)),
        fetchAll<FinanceNamed>((start, end) => supabase.from("finance_bank_accounts").select("id,name,is_active").order("id").range(start, end)),
        fetchAll<FinanceNamed>((start, end) => supabase.from("finance_cost_centers").select("id,name,is_active").order("id").range(start, end)),
        fetchAll<FinanceSettlement>((start, end) => supabase.from("finance_settlements").select("id,entry_id,amount,settled_on,payment_method").order("id").range(start, end)),
        fetchAll<FinanceReversal>((start, end) => supabase.from("finance_reversals").select("settlement_id").order("id").range(start, end)),
        fetchAll<FinanceAttachment>((start, end) => supabase.from("finance_attachments").select("id,entry_id,object_path,file_name").order("id").range(start, end)),
        fetchAll<FinanceAllocation>((start, end) => supabase.from("finance_allocations").select("entry_id,cost_center_id,basis_points").order("entry_id").order("cost_center_id").range(start, end)),
        fetchAll<FinanceReceipt>((start, end) => supabase.from("purchase_receipts").select("id,supplier_name,invoice_number,invoice_series").order("id").range(start, end)),
        fetchAll<FinanceSeries>((start, end) => supabase.from("finance_series").select("id,frequency,series_type,start_date,end_date,occurrence_count,generated_count").order("id").range(start, end)),
      ]);
      let totalCents = 0;
      for (const entry of entries) {
        entryStatus(entry, financeToday());
        totalCents += Math.round(Number(entry.amount) * 100);
        if (!Number.isSafeInteger(totalCents)) throw new Error("Os valores financeiros excedem o limite de cálculo da interface.");
      }
      setData({ entries, customers, suppliers, categories, accounts, centers, settlements, reversals, attachments, allocations, receipts, series });
      setLoaded(true);
      return true;
    } catch (issue) {
      setLoaded(false);
      setError(`Não foi possível carregar o financeiro: ${issue instanceof Error ? issue.message : "erro de conexão"}.`);
      return false;
    } finally { setLoading(false); }
  }, [supabase]);

  useEffect(() => {
    pendingRef.current = null;
    setPending(false);
    try {
      const saved = sessionStorage.getItem(storageKey);
      if (saved) {
        const parsed: unknown = JSON.parse(saved);
        if (typeof parsed !== "object" || parsed === null || !("name" in parsed) || typeof parsed.name !== "string"
          || !("fingerprint" in parsed) || typeof parsed.fingerprint !== "string" || !("args" in parsed)
          || typeof parsed.args !== "object" || parsed.args === null || Array.isArray(parsed.args)) {
          throw new Error("Operação pendente inválida no navegador.");
        }
        pendingRef.current = { name: parsed.name, fingerprint: parsed.fingerprint, args: parsed.args as Record<string, unknown> };
        setPending(true);
      }
    } catch (issue) {
      setError(`Não foi possível recuperar a operação pendente: ${issue instanceof Error ? issue.message : "erro de armazenamento"}.`);
      setPending(true);
    }
    void load();
  }, [load, storageKey]);

  async function execute(operation: Pending) {
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(true); setError(""); setNotice("");
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(operation));
      pendingRef.current = operation;
      setPending(true);
      const result = await supabase.rpc(operation.name, operation.args);
      if (result.error) {
        const code = result.error.code ?? "";
        if (definiteFinanceFailure(code)) {
          sessionStorage.removeItem(storageKey); pendingRef.current = null; setPending(false);
        }
        setError(`Operação não confirmada: ${result.error.message}. ${pendingRef.current ? "Tente novamente ou confira o histórico antes de liberar a operação." : ""}`);
        return false;
      }
      if (!validFinanceResult(operation.name, result.data)) {
        setError("O servidor retornou uma confirmação inesperada. Confira o histórico antes de liberar a operação.");
        return false;
      }
      sessionStorage.removeItem(storageKey); pendingRef.current = null; setPending(false);
      const refreshed = await load();
      let appRefreshed = true;
      try {
        await refreshAppData();
      } catch (issue) {
        appRefreshed = false;
        setError(`Operação registrada, mas não foi possível atualizar as outras telas: ${issue instanceof Error ? issue.message : "erro de conexão"}.`);
      }
      setNotice(refreshed && appRefreshed ? "Operação registrada com sucesso." : "Operação registrada, mas a atualização da tela falhou. Consulte o histórico.");
      return true;
    } catch (issue) {
      setError(`Não foi possível confirmar a operação: ${issue instanceof Error ? issue.message : "erro de conexão"}. Confira o histórico antes de liberar a operação.`);
      return false;
    } finally { inFlight.current = false; setBusy(false); }
  }

  async function run(name: string, args: Record<string, unknown>, requestId = false) {
    const fingerprint = JSON.stringify({ name, args });
    if (pendingRef.current) {
      if (pendingRef.current.fingerprint !== fingerprint) {
        setError("Existe uma operação sem confirmação. Tente novamente ou confira o histórico antes de iniciar outra.");
        return false;
      }
      return execute(pendingRef.current);
    }
    if (pending) {
      setError("Revise e libere a operação pendente antes de continuar.");
      return false;
    }
    return execute({ name, fingerprint, args: requestId ? { ...args, p_request_id: crypto.randomUUID() } : args });
  }

  const rows = useMemo(() => data.entries.filter((entry) => {
    const text = `${entry.description} ${data.customers.find((item) => item.id === entry.customer_id)?.name ?? ""} ${data.suppliers.find((item) => item.id === entry.supplier_id)?.name ?? ""}`.toLocaleLowerCase("pt-BR");
    return (direction === "all" || entry.direction === direction) && (status === "all" || entryStatus(entry, today) === status)
      && text.includes(query.trim().toLocaleLowerCase("pt-BR"));
  }), [data, direction, status, today, query]);
  const sums = useMemo(() => {
    const result = { payable: 0, receivable: 0, overdue: 0, settled: 0 };
    for (const entry of data.entries) {
      if (entry.cancelled_at) continue;
      const remaining = Math.round(Number(entry.amount) * 100) - Math.round(Number(entry.settled_amount) * 100);
      result[entry.direction] += remaining;
      result.settled += Math.round(Number(entry.settled_amount) * 100);
      if (entry.due_date < today && remaining > 0) result.overdue += remaining;
    }
    return result;
  }, [data.entries, today]);
  const selected = data.entries.find((entry) => entry.id === selectedId);
  const editing = data.entries.find((entry) => entry.id === editingId) ?? null;
  const maxOutstanding = Math.max(sums.payable, sums.receivable, 1);

  if (!["admin", "manager", "finance"].includes(role)) return <div className="alert error">Seu perfil não tem acesso ao financeiro.</div>;
  return <div className="finance">
    {error && <div className="alert error sales-notice" role="alert">{error}</div>}
    {notice && <div className="alert success sales-notice" role="status">{notice}</div>}
    {pending && <div className="alert error sales-notice" role="alert">Há uma operação sem confirmação. Confira o histórico antes de liberar outra.
      <div className="purchase-actions">
        {pendingRef.current && <button className="button secondary" type="button" disabled={busy} onClick={() => {
          if (pendingRef.current) void execute(pendingRef.current).then((success) => {
            if (success) { setFormOpen(false); setSelectedId(""); setTab("entries"); }
          });
        }}>Tentar novamente</button>}
        <button className="button secondary" type="button" disabled={busy} onClick={() => {
          if (!window.confirm("Confirme que verificou o histórico. Liberar sem conferir pode causar duplicidade. Continuar?")) return;
          try { sessionStorage.removeItem(storageKey); pendingRef.current = null; setPending(false); setError(""); void load(); }
          catch (issue) { setError(`Não foi possível liberar a operação: ${issue instanceof Error ? issue.message : "erro de armazenamento"}.`); }
        }}>Já conferi o histórico</button>
      </div>
    </div>}
    <div className="purchase-actions finance-toolbar">
      <button className={`button ${tab === "entries" ? "primary" : "secondary"}`} type="button" onClick={() => { setTab("entries"); setFormOpen(false); setSelectedId(""); }}>Lançamentos</button>
      <button className={`button ${tab === "dictionaries" ? "primary" : "secondary"}`} type="button" onClick={() => { setTab("dictionaries"); setFormOpen(false); setSelectedId(""); }}>Cadastros</button>
    </div>
    {loading && <div className="loading-inline">Carregando financeiro…</div>}
    {!loading && !loaded && <button className="button secondary" type="button" onClick={() => void load()}>Tentar carregar novamente</button>}
    {loaded && tab === "dictionaries" && <FinanceDictionaries data={data} busy={busy || pending} run={run} />}
    {loaded && tab === "entries" && (formOpen ? <FinanceEntryForm key={editingId || "new"} data={data} entry={editing} canAdjust={canAdjust} busy={busy || pending} run={run} onClose={() => { setFormOpen(false); setEditingId(""); }} />
      : selected ? <FinanceEntryDetails key={selected.id} supabase={supabase} userId={userId} data={data} entry={selected} canAdjust={canAdjust} busy={busy || pending} run={run} setError={setError}
        onEdit={() => { setEditingId(selected.id); setFormOpen(true); }} onClose={() => setSelectedId("")} />
        : <>
          <div className="stats-grid finance-stats">
            {[["A pagar", sums.payable], ["A receber", sums.receivable], ["Vencido", sums.overdue], ["Total baixado", sums.settled]].map(([label, amount]) =>
              <div className="stat-card" key={label}><span className="stat-label">{label}</span><strong className="stat-value">{financeMoney(Number(amount) / 100)}</strong></div>)}
          </div>
          <section className="panel finance-chart"><div className="panel-heading"><div><h2>Saldos em aberto</h2><p>Selecione uma barra para filtrar a tabela.</p></div></div>
            {(["payable", "receivable"] as const).map((kind) => <button key={kind} type="button" className="finance-bar-row" onClick={() => setDirection(direction === kind ? "all" : kind)} aria-pressed={direction === kind}>
              <span>{kind === "payable" ? "A pagar" : "A receber"}</span><span className="finance-bar-track"><span style={{ width: `${sums[kind] / maxOutstanding * 100}%` }} /></span><strong>{financeMoney(sums[kind] / 100)}</strong>
            </button>)}
          </section>
          <section className="panel data-panel"><div className="panel-heading"><div><h2>Contas a pagar e receber</h2><p>Busque lançamentos e acompanhe os saldos.</p></div><button className="button primary" type="button" disabled={busy || pending} onClick={() => { setEditingId(""); setFormOpen(true); }}>Novo lançamento</button></div>
            <div className="finance-filters"><label>Buscar<input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Descrição, cliente ou fornecedor" /></label>
              <label>Tipo<select value={direction} onChange={(event) => setDirection(event.target.value as typeof direction)}><option value="all">Todos</option><option value="payable">A pagar</option><option value="receivable">A receber</option></select></label>
              <label>Situação<select value={status} onChange={(event) => setStatus(event.target.value as typeof status)}><option value="all">Todas</option>{Object.entries(labels).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select></label>
            </div>
            {!rows.length ? <p className="nfe-empty">Nenhum lançamento encontrado.</p> : <div className="table-wrap"><table><thead><tr><th>DESCRIÇÃO</th><th>TIPO</th><th>VENCIMENTO</th><th>VALOR</th><th>SALDO</th><th>SITUAÇÃO</th><th /></tr></thead><tbody>
              {rows.map((entry) => <tr key={entry.id}><td>{entry.description}</td><td>{entry.direction === "payable" ? "A pagar" : "A receber"}</td><td>{entry.due_date.split("-").reverse().join("/")}</td><td>{financeMoney(Number(entry.amount))}</td><td>{financeMoney(Number(entry.amount) - Number(entry.settled_amount))}</td><td>{entryStatus(entry, today) === "paid" ? entry.direction === "payable" ? "Pago" : "Recebido" : labels[entryStatus(entry, today)]}</td><td><button className="text-button" type="button" onClick={() => setSelectedId(entry.id)}>Detalhes</button></td></tr>)}
            </tbody></table></div>}
          </section>
        </>)}
  </div>;
}
