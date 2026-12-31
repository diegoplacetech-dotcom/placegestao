import { useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";

type Entry = {
  id: string;
  created_at: string;
  created_by: string;
  supplier_name: string;
  invoice_number: string;
  invoice_series: string;
  source: "manual" | "xml";
  purchase_receipt_items: { stock_quantity: number }[];
};

const pageSize = 10;
const dateTime = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });

export function ProductPurchaseHistory({ supabase, productId, team }: {
  supabase: SupabaseClient;
  productId: string;
  team: { id: string; full_name: string }[];
}) {
  const [page, setPage] = useState(0);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setLoading(true);
      setFailed(false);
      try {
        const start = page * pageSize;
        const { data, error } = await supabase.from("purchase_receipts")
          .select("id,created_at,created_by,supplier_name,invoice_number,invoice_series,source,purchase_receipt_items!inner(stock_quantity)")
          .eq("purchase_receipt_items.product_id", productId)
          .order("created_at", { ascending: false }).order("id")
          .range(start, start + pageSize).abortSignal(controller.signal);
        if (error || !data) throw error;
        if (!controller.signal.aborted) setEntries(data);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [supabase, productId, page, retry]);

  return <section className="form-section" style={{ minWidth: 0 }}>
    <div className="form-section-heading"><h3>Histórico de entradas por compras</h3></div>
    {loading ? <p role="status" className="field-hint">Consultando entradas…</p> :
      failed ? <p role="alert" className="field-hint">Não foi possível consultar as entradas.{" "}
        <button type="button" className="text-button" onClick={() => setRetry(retry + 1)}>Tentar novamente</button></p> :
      !entries.length ? <p className="field-hint">Nenhuma entrada por compra registrada para este produto.</p> :
      <div className="table-wrap"><table>
        <thead><tr><th>Conclusão</th><th>Fornecedor / Nota</th><th>Qtd. recebida</th><th>Concluída por</th></tr></thead>
        <tbody>{entries.slice(0, pageSize).map((entry) => {
          const name = team.find((member) => member.id === entry.created_by)?.full_name?.trim();
          const quantity = entry.purchase_receipt_items.reduce((sum, item) => sum + item.stock_quantity, 0);
          return <tr key={entry.id}>
            <td>{dateTime.format(new Date(entry.created_at))}
              <small className="cell-sub">{entry.source === "xml" ? "XML" : "Entrada avulsa"}</small></td>
            <td>{entry.supplier_name}<small className="cell-sub">Nota {entry.invoice_number} · Série {entry.invoice_series}</small></td>
            <td><strong>+{quantity.toLocaleString("pt-BR")}</strong></td>
            <td>{name || <span title={entry.created_by}>Usuário sem nome · {entry.created_by.slice(0, 8)}</span>}</td>
          </tr>;
        })}</tbody>
      </table></div>}
    {!loading && !failed && (page > 0 || entries.length > pageSize) && <div className="purchase-actions">
      <button type="button" className="text-button" disabled={!page} onClick={() => setPage(page - 1)}>Anterior</button>
      <span className="field-hint">Página {page + 1}</span>
      <button type="button" className="text-button" disabled={entries.length <= pageSize} onClick={() => setPage(page + 1)}>Próxima</button>
    </div>}
  </section>;
}
