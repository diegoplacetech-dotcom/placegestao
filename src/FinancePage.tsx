import { useCallback, useEffect, useRef, useState } from "react";
import { FinanceLedger } from "./FinanceLedger";
import {Management,type Jump} from "./Management";
import { initialFilters } from "./finance-ledger";
import type { FinanceDirection } from "./finance-ui";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll } from "./customer-history";
import { financeStatus } from "./finance";
import { FinanceEntryForm } from "./FinanceEntryForm";
import { FinanceEntryDetails } from "./FinanceEntryDetails";
import { FinanceDictionaries } from "./FinanceDictionaries";
import { FinanceBanks } from "./FinanceBanks";
import {
  FinanceAllocation, FinanceAttachment, FinanceCategory, FinanceData, FinanceEntry, FinanceNamed,
  FinanceReceipt, FinanceReversal, FinanceSeries, FinanceSettlement, definiteFinanceFailure, financeToday, validFinanceResult,
} from "./finance-ui";

type Pending = { name: string; args: Record<string, unknown>; fingerprint: string };
const emptyData: FinanceData = {
  entries: [], customers: [], suppliers: [], categories: [], accounts: [], centers: [],
  settlements: [], reversals: [], attachments: [], allocations: [], receipts: [], series: [],
};
const entryStatus = (entry: FinanceEntry, today: string) => financeStatus({
  amountCents: Math.round(Number(entry.amount) * 100), settledCents: Math.round(Number(entry.settled_amount) * 100),
  dueDate: entry.due_date, today, cancelled: Boolean(entry.cancelled_at),
});

