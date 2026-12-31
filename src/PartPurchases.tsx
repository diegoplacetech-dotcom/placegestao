import { PartSupplierField } from "./Suppliers";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll } from "./customer-history";
import { financeMoney, financeToday } from "./finance-ui";
import { parseMoney } from "./finance";
import { PartReport } from "./PartReport";
import { Purchases } from "./Purchases";

const partFields = "id,work_order_id,product_id,description,supplier,supplier_id,quantity,unit_cost,unit_price,ordered_at,expected_at,received_at,status,received_quantity,received_amount";
export type RequestedPart = {
  id: string; work_order_id: string; product_id: string | null; description: string;
  supplier: string; supplier_id: string | null; quantity: number; unit_cost: number; unit_price: number;
  ordered_at: string | null; expected_at: string | null; received_at: string | null;
  status: "requested" | "ordered" | "received" | "cancelled";
  received_quantity: number; received_amount: number;
};
type Props = {
  supabase: SupabaseClient;
  products: { id: string; name: string; sku: string }[];
  canPay: boolean;
  refresh: () => Promise<void>;
};
export type QueueRow = RequestedPart & { work_orders: { os_number: number; customer_name: string } };

export function PartAction({ part, supabase, products, canPay, refresh, os }: Props & { part: RequestedPart; os: number }) {
  const [open, setOpen] = useState(false);
  const [invoice, setInvoice] = useState<QueueRow[] | null>(null);
  const [product, setProduct] = useState(part.product_id ?? "");
  const [supplier, setSupplier] = useState(part.supplier_id ?? "");
  const [quantity, setQuantity] = useState("");
  const [amount, setAmount] = useState("");
  const [payable, setPayable] = useState(false);
  const [due, setDue] = useState("");
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const buying = part.status === "requested";
  const balance = part.quantity - part.received_quantity;
  if (!buying && part.status !== "ordered") return null;
  const catalog = products.find((item) => item.id === product);
  function start() {
    setProduct(part.product_id ?? "");
    setSupplier(part.supplier_id ?? "");
    setQuantity(String(balance));
    setAmount("");
    setChecked(false);
    setPayable(false);
    setDue("");
    setError("");
    setOpen(true);
  }
  if (invoice) return createPortal(
    <div className="modal-backdrop part-dialog" onClick={(event) => event.stopPropagation()} onSubmit={(event) => event.stopPropagation()}>
      <div className="part-invoice-dialog" role="dialog" aria-modal="true" aria-label="Nota de peça da OS">
        <Purchases supabase={supabase} financePreview canConfirmManual={canPay} batch={invoice}
          refreshAppData={refresh} onExit={async (confirmed) => {
            setInvoice(null);
            setOpen(!confirmed);
            if (confirmed) await refresh();
          }} />
      </div>
    </div>, document.body);
  async function confirm() {
    if (busy || !product) return;
    setBusy(true);
    setError("");
    try {
      let cents = 0;
      if (!buying) {
        if (!Number.isInteger(Number(quantity)) || Number(quantity) < 1 || Number(quantity) > balance) {
          throw new Error("Confira a quantidade recebida.");
        }
        cents = parseMoney(amount);
        if (!cents) throw new Error("Informe o valor total desta entrega.");
        if (!checked) throw new Error("Confirme a conferência dos itens recebidos.");
      }
      const result = buying
        ? await supabase.rpc("order_requested_part", { p_part_id: part.id, p_product_id: product, p_supplier: supplier.trim() })
        : await supabase.rpc("receive_requested_part", {
          p_part_id: part.id, p_product_id: product, p_previous: part.received_quantity,
          p_quantity: Number(quantity), p_amount: (cents / 100).toFixed(2), p_due_date: payable ? due : null,
        });
      if (result.error) throw new Error(result.error.message);
      setOpen(false);
      await refresh();
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "Não foi possível confirmar. Atualize a lista.");
    } finally { setBusy(false); }
  }
  return <>
    <button className="text-button" type="button" disabled={busy} onClick={start}>{buying ? "Marcar como comprada" : "Conferir chegada"}</button>
    {open && createPortal(<div className="modal-backdrop part-dialog">
      <form className="modal-card" role="dialog" aria-modal="true" aria-label="Peça da OS"
        onSubmit={(event) => { event.preventDefault(); void confirm(); }}>
        <div className="modal-heading"><div><span className="eyebrow">OS #{os}</span>
          <h2>{buying ? "Confirmar compra" : "Conferir chegada"}</h2></div></div>
        <strong>{part.description} {catalog && " · " + catalog.sku}</strong>
        <div>Solicitadas {part.quantity} · Recebidas {part.received_quantity} · Pendentes {balance}</div>
        {!part.product_id && <label>Vincular solicitação antiga ao estoque<select required value={product} onChange={(e) => setProduct(e.target.value)}>
          <option value="">Selecione o produto</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.sku}</option>)}
        </select></label>}
        {buying ? <>
          <PartSupplierField supabase={supabase} value={supplier} onChange={setSupplier} disabled={busy} />
          <p className="field-hint">O pedido ficará em “A conferir”. O saldo de estoque só aumenta quando a entrega for confirmada.</p>
        </> : <>
          <p className="field-hint">Fornecedor {part.supplier || "não informado"} · Custo previsto por unidade {financeMoney(part.unit_cost)}</p>
          {canPay && part.product_id && <>
            <button type="button" className="button primary" disabled={busy}
              onClick={() => setInvoice([{ ...part, work_orders: { os_number: os, customer_name: "" } }])}>
              Conferir nota e usar crédito do fornecedor
            </button>
            <p className="field-hint">Selecione o fornecedor na nota para consultar o saldo e aplicar o abatimento. Para várias peças da mesma nota, selecione todas em A conferir.</p>
            <strong>Entrada rápida sem crédito</strong>
          </>}
          <label>Quantidade recebida agora<input type="number" min="1" max={balance} step="1" required value={quantity}
            onChange={(e) => { setQuantity(e.target.value); setChecked(false); }} /></label>
          <label>Valor total desta entrega (R$)<input required inputMode="decimal" placeholder="0,00" value={amount}
            onChange={(e) => { setAmount(e.target.value); setChecked(false); }} /></label>
          {canPay && <label className="part-check"><input type="checkbox" checked={payable} onChange={(e) => setPayable(e.target.checked)} />Lançar em contas a pagar</label>}
          {payable && <label>Vencimento<input type="date" required min="1900-01-01" max="9999-12-31" value={due} onChange={(e) => setDue(e.target.value)} /></label>}
          <p className="field-hint">Esta conferência já faz a entrada no estoque. Não registre a mesma entrega em Compras.
            {!payable && " Nenhum lançamento financeiro será criado."}</p>
          <label className="part-check"><input required type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />Conferi a peça, a quantidade e o valor.</label>
        </>}
        {error && <div role="alert" className="alert error">{error}</div>}
        <div className="modal-actions"><button type="button" className="button secondary" disabled={busy} onClick={() => setOpen(false)}>Cancelar</button>
          <button className="button primary" disabled={busy}>{busy ? "Salvando…" : buying ? "Confirmar compra" : "Confirmar entrada"}</button></div>
      </form>
    </div>, document.body)}
  </>;
}

