import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { SupabaseClient } from "@supabase/supabase-js";
import { formatTaxId } from "./customer-document";
import { formatPostalCode } from "./postal-code";
import "./receipt.css";

export function receiptDate(value: string | null) {
  if (!value) return "Não informado";
  const date = new Date(value);
  return date.toLocaleDateString("pt-BR") + " às " +
    date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }).replace(":", "h");
}

let printing = false;
export async function printReceipt(client: SupabaseClient, content: ReactNode) {
  if (printing) return;
  printing = true;
  try {
    const [company, logo] = await Promise.all([
      client.from("company_establishments")
        .select("legal_name,cnpj,street,number,complement,neighborhood,city,state,postal_code,phone,state_registration")
        .eq("kind", "headquarters").maybeSingle(),
      client.from("company_logo").select("image").eq("id", 1).single(),
    ]);
    if (company.error || logo.error) throw new Error("Não foi possível carregar os dados do emitente. Tente imprimir novamente.");
    const issuer = company.data;
    if (!issuer) throw new Error("Cadastre a matriz em Configurações → Dados da empresa antes de imprimir.");
    const host = document.createElement("div");
    host.className = "receipt-host";
    document.body.append(host);
    const root = createRoot(host);
    try {
      flushSync(() => root.render(<article className="receipt">
        <header>
          {logo.data?.image && <img className="issuer-logo" src={logo.data.image} alt="Logotipo" />}
          <div>{issuer.legal_name}</div>
          <div>CNPJ {formatTaxId(issuer.cnpj, "company")}</div>
          {issuer.state_registration && <div>IE {issuer.state_registration}</div>}
          <div>{[issuer.street, issuer.number].filter(Boolean).join(", ")}</div>
          <div>{[issuer.complement, issuer.neighborhood, [issuer.city, issuer.state].filter(Boolean).join("/")].filter(Boolean).join(" • ")}</div>
          {issuer.postal_code && <div>CEP {formatPostalCode(issuer.postal_code)}</div>}
          {issuer.phone && <div>Tel. {issuer.phone}</div>}
        </header>
        {content}
        <footer>Gerado em {receiptDate(new Date().toISOString())}</footer>
      </article>));
      await Promise.all(Array.from(host.querySelectorAll("img"), (img) => img.decode()))
        .catch(() => { throw new Error("Não foi possível preparar uma imagem do comprovante. Confira o logotipo e tente novamente."); });
      await document.fonts.ready;
      const height = Math.ceil(host.getBoundingClientRect().height * 25.4 / 96) + 3;
      const style = document.createElement("style");
      style.textContent = `@page {size: 80mm ${height}mm; margin: 0}`;
      host.append(style);
      window.print();
    } finally {
      root.unmount();
      host.remove();
    }
  } finally {
    printing = false;
  }
}