export function Finance({ initialJump, initialDirection, supabase, userId, role, refreshAppData }: {
  initialJump?:Jump;
  initialDirection: FinanceDirection;
  supabase: SupabaseClient; userId: string; role: string; refreshAppData: () => Promise<void>;
}) {
  const [data, setData] = useState<FinanceData>(emptyData);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tab,setTab] = useState<"entries" | "category" | "cost_center" | "bank_account" | "costs" | "flow" | "dre">(initialJump?.costs && role==="admin"?"costs":"entries");
  const [direction,setDirection] = useState<FinanceDirection>(initialDirection);
  const [filters,setFilters] = useState<typeof initialFilters>({...initialFilters,from:initialJump?.from??"",to:initialJump?.to??"",status:initialJump?.late?"overdue":initialJump?.from?"open":"all"});
  const [selectedId, setSelectedId] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState("");
  const pendingRef = useRef<Pending | null>(null);
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const storageKey = `placetech.finance.pending.${userId}`;
  const canAdjust = role === "admin" || role === "finance";
  const [today,setToday]=useState(financeToday);
  useEffect(()=>{
    const timer=window.setInterval(()=>setToday(financeToday()),30000);
    return ()=>window.clearInterval(timer);
  },[]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [entries, customers, suppliers, categories, accounts, centers, settlements, reversals, attachments, allocations, receipts, series] = await Promise.all([
        fetchAll<FinanceEntry>((start, end) => supabase.from("finance_entries").select("id,direction,description,amount,original_amount,settled_amount,competence,due_date,customer_id,supplier_id,category_id,bank_account_id,expense_kind,payment_method,notes,source_type,source_id,series_id,occurrence_index,cancelled_at").order("due_date").order("id").range(start, end)),
        fetchAll<FinanceNamed>((start, end) => supabase.from("customers").select("id,name,is_active,trade_name,tax_id,phone,email").order("id").range(start, end)),
        fetchAll<FinanceNamed>((start, end) => supabase.from("suppliers").select("id,name,is_active,trade_name,tax_id,phone,email").order("id").range(start, end)),
        fetchAll<FinanceCategory>((start, end) => supabase.from("finance_categories").select("id,name,is_active,direction").order("id").range(start, end)),
        fetchAll<FinanceNamed>((start, end) => supabase.from("finance_bank_accounts").select("id,name,is_active").order("id").range(start, end)),
        fetchAll<FinanceNamed>((start, end) => supabase.from("finance_cost_centers").select("id,name,is_active").order("id").range(start, end)),
        fetchAll<FinanceSettlement>((start, end) => supabase.from("finance_settlements").select("id,entry_id,amount,settled_on,payment_method").order("id").range(start, end)),
        fetchAll<FinanceReversal>((start, end) => supabase.from("finance_reversals").select("settlement_id").order("id").range(start, end)),
        fetchAll<FinanceAttachment>((start, end) => supabase.from("finance_attachments").select("id,entry_id,object_path,file_name").order("id").range(start, end)),
        fetchAll<FinanceAllocation>((start, end) => supabase.from("finance_allocations").select("entry_id,cost_center_id,basis_points").order("entry_id").order("cost_center_id").range(start, end)),
        fetchAll<FinanceReceipt>((start, end) => supabase.from("purchase_receipts").select("id,supplier_id,supplier_document,supplier_name,invoice_number,invoice_series").order("id").range(start, end)),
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

  const selected = data.entries.find((entry) => entry.id === selectedId);
  const editing = data.entries.find((entry) => entry.id === editingId) ?? null;
  const operational=tab==="costs" && (role==="admin"||role==="finance");
  const recurring=new Set(data.series.filter(s=>s.series_type==="recurring").map(s=>s.id));
  const costEntries=data.entries.filter(e=>e.source_type==="manual" && e.direction==="payable" &&
    (e.expense_kind==="fixed" || (e.expense_kind==="variable" && recurring.has(e.series_id??""))));
  function openTab(next: typeof tab, side=direction) {
    if(side!==direction||next!==tab) setFilters(initialFilters);
    setDirection(side); setTab(next); setSelectedId(""); setEditingId(""); setFormOpen(false);
  }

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
    <nav className="finance-toolbar" aria-label="Financeiro">
      {(["payable","receivable"] as const).map(side=><button key={side} disabled={busy}
        aria-pressed={tab==="entries" && direction===side} onClick={()=>openTab("entries",side)}>
        {side==="payable"?"Contas a pagar":"Contas a receber"}
      </button>)}
      {(role==="admin"||role==="finance")&&<button disabled={busy} aria-pressed={operational} onClick={()=>openTab("costs","payable")}>Custos operacionais</button>}
      {role==="admin"&&(["flow","dre"] as const).map(k=><button key={k} disabled={busy} aria-pressed={tab===k} onClick={()=>openTab(k)}>{k==="flow"?"Fluxo de caixa":"DRE gerencial"}</button>)}
      {([["cost_center","Centros de custo"],["category","Plano de contas"],["bank_account","Contas bancárias"]] as const)
        .map(([key,label])=><button key={key} disabled={busy} aria-pressed={tab===key} onClick={()=>openTab(key)}>{label}</button>)}
    </nav>
    {loading && <div className="loading-inline">Carregando financeiro…</div>}
    {!loading && !loaded && <button className="button secondary" type="button" onClick={() => void load()}>Tentar carregar novamente</button>}
    {loaded && tab === "bank_account" && <FinanceBanks admin={role==="admin"} supabase={supabase} disabled={busy || pending || loading} reload={load} setBusy={setBusy} />}
    {loaded && (tab === "category" || tab === "cost_center") && <FinanceDictionaries key={tab} kind={tab} data={data} busy={busy || pending} run={run} />}
    {role==="admin"&&(tab==="flow"||tab==="dre")&&<Management client={supabase} mode={tab} jump={j=>openTab(j.costs?"costs":"entries",j.side)}/>}
    {operational&&!formOpen&&!selected&&<section className="panel data-panel"><h3>Custos operacionais</h3>
      <p>Despesas fixas e variáveis recorrentes já incluídas em Contas a pagar. Cada vencimento é um único título. Edite a ocorrência para ajustar a fatura real.</p>
      <button className="button secondary" disabled={busy} onClick={()=>openTab("entries","payable")}>Classificar conta existente</button>
      <p className="field-hint">Abra o título manual e edite o campo Despesa. Variáveis avulsas entram na margem de contribuição.</p>
    </section>}
    {loaded && (tab === "entries" || operational) && (formOpen ? <FinanceEntryForm operational={operational} direction={direction} key={editingId || "new"} data={data} entry={editing} canAdjust={canAdjust} busy={busy || pending} run={run} onClose={() => { setFormOpen(false); setEditingId(""); }} />
      : selected ? <FinanceEntryDetails key={selected.id} supabase={supabase} userId={userId} data={data} entry={selected} canAdjust={canAdjust} busy={busy || pending} run={run} setError={setError}
        onEdit={() => { setEditingId(selected.id); setFormOpen(true); }} onClose={() => setSelectedId("")} />
        : <FinanceLedger operational={operational} data={operational?{...data,entries:costEntries}:data} today={today} direction={direction} filters={filters} setFilters={setFilters}
            disabled={loading || busy || pending} open={setSelectedId} reload={()=>void load()}
            create={()=>{setEditingId(""); setFormOpen(true);}} />)}
  </div>;
}
