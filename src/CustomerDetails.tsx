import { useEffect, useState } from "react";
import { SupabaseClient } from "@supabase/supabase-js";
import { CustomerReference } from "./CustomerDocument";
import { formatTaxId } from "./customer-document";
import { fetchAll } from "./customer-history";
import { statusNames, WorkOrderStatus } from "./WorkOrders";

export type Customer = CustomerReference & {
  email: string | null;
  trade_name: string | null;
  state_registration: string | null;
  municipal_registration: string | null;
  icms_registration_status: string | null;
  postal_code: string | null;
  street: string | null;
  number: string | null;
  complement: string | null;
  neighborhood: string | null;
  city: string | null;
  state: string | null;
  ibge_code: string | null;
  created_at: string;
};

type HistorySale = {
  id: string;
  sale_number: number;
  cancelled_at: string|null;
  sale_type: "pdv" | "nfce";
  total_amount: number;
  payment_status: "paid" | "partial" | "pending";
  nfce_status: "not_requested" | "awaiting_provider" | "processing" | "authorized" | "rejected" | "cancelled";
  created_at: string;
};
type HistoryOrder = {
  id: string;
  os_number: number;
  status: WorkOrderStatus;
  device_type: string;
  brand: string;
  model: string;
  created_at: string;
};
type HistoryNfeDraft = {
  id: string;
  operation: "sale" | "return";
  direction: "incoming" | "outgoing";
  created_at: string;
};

