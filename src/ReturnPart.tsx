import { useState } from "react";
import { createPortal } from "react-dom";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadSuppliers } from "./Suppliers";
import { fetchAll } from "./customer-history";
import { financeMoney } from "./finance-ui";

type Delivery = {
  id: string;
  quantity: number;
  amount: number;
  received_at: string;
  purchase_receipts: { supplier_id: string; invoice_number: string; invoice_series: string } | null;
  supplier_returns: { quantity: number; status: string; amount: number }[];
};

export function ReturnPart({
  supabase,
  part,
  refresh,
}: {
  supabase: SupabaseClient;
  part: { id: string; description: string; supplier: string };
  refresh: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [suppliers, setSuppliers] = useState<{ id: string; name: string }[]>([]);
  const [receipt, setReceipt] = useState("");
  const [vendor, setVendor] = useState("");
  const [qty, setQty] = useState("1");
  const [reason, setReason] = useState("Peça não utilizada");
  const [send, setSend] = useState(false);
  const [request, setRequest] = useState("");
  const [notice, setNotice] = useState("");
  const current = deliveries.find((d) => d.id === receipt);
  const pending = (d: Delivery) => d.supplier_returns.filter((r) => !["cancelled", "restored"].includes(r.status));
  const balance = (d: Delivery) => d.quantity - pending(d).reduce((sum, r) => sum + r.quantity, 0);
  function select(d?: Delivery) {
    setReceipt(d?.id ?? "");
    setVendor(d?.purchase_receipts?.supplier_id ?? "");
    setQty(d ? String(balance(d)) : "1");
  }
  async function start() {
    setBusy(true);
    setError("");
    setNotice("");
    setOpen(true);
    setSend(false);
    setRequest(crypto.randomUUID());
    setDeliveries([]);
    select();
    try {
      const [rows, contacts] = await Promise.all([
        fetchAll<Delivery>((a, b) =>
          supabase
            .from("work_order_part_receipts")
            .select(
              "id,quantity,amount,received_at,purchase_receipts(supplier_id,invoice_number,invoice_series),supplier_returns(quantity,status,amount)",
            )
            .eq("part_id", part.id)
            .order("id")
            .range(a, b)
            .returns<Delivery[]>(),
        ),
        loadSuppliers(supabase),
      ]);
      const available = rows.filter((d) => balance(d) > 0);
      setSuppliers(contacts);
      setDeliveries(available);
      select(available[0]);
      if (!available.length) setError("Sem saldo de entrega disponível para devolução.");
    } catch {
      setError("Não foi possível consultar as entregas.");
    } finally {
      setBusy(false);
    }
  }
  async function submit() {
    if (busy || !current) return;
    setBusy(true);
    setError("");
    try {
      const { error: issue } = await supabase.rpc("start_supplier_return", {
        p_id: request,
        p_receipt: receipt,
        p_supplier: vendor,
        p_qty: Number(qty),
        p_reason: reason,
        p_send: send,
      });
      if (issue) {
        setError(issue.message);
        return;
      }
      setOpen(false);
      setNotice(send ? "Enviada. Aguardando crédito." : "Reservada para devolução.");
      await refresh();
    } catch {
      setError("Confira o histórico de devoluções antes de repetir.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      <button type="button" className="text-button" disabled={busy} onClick={() => void start()}>
        Devolver ao fornecedor
      </button>
      {notice && <small className="cell-sub">{notice}</small>}
      {open &&
        createPortal(
          <div className="modal-backdrop part-dialog">
            <form
              className="modal-card"
              role="dialog"
              aria-label="Devolver peça"
              onSubmit={(e) => {
                e.preventDefault();
                void submit();
              }}
            >
              <h2>Devolver peça</h2>
              <strong>
                {part.description} · {part.supplier}
              </strong>
              {current && (
                <>
                  <label>
                    Entrega
                    <select value={receipt} onChange={(e) => select(deliveries.find((d) => d.id === e.target.value))}>
                      {deliveries.map((d) => (
                        <option key={d.id} value={d.id}>
                          {new Date(d.received_at).toLocaleDateString("pt-BR")} ·{" "}
                          {d.purchase_receipts
                            ? "Nota " + d.purchase_receipts.invoice_number + "/" + d.purchase_receipts.invoice_series
                            : "Recebimento individual"}{" "}
                          · Saldo {balance(d)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Fornecedor
                    <select
                      required
                      disabled={!!current.purchase_receipts}
                      value={vendor}
                      onChange={(e) => setVendor(e.target.value)}
                    >
                      <option value="">Selecione o fornecedor de origem</option>
                      {suppliers.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Quantidade
                    <input
                      required
                      type="number"
                      min="1"
                      max={balance(current)}
                      step="1"
                      value={qty}
                      onChange={(e) => setQty(e.target.value)}
                    />
                  </label>
                  <strong>
                    Valor previsto{" "}
                    {financeMoney(
                      Math.round(
                        (current.amount * 100 * (current.quantity - balance(current) + Number(qty))) / current.quantity,
                      ) /
                        100 -
                        pending(current).reduce((a, r) => a + r.amount, 0),
                    )}
                  </strong>
                  <label>
                    Motivo
                    <input required maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
                  </label>
                  <label>
                    Destino
                    <select value={send ? "send" : "reserve"} onChange={(e) => setSend(e.target.value === "send")}>
                      <option value="reserve">Reservar para enviar com outras peças</option>
                      <option value="send">Já entreguei ao fornecedor</option>
                    </select>
                  </label>
                  <p>
                    {send
                      ? "A peça sairá do estoque agora."
                      : "A peça ficará indisponível até o envio ou cancelamento."}{" "}
                    O crédito depende da confirmação do fornecedor.
                  </p>
                </>
              )}
              {error && <p role="alert">{error}</p>}
              <div className="modal-actions">
                <button type="button" className="button secondary" disabled={busy} onClick={() => setOpen(false)}>
                  Cancelar
                </button>
                <button className="button primary" disabled={busy || !current}>
                  {send ? "Confirmar envio" : "Reservar peça"}
                </button>
              </div>
            </form>
          </div>,
          document.body,
        )}
    </div>
  );
}
