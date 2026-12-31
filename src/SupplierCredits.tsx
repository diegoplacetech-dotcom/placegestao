import { useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll } from "./customer-history";
import { financeMoney as money, financeToday } from "./finance-ui";
import { parseMoney } from "./finance";
import { whatsappNumber } from "./part-report";
import { printReceipt } from "./Receipt";
import { prepareImage } from "./CompanyLogo";
import { loadSuppliers, type Supplier } from "./Suppliers";

type ReturnRow = {
  id: string;
  supplier_id: string;
  quantity: number;
  amount: number;
  reason: string;
  status: string;
  sent_at: string | null;
  created_at: string;
  resolution: string | null;
  products: { name: string; sku: string };
  work_order_part_receipts: {
    purchase_receipts: { invoice_number: string } | null;
    work_order_parts: { work_orders: { os_number: number } };
  };
};
type Move = {
  id: string;
  supplier_id: string;
  return_id: string | null;
  amount: number;
  kind: string;
  notes: string;
  effective_date: string;
  created_by: string;
  supplier_credit_proofs: { move_id: string } | null;
};
const titles: Record<string, string> = {
  reserved: "A enviar",
  sent: "Aguardando crédito",
  credited: "Crédito confirmado",
  rejected: "Recusada",
  restored: "De volta ao estoque",
  cancelled: "Cancelada",
  opening: "Saldo inicial",
  credit: "Devolução",
  use: "Compra",
  adjustment: "Ajuste",
  send: "Confirmar envio",
  cancel: "Cancelar reserva",
  reject: "Registrar recusa",
  restore: "Confirmar retorno ao estoque",
};
const total = (rows: { amount: number }[]) => rows.reduce((sum, r) => sum + Math.round(r.amount * 100), 0) / 100;