export function CustomerDetails({ supabase, customer, canReadOrders, paymentStatusName, nfceStatusName, onClose, onEdit }: {
  supabase: SupabaseClient;
  customer: Customer;
  canReadOrders: boolean;
  paymentStatusName: (status: HistorySale["payment_status"]) => string;
  nfceStatusName: (status: HistorySale["nfce_status"]) => string;
  onClose: () => void;
  onEdit: () => void;
}) {
  const [sales, setSales] = useState<HistorySale[] | null>(null);
  const [orders, setOrders] = useState<HistoryOrder[] | null>(null);
  const [nfeDrafts, setNfeDrafts] = useState<HistoryNfeDraft[] | null>(null);
  const [salesError, setSalesError] = useState("");
  const [ordersError, setOrdersError] = useState("");
  const [nfeError, setNfeError] = useState("");

  useEffect(() => {
    let active = true;
    setSales(null);
    setOrders(null);
    setNfeDrafts(null);
    setSalesError("");
    setOrdersError("");
    setNfeError("");
    void fetchAll<HistorySale>((start, end) => supabase.from("sales")
      .select("id,sale_number,sale_type,cancelled_at,total_amount,payment_status,nfce_status,created_at")
      .eq("customer_id", customer.id).order("created_at", { ascending: false }).order("id").range(start, end))
      .then((rows) => { if (active) setSales(rows); }, (error: unknown) => {
        if (active) setSalesError(error instanceof Error ? error.message : "Erro desconhecido.");
      });
    void fetchAll<HistoryNfeDraft>((start, end) => supabase.from("nfe_drafts")
      .select("id,operation,direction,created_at")
      .eq("customer_id", customer.id).order("created_at", { ascending: false }).order("id").range(start, end))
      .then((rows) => { if (active) setNfeDrafts(rows); }, (error: unknown) => {
        if (active) setNfeError(error instanceof Error ? error.message : "Erro desconhecido.");
      });
    if (canReadOrders) {
      void fetchAll<HistoryOrder>((start, end) => supabase.from("work_orders")
        .select("id,os_number,status,device_type,brand,model,created_at")
        .eq("customer_id", customer.id).order("created_at", { ascending: false }).order("id").range(start, end))
        .then((rows) => { if (active) setOrders(rows); }, (error: unknown) => {
          if (active) setOrdersError(error instanceof Error ? error.message : "Erro desconhecido.");
        });
    }
    return () => { active = false; };
  }, [supabase, customer.id, canReadOrders]);

  const fields: Array<[string, string | null]> = [
    ["Tipo de pessoa", customer.customer_type === "company" ? "Pessoa jurídica" : "Pessoa física"],
    [customer.customer_type === "company" ? "CNPJ" : "CPF", customer.tax_id ? formatTaxId(customer.tax_id, customer.customer_type) : null],
    ["Nome fantasia", customer.trade_name],
    ["Telefone", customer.phone],
    ["E-mail", customer.email],
    ["Inscrição estadual", customer.state_registration],
    ["Inscrição municipal", customer.municipal_registration],
    ["Situação no ICMS", customer.icms_registration_status === "taxpayer" ? "Contribuinte" : customer.icms_registration_status === "exempt" ? "Isento" : customer.icms_registration_status === "non_taxpayer" ? "Não contribuinte" : null],
    ["CEP", customer.postal_code],
    ["Logradouro", customer.street],
    ["Número", customer.number],
    ["Complemento", customer.complement],
    ["Bairro", customer.neighborhood],
    ["Cidade", customer.city],
    ["Estado", customer.state],
    ["Código IBGE", customer.ibge_code],
  ];
  const date = (value: string) => new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(new Date(value));

  return <div className="modal-backdrop">
    <section className="modal-card customer-details-modal" role="dialog" aria-modal="true" aria-labelledby="customer-details-title">
      <div className="modal-heading">
        <div><span className="eyebrow">CLIENTE · {customer.is_active ? "ATIVO" : "INATIVO"}</span><h2 id="customer-details-title">{customer.name}</h2></div>
        <button type="button" className="icon-button" aria-label="Fechar" onClick={onClose}>×</button>
      </div>
      <div className="customer-details-grid">
        {fields.map(([label, value]) => <div key={label}><span>{label}</span><strong>{value || "—"}</strong></div>)}
      </div>
      <section className="form-section">
        <div className="form-section-heading"><h3>Histórico de vendas · PDV e NFC-e</h3></div>
        <p className="field-hint">A NFC-e está aguardando integração fiscal.</p>
        {salesError ? <div className="alert error" role="alert">Não foi possível carregar as vendas: {salesError}</div>
          : !sales ? <p>Carregando vendas…</p>
          : sales.length === 0 ? <p>Nenhuma venda identificada para este cliente.</p>
          : <div className="table-wrap"><table><thead><tr><th>VENDA</th><th>DATA</th><th>VALOR</th><th>PAGAMENTO</th><th>SITUAÇÃO FISCAL</th></tr></thead><tbody>
            {sales.map((sale) => <tr key={sale.id}><td><strong>{sale.sale_type === "pdv" ? "PDV" : "NFC-e"} #{sale.sale_number}</strong></td><td>{date(sale.created_at)}</td><td>{new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(sale.total_amount)}</td><td>{sale.cancelled_at?<span className="history-void">Cancelada</span>:paymentStatusName(sale.payment_status)}</td><td>{!sale.cancelled_at && sale.sale_type === "nfce" ? nfceStatusName(sale.nfce_status) : "—"}</td></tr>)}
          </tbody></table></div>}
      </section>
      <section className="form-section">
        <div className="form-section-heading"><h3>Rascunhos de NF-e</h3></div>
        <p className="field-hint">Rascunhos sem valor fiscal; nenhuma NF-e foi emitida.</p>
        {nfeError ? <div className="alert error" role="alert">Não foi possível carregar os rascunhos de NF-e: {nfeError}</div>
          : !nfeDrafts ? <p>Carregando rascunhos…</p>
          : nfeDrafts.length === 0 ? <p>Nenhum rascunho de NF-e para esta pessoa.</p>
          : <div className="table-wrap"><table><thead><tr><th>RASCUNHO</th><th>OPERAÇÃO</th><th>DATA</th><th>SITUAÇÃO</th></tr></thead><tbody>
            {nfeDrafts.map((draft) => <tr key={draft.id}><td><strong>#{draft.id.slice(0, 8)}</strong></td><td>{draft.operation === "sale" ? "Venda" : `Devolução · ${draft.direction === "incoming" ? "entrada" : "saída"}`}</td><td>{date(draft.created_at)}</td><td>Rascunho</td></tr>)}
          </tbody></table></div>}
      </section>
      <section className="form-section">
        <div className="form-section-heading"><h3>Histórico de ordens de serviço</h3></div>
        {!canReadOrders ? <p>Seu perfil não tem permissão para consultar ordens de serviço.</p>
          : ordersError ? <div className="alert error" role="alert">Não foi possível carregar as ordens: {ordersError}</div>
          : !orders ? <p>Carregando ordens…</p>
          : orders.length === 0 ? <p>Nenhuma ordem de serviço para este cliente.</p>
          : <div className="table-wrap"><table><thead><tr><th>ORDEM</th><th>DATA</th><th>EQUIPAMENTO</th><th>STATUS</th></tr></thead><tbody>
            {orders.map((order) => <tr key={order.id}><td><strong>OS #{order.os_number}</strong></td><td>{date(order.created_at)}</td><td>{[order.device_type, order.brand, order.model].filter(Boolean).join(" · ")}</td><td>{statusNames[order.status]}</td></tr>)}
          </tbody></table></div>}
      </section>
      <div className="modal-actions"><button type="button" className="button secondary" onClick={onClose}>Fechar</button><button type="button" className="button primary" onClick={onEdit}>Editar cliente</button></div>
    </section>
  </div>;
}
