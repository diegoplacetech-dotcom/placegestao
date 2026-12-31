import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { RequestedPart } from "./PartPurchases";
import { fetchAll } from "./customer-history";
import { printReceipt } from "./Receipt";
import { reportLines, supplierMessage, whatsappNumber } from "./part-report";

type Contact = { id: string; name: string; trade_name: string | null; phone: string };

export function PartReport({ rows, products, supabase, close }: {
  rows: RequestedPart[];
  products: { id: string; sku: string; name: string }[];
  supabase: SupabaseClient;
  close: () => void;
}) {
  const [filter, setFilter] = useState<string | null>(null);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [contact, setContact] = useState("");
  const [phone, setPhone] = useState("");
  const [notice, setNotice] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void fetchAll<Contact>((start, end) => supabase.from("suppliers").select("id,name,trade_name,phone")
      .eq("is_active", true).not("phone", "is", null).order("name").order("id").range(start, end))
      .then((values) => { if (active) setContacts(values.filter((item) => item.phone.trim())); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [supabase]);
  const filters = [...new Set(rows.map((row) => row.supplier.trim()))].sort();
  const lines = reportLines(rows, products, filter);
  const total = lines.reduce((sum, line) => sum + line.quantity, 0).toLocaleString("pt-BR");
  const message = supplierMessage(lines);
  const number = whatsappNumber(phone);
  const link = "https://wa.me/" + (number ?? "") + "?text=" + encodeURIComponent(message);
  async function print() {
    setNotice("");
    try {
      await printReceipt(supabase, <>
        <section className="center"><h1>Peças a comprar</h1>
          {filter !== null && <p>{filter || "Sem fornecedor indicado"}</p>}</section>
        <section>{lines.map((line) => <div className="line amount" key={line.id}>
          <span>{line.name}{line.sku && " · " + line.sku}</span><strong>{line.quantity.toLocaleString("pt-BR")}</strong>
        </div>)}</section>
        <section className="amount"><strong>Quantidade total</strong><strong>{total}</strong></section>
      </>);
    } catch (issue) { setNotice(issue instanceof Error ? issue.message : "Não foi possível imprimir."); }
  }
  return createPortal(<div className="modal-backdrop part-dialog" onKeyDown={(event) => { if (event.key === "Escape") close(); }}>
    <section className="modal-card part-report" role="dialog" aria-modal="true" aria-label="Relatório de peças">
      <div className="modal-heading"><div><span className="eyebrow">A COMPRAR</span><h2>Relatório de peças</h2></div>
        <button type="button" className="text-button" onClick={close}>Fechar</button></div>
      <label>Filtrar pelo fornecedor informado na OS
        <select autoFocus value={filter === null ? "" : String(filters.indexOf(filter))} onChange={(e) => {
          setFilter(e.target.value === "" ? null : filters[Number(e.target.value)]);
          setNotice(""); setContact(""); setPhone("");
        }}>
          <option value="">Todas as solicitações</option>
          {filters.map((name, i) => <option key={name} value={i}>{name || "Sem fornecedor indicado"}</option>)}
        </select>
      </label>
      {!lines.length ? <p>Nenhuma peça aguardando compra.</p> : <>
        <div className="table-wrap"><table><thead><tr><th>Peça</th><th>SKU</th><th>Qtd.</th></tr></thead>
          <tbody>{lines.map((line) => <tr key={line.id}><td>{line.name}</td><td>{line.sku || "—"}</td>
            <td><strong>{line.quantity.toLocaleString("pt-BR")}</strong></td></tr>)}</tbody></table></div>
        <div className="purchase-actions"><strong>Quantidade total: {total}</strong>
          <button className="text-button" type="button" onClick={() => void print()}>Imprimir / Salvar PDF</button></div>
        <label>Enviar para<select value={contact} onChange={(e) => {
          setContact(e.target.value); setPhone(contacts.find((item) => item.id === e.target.value)?.phone ?? "");
        }}>
          <option value="">Informar número ou escolher no WhatsApp</option>
          {contacts.map((item) => <option key={item.id} value={item.id}>{item.trade_name || item.name} · {item.phone}</option>)}
        </select></label>
        <label>WhatsApp com DDD (opcional)<input type="tel" value={phone} placeholder="(19) 99999-9999"
          onChange={(e) => { setContact(""); setPhone(e.target.value); }} /></label>
        {failed && <p>Contatos indisponíveis. Informe o número ou escolha o contato no WhatsApp.</p>}
        {number === null && <p role="alert">Confira o DDD e o número. Para outro país, inclua + e o código do país.</p>}
        <label>Mensagem para o fornecedor<textarea readOnly rows={5} value={message} /></label>
        <p className="field-hint">Confira a lista e confirme o envio no WhatsApp. As peças continuarão em “A comprar”.</p>
        {notice && <div role="status">{notice}</div>}
        <div className="purchase-actions">
          <button className="button secondary" type="button" onClick={async () => {
            try { await navigator.clipboard.writeText(message); setNotice("Lista copiada."); }
            catch { setNotice("Selecione a mensagem acima e copie manualmente."); }
          }}>Copiar lista</button>
          <button className="button primary" type="button" disabled={number === null}
            onClick={() => window.open(link, "_blank", "noopener,noreferrer")}>Enviar pelo WhatsApp</button>
        </div>
      </>}
    </section>
  </div>, document.body);
}
