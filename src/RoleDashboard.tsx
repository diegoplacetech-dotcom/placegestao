import { useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll } from "./customer-history";
import { financeMoney, financeToday } from "./finance-ui";

type Ticket = {
  os_number: number;
  device_type: string;
  model: string;
  status: string;
  due_at: string | null;
  technician_id: string | null;
};
type Account = { direction: string; amount: number; settled_amount: number; due_date: string };
const labels: Record<string, string> = {
  pending: "Pendente",
  parts_requested: "Aguardando peças",
  repair_started: "Em reparo",
};

export function RoleDashboard({
  supabase,
  role,
  userId,
  navigate,
}: {
  supabase: SupabaseClient;
  role: string;
  userId: string;
  navigate: (page: "Financeiro" | "Ordens de Serviço", direction?: "payable" | "receivable") => void;
}) {
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [state, setState] = useState("Carregando resumo…");
  const [reload, setReload] = useState(0);
  const management = ["admin", "manager"].includes(role);
  const financial = management || role === "finance";
  const orders = management || role === "technician";
  useEffect(() => {
    let active = true;
    setState("Carregando resumo…");
    const query = () => {
      const builder = supabase
        .from("work_orders")
        .select("os_number,device_type,model,status,due_at,technician_id")
        .in("status", Object.keys(labels))
        .order("due_at", { nullsFirst: false })
        .order("os_number");
      return management ? builder : builder.or(`technician_id.eq.${userId},technician_id.is.null`);
    };
    void Promise.all([
      orders ? fetchAll<Ticket>((a, b) => query().range(a, b)) : [],
      financial
        ? fetchAll<Account>((a, b) =>
            supabase
              .from("finance_entries")
              .select("direction,amount,settled_amount,due_date")
              .is("cancelled_at", null)
              .order("id")
              .range(a, b),
          )
        : [],
    ])
      .then(([os, entries]) => {
        if (active) {
          setTickets(os);
          setAccounts(entries);
          setState("");
        }
      })
      .catch(() => {
        if (active) setState("Não foi possível atualizar o resumo.");
      });
    return () => {
      active = false;
    };
  }, [supabase, management, orders, financial, userId, reload]);
  const today = financeToday();
  return (
    <section className="panel data-panel">
      <div className="panel-heading">
        <h2>{management ? "Resumo da operação" : financial ? "Contas em aberto" : "Minhas OS e ordens sem técnico"}</h2>
        <button className="text-button" onClick={() => setReload(reload + 1)}>
          Atualizar
        </button>
      </div>
      {state ? (
        <p className="part-tabs">{state}</p>
      ) : (
        <>
          {financial && (
            <div className="role-totals">
              {(["payable", "receivable"] as const).map((direction) => {
                const values = accounts.filter((a) => a.direction === direction && a.amount > a.settled_amount);
                const sum = (rows: Account[]) =>
                  financeMoney(
                    rows.reduce((n, a) => n + Math.round(a.amount * 100) - Math.round(a.settled_amount * 100), 0) / 100,
                  );
                return (
                  <button key={direction} onClick={() => navigate("Financeiro", direction)}>
                    <span>
                      {direction === "payable" ? "A pagar" : "A receber"} · {values.length} em aberto
                    </span>
                    <strong>{sum(values)}</strong>
                    <span>Em atraso {sum(values.filter((a) => a.due_date < today))}</span>
                    <span>Vence hoje {sum(values.filter((a) => a.due_date === today))}</span>
                  </button>
                );
              })}
            </div>
          )}
          {orders && (
            <>
              <div className="part-tabs purchase-actions">
                <strong>{tickets.length} OS em andamento</strong>
                <span>{tickets.filter((t) => !t.technician_id).length} sem técnico</span>
                <button className="text-button" onClick={() => navigate("Ordens de Serviço")}>
                  Abrir ordens de serviço
                </button>
              </div>
              {!!tickets.length && (
                <div className="table-wrap part-list">
                  <table>
                    <thead>
                      <tr>
                        <th>OS</th>
                        <th>Equipamento</th>
                        <th>Situação</th>
                        <th>Prazo</th>
                      </tr>
                    </thead>
                    <tbody>
                      {tickets.map((t) => (
                        <tr key={t.os_number}>
                          <td>#{t.os_number}</td>
                          <td>
                            {t.device_type} {t.model}
                          </td>
                          <td>
                            {labels[t.status]}
                            {!t.technician_id && " · Sem técnico"}
                          </td>
                          <td className={t.due_at && Date.parse(t.due_at) < Date.now() ? "work-order-overdue" : ""}>
                            {t.due_at ? new Date(t.due_at).toLocaleString("pt-BR") : "Sem prazo"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