export function PartPurchases({ supabase, products, canPay, refresh }: Props) {
  const [rows, setRows] = useState<QueueRow[]>([]);
  const [tab, setTab] = useState<"requested" | "ordered">("requested");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [report, setReport] = useState(false);
  const [vendor, setVendor] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [batch, setBatch] = useState<QueueRow[] | null>(null);
  const sequence = useRef(0);
  const load = useCallback(async () => {
    const current = ++sequence.current;
    setLoading(true);
    setError("");
    try {
      const data = await fetchAll<QueueRow>((start, end) => supabase.from("work_order_parts")
        .select(partFields + ",work_orders!inner(os_number,customer_name)")
        .in("status", ["requested", "ordered"]).order("created_at").order("id").range(start, end)
        .returns<QueueRow[]>());
      if (current === sequence.current) { setRows(data); setSelected([]); setVendor(""); return true; }
    } catch (issue) {
      if (current === sequence.current) setError(issue instanceof Error && /received_quantity|received_amount/.test(issue.message)
        ? "A conferência de peças aguarda a atualização do banco de dados." : "Não foi possível consultar as peças. Tente atualizar a lista.");
    } finally { if (current === sequence.current) setLoading(false); }
  }, [supabase]);
  useEffect(() => { void load(); }, [load]);
  const grouping = tab === "ordered" && canPay;
  const vendorKey = (row: QueueRow) => row.supplier_id || row.supplier.trim().toLocaleLowerCase("pt-BR") || "—";
  const vendors = [...new Set(rows.filter((r) => r.status === "ordered").map(vendorKey))];
  const visible = rows.filter((row) => row.status === tab && (!grouping || !vendor || vendorKey(row) === vendor));
  const selectedRows = visible.filter((r) => selected.includes(r.id));
  const eligible = visible.filter((r) => r.product_id);
  const mixed = new Set(selectedRows.map(vendorKey)).size > 1;
  if (batch) return <Purchases supabase={supabase} financePreview canConfirmManual={canPay}
    refreshAppData={refresh} batch={batch} onExit={async (confirmed) => {
      setBatch(null);
      if (confirmed) {
        setNotice("Nota confirmada. Solicitações, estoque, custos e financeiro atualizados.");
        await Promise.all([load(), refresh()]);
      }
    }} />;
  return <section className="panel data-panel">
    <div className="panel-heading"><div><h2>Peças das ordens de serviço</h2><p>Solicitações de compra e entregas pendentes</p></div>
      <button type="button" className="text-button" disabled={loading} onClick={() => { setNotice(""); void load(); }}>Atualizar</button></div>
    <div className="purchase-actions part-tabs">{(["requested","ordered"] as const).map((status) =>
      <button type="button" aria-pressed={tab === status} key={status} className={"button " + (tab === status ? "primary" : "secondary")}
        onClick={() => { setNotice(""); setTab(status); }}>{status === "requested" ? "A comprar" : "A conferir"} ({rows.filter((r) => r.status === status).length})</button>)}
      {tab === "requested" && <button type="button" className="button secondary" disabled={loading || !!error || !visible.length}
        onClick={async () => { if (await load()) setReport(true); }}>Gerar relatório de peças</button>}
    </div>
    {grouping && !loading && !error && vendors.length > 0 && <div className="purchase-actions part-tabs">
      <label>Fornecedor do pedido <select value={vendor} onChange={(event) => { setVendor(event.target.value); setSelected([]); }}>
        <option value="">Todos</option>{vendors.map((name) => <option key={name} value={name}>{rows.find((r) => vendorKey(r) === name)?.supplier.trim() || "Sem fornecedor"}</option>)}
      </select></label>
      <button type="button" className="button primary" disabled={!selectedRows.length || mixed || selectedRows.length > 200}
        onClick={() => { setNotice(""); setBatch(selectedRows); }}>Conferir nota ({selectedRows.length})</button>
      {mixed && <span role="alert">Selecione peças do mesmo fornecedor.</span>}
      {selectedRows.length > 200 && <span role="alert">Selecione no máximo 200 solicitações.</span>}
    </div>}
    {report && !loading && !error && <PartReport rows={visible} products={products} supabase={supabase} close={() => setReport(false)} />}
    {notice && <div className="alert success" role="status">{notice}</div>}
    {error ? <div className="alert error">{error}</div> : loading ? <p className="part-tabs">Carregando peças…</p> :
      !visible.length ? <p className="part-tabs">{tab === "requested" ? "Nenhuma peça aguardando compra." : "Nenhuma entrega pendente."}</p> :
      <div className="table-wrap part-list"><table><thead><tr>
        {grouping && <th><label><input type="checkbox" checked={!!eligible.length && selectedRows.length === eligible.length}
          ref={(input) => { if (input) input.indeterminate = selectedRows.length > 0 && selectedRows.length < eligible.length; }}
          onChange={(event) => setSelected(event.target.checked ? eligible.map((r) => r.id) : [])} /> Todas</label></th>}
        <th>OS / Cliente</th><th>Peça</th><th>Fornecedor</th><th>Pendente</th><th>Previsão</th><th>Ação</th></tr></thead>
        <tbody>{visible.map((row) => <tr key={row.id}>
          {grouping && <td><input type="checkbox" aria-label={`Selecionar ${row.description} da OS ${row.work_orders.os_number}`}
            disabled={!row.product_id} checked={selected.includes(row.id)}
            onChange={(event) => setSelected(event.target.checked ? [...selected, row.id] : selected.filter((id) => id !== row.id))} /></td>}
          <td><strong>#{row.work_orders.os_number}</strong><small className="cell-sub">{row.work_orders.customer_name}</small></td>
          <td>{row.description}<small className="cell-sub">{products.find((p) => p.id === row.product_id)?.sku}</small></td>
          <td>{row.supplier || "—"}</td><td>{row.quantity - row.received_quantity} de {row.quantity}</td>
          <td className={row.expected_at && row.expected_at.slice(0,10) < financeToday() ? "work-order-overdue" : ""}>{row.expected_at ? new Date(row.expected_at).toLocaleDateString("pt-BR") : "—"}</td>
          <td>{grouping && selectedRows.length ? "—" : <PartAction part={row} os={row.work_orders.os_number} supabase={supabase} products={products} canPay={canPay}
            refresh={async () => {
              setNotice(tab === "requested" ? "Compra registrada. Acompanhe a entrega em A conferir." : "Entrada confirmada e estoque atualizado.");
              await Promise.all([load(), refresh()]);
            }} />}</td>
        </tr>)}</tbody></table></div>}
  </section>;
}