export function SupplierCredits({
  supabase,
  manager,
  refresh,
  team,
  statement = false,
}: {
  supabase: SupabaseClient;
  manager: boolean;
  refresh: () => Promise<void>;
  team: { id: string; full_name: string }[];
  statement?: boolean;
}) {
  const [vendors, setVendors] = useState<Supplier[]>([]);
  const [returns, setReturns] = useState<ReturnRow[]>([]);
  const [moves, setMoves] = useState<Move[]>([]);
  const [filter, setFilter] = useState("");
  const [tab, setTab] = useState(statement ? "statement" : "reserved");
  const [selection, setSelection] = useState<string[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [reload, setReload] = useState(0);
  const [proof, setProof] = useState("");
  const [action, setAction] = useState("");
  const [target, setTarget] = useState<ReturnRow>();
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(financeToday);
  const [notes, setNotes] = useState("");
  const [attachment, setAttachment] = useState<File>();
  const [request, setRequest] = useState("");
  useEffect(() => {
    let active = true;
    setBusy(true);
    setError("");
    void Promise.all([
      loadSuppliers(supabase),
      fetchAll<ReturnRow>((a, b) =>
        supabase
          .from("supplier_returns")
          .select(
            "id,supplier_id,quantity,amount,reason,status,sent_at,created_at,resolution,products(name,sku),work_order_part_receipts(purchase_receipts(invoice_number),work_order_parts(work_orders(os_number)))",
          )
          .order("created_at", { ascending: false })
          .order("id")
          .range(a, b)
          .returns<ReturnRow[]>(),
      ),
      fetchAll<Move>((a, b) =>
        supabase
          .from("supplier_credit_moves")
          .select(
            "id,supplier_id,return_id,amount,kind,notes,effective_date,created_by,supplier_credit_proofs(move_id)",
          )
          .order("created_at", { ascending: false })
          .order("id")
          .range(a, b)
          .returns<Move[]>(),
      ),
    ])
      .then(([s, r, m]) => {
        if (active) {
          setVendors(s);
          setReturns(r);
          setMoves(m);
        }
      })
      .catch(() => {
        if (active) setError("Não foi possível consultar as devoluções. Verifique a atualização do banco.");
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [supabase, reload]);
  const vendor = (id: string) => vendors.find((v) => v.id === id);
  const filtered = returns.filter((r) => !filter || filter === r.supplier_id);
  const history = moves.filter((r) => !filter || filter === r.supplier_id);
  const shown = filtered.filter((r) => tab === "all" || r.status === tab);
  const group = filtered.filter((r) => selection.includes(r.id) && r.status === "reserved");
  const groupVendor = group.length ? vendor(group[0].supplier_id) : undefined;
  const number = whatsappNumber(groupVendor?.phone ?? "");
  const source = (r: ReturnRow) =>
    "OS #" +
    r.work_order_part_receipts.work_order_parts.work_orders.os_number +
    (r.work_order_part_receipts.purchase_receipts
      ? " · NF " + r.work_order_part_receipts.purchase_receipts.invoice_number
      : "");
  const message = [
    "Olá! Segue a lista de devolução:",
    ...group.map((r) => r.quantity + " × " + r.products.name + " (" + r.products.sku + ") — " + money(r.amount)),
    "Total solicitado: " + money(total(group)),
    "Pode confirmar o recebimento e o valor do crédito?",
  ].join("\n");
  function reset() {
    setSelection([]);
    setAction("");
    setError("");
    setProof("");
    setNotice("");
  }
  function start(kind: string, row?: ReturnRow) {
    setError("");
    setNotice("");
    setTarget(row);
    setAction(kind);
    setNotes("");
    setDate(financeToday());
    setAmount(row ? row.amount.toFixed(2).replace(".", ",") : "");
    setAttachment(undefined);
    setRequest(crypto.randomUUID());
  }
  const financial = ["credit", "opening", "adjustment"].includes(action);
  async function submit() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = financial
        ? await supabase.rpc("record_supplier_credit", {
            p_id: request,
            p_supplier: target?.supplier_id ?? filter,
            p_kind: action,
            p_return: target?.id ?? null,
            p_amount: (parseMoney(amount.replace(/^-/, "")) * (amount.startsWith("-") ? -1 : 1)) / 100,
            p_note: notes,
            p_date: date,
            p_image: attachment ? await prepareImage(attachment) : null,
          })
        : await supabase.rpc("process_supplier_returns", {
            p_ids: target ? [target.id] : selection,
            p_action: action,
            p_note: notes,
          });
      if (result.error)
        throw new Error(
          result.error.code === "23505" ? "Registro já existente. Confira o extrato." : result.error.message,
        );
      reset();
      setNotice("Operação registrada.");
      setReload((v) => v + 1);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Confira o extrato antes de repetir.");
    } finally {
      setBusy(false);
    }
  }
  async function print() {
    try {
      await printReceipt(
        supabase,
        <>
          <section>
            <h1>Devolução de peças</h1>
            {groupVendor?.name}
          </section>
          {group.map((r) => (
            <section key={r.id}>
              {r.quantity} × {r.products.name} · {r.products.sku}
              <p>{r.reason}</p>
              {money(r.amount)}
            </section>
          ))}
          <section>Total solicitado {money(total(group))}</section>
        </>,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Falha na impressão.");
    }
  }
  const late = (r: ReturnRow) => r.status === "sent" && r.sent_at && Date.now() - Date.parse(r.sent_at) >= 7 * 86400000;
  return (
    <section className="panel data-panel credits">
      <div className="panel-heading">
        <div>
          <h2>Devoluções e créditos</h2>
          <p>{filter ? vendor(filter)?.name : "Todos os fornecedores"}</p>
        </div>
        <button
          className="text-button"
          disabled={busy}
          onClick={() => {
            reset();
            setReload(reload + 1);
          }}
        >
          Atualizar
        </button>
      </div>
      <div className="part-tabs purchase-actions">
        <select
          aria-label="Fornecedor do extrato"
          value={filter}
          onChange={(e) => {
            reset();
            setFilter(e.target.value);
          }}
        >
          <option value="">Todos os fornecedores</option>
          {vendors.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
            </option>
          ))}
        </select>
        {manager && filter && (
          <>
            <button className="text-button" onClick={() => start("opening")}>
              Saldo inicial
            </button>
            <button className="text-button" onClick={() => start("adjustment")}>
              Ajustar crédito
            </button>
          </>
        )}
      </div>
      <div className="role-totals">
        {[
          [
            "reserved",
            "A enviar",
            filtered.filter((r) => r.status === "reserved").reduce((n, r) => n + r.quantity, 0) + " peças",
          ],
          ["sent", "Aguardando crédito", money(total(filtered.filter((r) => r.status === "sent")))],
          ["statement", "Crédito disponível", money(total(history))],
          [
            "used",
            "Utilizado no mês",
            money(
              Math.abs(
                total(
                  history.filter((m) => m.kind === "use" && m.effective_date.startsWith(financeToday().slice(0, 7))),
                ),
              ),
            ),
          ],
        ].map(([key, title, value]) => (
          <button
            key={key}
            aria-pressed={tab === key}
            onClick={() => {
              reset();
              setTab(key);
            }}
          >
            {title}
            <strong>{busy ? "…" : value}</strong>
          </button>
        ))}
      </div>
      <div className="part-tabs purchase-actions">
        <button
          className="text-button"
          onClick={() => {
            reset();
            setTab("all");
          }}
        >
          Todas as devoluções
        </button>
        <button
          className="text-button"
          onClick={() => {
            reset();
            setTab("statement");
          }}
        >
          Extrato de créditos
        </button>
        {!!filtered.filter(late).length && (
          <strong>{filtered.filter(late).length} aguardando confirmação há 7 dias ou mais</strong>
        )}
      </div>
      {notice && (
        <p role="status" className="alert success">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="alert error">
          {error}
        </p>
      )}
      {action ? (
        <form
          className="part-tabs sales-payment-form"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <h3>
            {action === "credit" ? "Confirmar crédito recebido" : titles[action]} ·{" "}
            {vendor(target?.supplier_id ?? groupVendor?.id ?? filter)?.name}
          </h3>
          {target && (
            <p>
              {target.products.name} · {source(target)} · Solicitado {money(target.amount)}
            </p>
          )}
          {action === "send" && (
            <p>
              Confirme a entrega física de {group.length} registros ao fornecedor. Total {money(total(group))}.
            </p>
          )}
          {financial && (
            <div className="customer-grid">
              <label>
                {action === "adjustment" ? "Ajuste em R$ (use − para reduzir)" : "Valor reconhecido (R$)"}
                <input required value={amount} onChange={(e) => setAmount(e.target.value)} />
              </label>
              <label>
                Data da confirmação
                <input
                  type="date"
                  required
                  value={date}
                  max={financeToday()}
                  onChange={(e) => setDate(e.target.value)}
                />
              </label>
              <label>
                Print do WhatsApp (opcional, até 5 MB)
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => setAttachment(e.target.files?.[0])}
                />
              </label>
            </div>
          )}
          <label>
            {["credit", "send"].includes(action) ? "Observações" : "Justificativa obrigatória"}
            <input
              required={!["credit", "send"].includes(action)}
              maxLength={500}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </label>
          <div className="purchase-actions">
            <button className="button primary" disabled={busy}>
              Confirmar
            </button>
            <button type="button" className="button secondary" disabled={busy} onClick={() => setAction("")}>
              Cancelar
            </button>
          </div>
        </form>
      ) : tab === "statement" || tab === "used" ? (
        <>
          {proof && (
            <div className="part-tabs">
              <button className="text-button" onClick={() => setProof("")}>
                Fechar comprovante
              </button>
              <img style={{ display: "block", maxWidth: "100%" }} src={proof} alt="Confirmação do fornecedor" />
            </div>
          )}
          <div className="table-wrap part-list">
            <table>
              <thead>
                <tr>
                  <th>Data</th>
                  <th>Fornecedor</th>
                  <th>Origem</th>
                  <th>Usuário</th>
                  <th>Valor</th>
                  <th>Saldo do fornecedor</th>
                </tr>
              </thead>
              <tbody>
                {history.map((m, index) => {
                  if (tab === "used" && (m.kind !== "use" || !m.effective_date.startsWith(financeToday().slice(0, 7))))
                    return null;
                  const row = returns.find((r) => r.id === m.return_id);
                  return (
                    <tr key={m.id}>
                      <td>{m.effective_date.split("-").reverse().join("/")}</td>
                      <td>{vendor(m.supplier_id)?.name}</td>
                      <td>
                        {titles[m.kind]} {row && source(row)}
                        <small className="cell-sub">{m.notes}</small>
                        {m.supplier_credit_proofs && (
                          <button
                            className="text-button"
                            onClick={async () => {
                              const { data } = await supabase
                                .from("supplier_credit_proofs")
                                .select("image")
                                .eq("move_id", m.id)
                                .single();
                              if (data) setProof(data.image);
                              else setError("Comprovante indisponível.");
                            }}
                          >
                            Ver print
                          </button>
                        )}
                      </td>
                      <td>{team.find((p) => p.id === m.created_by)?.full_name || m.created_by.slice(0, 8)}</td>
                      <td>{money(m.amount)}</td>
                      <td>
                        {money(total(history.slice(index).filter((entry) => entry.supplier_id === m.supplier_id)))}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <>
          {!!group.length && (
            <div className="part-tabs purchase-actions">
              <strong>
                {groupVendor?.name} · {money(total(group))}
              </strong>
              <button className="text-button" onClick={() => void print()}>
                Imprimir / PDF
              </button>
              <button
                className="text-button"
                onClick={() =>
                  window.open(
                    "https://wa.me/" + (number || "") + "?text=" + encodeURIComponent(message),
                    "_blank",
                    "noopener,noreferrer",
                  )
                }
              >
                Enviar lista por WhatsApp
              </button>
              <button className="button primary" onClick={() => start("send")}>
                Confirmar envio físico
              </button>
            </div>
          )}
          {!shown.length && !busy ? (
            <p className="part-tabs">Nenhuma devolução nesta situação.</p>
          ) : (
            <div className="table-wrap part-list">
              <table>
                <thead>
                  <tr>
                    <th>Peça</th>
                    <th>Fornecedor</th>
                    <th>Origem</th>
                    <th>Solicitado</th>
                    <th>Situação</th>
                    <th>Ação</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => (
                    <tr key={r.id}>
                      <td>
                        {r.status === "reserved" && (
                          <input
                            type="checkbox"
                            aria-label={"Selecionar " + r.products.name}
                            disabled={!!group.length && r.supplier_id !== group[0].supplier_id}
                            checked={selection.includes(r.id)}
                            onChange={(e) =>
                              setSelection(
                                e.target.checked ? [...selection, r.id] : selection.filter((id) => id !== r.id),
                              )
                            }
                          />
                        )}{" "}
                        {r.quantity} × {r.products.name}
                        <small className="cell-sub">{r.reason}</small>
                      </td>
                      <td>{vendor(r.supplier_id)?.name}</td>
                      <td>{source(r)}</td>
                      <td>{money(r.amount)}</td>
                      <td>
                        {titles[r.status]}
                        <small className="cell-sub">
                          {new Date(r.sent_at ?? r.created_at).toLocaleDateString("pt-BR")} {r.resolution}
                        </small>
                      </td>
                      <td>
                        <div className="purchase-actions">
                          {r.status === "reserved" && (
                            <button className="text-button" onClick={() => start("cancel", r)}>
                              Cancelar reserva
                            </button>
                          )}
                          {["sent", "rejected"].includes(r.status) && (
                            <button className="text-button" onClick={() => start("credit", r)}>
                              Confirmar crédito
                            </button>
                          )}
                          {r.status === "sent" && (
                            <button className="text-button" onClick={() => start("reject", r)}>
                              Recusada
                            </button>
                          )}
                          {r.status === "rejected" && (
                            <button className="text-button" onClick={() => start("restore", r)}>
                              Peça retornou
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
