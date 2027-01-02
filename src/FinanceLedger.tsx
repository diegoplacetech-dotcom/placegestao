import { useMemo } from "react";
import { financeMoney, type FinanceData, type FinanceDirection } from "./finance-ui";
import { filterLedger, initialFilters, ledgerRows, matchesStatus, type LedgerFilters, type LedgerStatus } from "./finance-ledger";
import "./finance-ledger.css";

const sources:Record<string,string>={manual:"Manual",purchase:"Compra",sale_payment:"Venda",sale_receivable:"Parcela de venda",work_order_payment:"Ordem de serviço"};
const dateLabel=(date:string)=>date.split("-").reverse().join("/");
export function FinanceLedger({operational,data,today,direction,filters,setFilters,disabled,open,reload,create}:{
  operational?:boolean;data:FinanceData;today:string;direction:FinanceDirection;filters:LedgerFilters;
  setFilters:(filters:LedgerFilters)=>void;disabled:boolean;open:(id:string)=>void;reload:()=>void;create:()=>void;
}) {
  const pay=direction==="payable";
  const person=pay?"Fornecedor":"Cliente";
  const labels:Record<LedgerStatus,string>={all:"Todos",open:"Em aberto",overdue:"Vencidos",today:"Vencem hoje",future:"A vencer",paid:pay?"Pagos":"Recebidos",partial:"Com baixa parcial",cancelled:"Cancelados"};
  const ledger=useMemo(()=>ledgerRows(data,direction,today),[data,direction,today]);
  const filtered=useMemo(()=>filterLedger(ledger,filters),[ledger,filters]);
  const rows=filtered.filter(row=>matchesStatus(row,filters.status));
  const parties=pay?data.suppliers:data.customers;
  const update=(patch:Partial<LedgerFilters>)=>setFilters({...filters,...patch});
  const rangeError=filters.from && filters.to && filters.from>filters.to ? "A data inicial deve ser anterior ou igual à final." :
    filters.min && filters.max && Number(filters.min)>Number(filters.max) ? "O valor mínimo não pode superar o máximo." : "";
  const money=(n:number)=>financeMoney(n/100);
  return <>
    <div className="ledger-cards">
      {(["open","overdue","today","future"] as const).map(status=>{
        const group=filtered.filter(row=>matchesStatus(row,status));
        const active=filters.status===status;
        return <button type="button" key={status} className={status==="overdue" && group.length?"late":""}
          aria-pressed={active} onClick={()=>update({status:active?"all":status})}>
          <span>{labels[status]} <b>{group.length}</b></span>
          <strong>{money(group.reduce((total,row)=>total+row.balance,0))}</strong>
        </button>;
      })}
    </div>
    <section className="panel data-panel ledger-panel">
      <div className="panel-heading">
        <div><h2>Contas a {pay?"pagar":"receber"}</h2><p>Os cartões mostram os saldos dos filtros de pesquisa. Selecione um para ver os títulos.</p></div>
        <div className="purchase-actions"><button className="text-button" disabled={disabled} onClick={reload}>Atualizar</button>
          <button className="button primary" disabled={disabled} onClick={create}>+ {operational?"Novo custo operacional":pay?"Nova conta a pagar":"Nova conta a receber"}</button></div>
      </div>
      <div className="finance-filters ledger-filter">
        <label>Pesquisar<input type="search" placeholder="Nome, CPF/CNPJ, telefone, descrição, nota…" value={filters.query} onChange={e=>update({query:e.target.value})}/></label>
        <label>{person}<select value={filters.party} onChange={e=>update({party:e.target.value})}>
          <option value="">Todos</option>
          {parties.map(p=><option key={p.id} value={p.id}>{p.name}{p.tax_id?" · "+p.tax_id:""}</option>)}
        </select></label>
        <label>Situação<select value={filters.status} onChange={e=>update({status:e.target.value as LedgerStatus})}>
          {Object.entries(labels).map(([k,v])=><option key={k} value={k}>{v}</option>)}
        </select></label>
        <label>Vencimento de<input type="date" value={filters.from} onChange={e=>update({from:e.target.value})}/></label>
        <label>Vencimento até<input type="date" value={filters.to} onChange={e=>update({to:e.target.value})}/></label>
      </div>
      <div className="ledger-extra">
        <button className="text-button" onClick={()=>setFilters(initialFilters)}>Limpar filtros</button>
        <details><summary>Mais filtros{[filters.category,filters.center,filters.bank,filters.source,filters.min,filters.max].some(Boolean)?" · ativos":""}</summary>
          <div className="finance-filters">
            <label>Plano de contas<select value={filters.category} onChange={e=>update({category:e.target.value})}>
              <option value="">Todos</option><option value="none">Sem classificação</option>
              {data.categories.filter(x=>x.direction===direction).map(x=><option value={x.id} key={x.id}>{x.name}</option>)}
            </select></label>
            {pay && <label>Centro de custo<select value={filters.center} onChange={e=>update({center:e.target.value})}>
              <option value="">Todos</option><option value="none">Sem rateio</option>
              {data.centers.map(x=><option value={x.id} key={x.id}>{x.name}</option>)}
            </select></label>}
            <label>Conta bancária<select value={filters.bank} onChange={e=>update({bank:e.target.value})}>
              <option value="">Todas</option>{data.accounts.map(x=><option value={x.id} key={x.id}>{x.name}</option>)}
            </select></label>
            <label>Origem<select value={filters.source} onChange={e=>update({source:e.target.value})}>
              <option value="">Todas</option>{Array.from(new Set(ledger.map(r=>r.entry.source_type))).map(x=><option key={x} value={x}>{sources[x]||x}</option>)}
            </select></label>
            <label>Valor mínimo (R$)<input type="number" min="0" step="0.01" value={filters.min} onChange={e=>update({min:e.target.value})}/></label>
            <label>Valor máximo (R$)<input type="number" min="0" step="0.01" value={filters.max} onChange={e=>update({max:e.target.value})}/></label>
          </div>
        </details>
      </div>
      {rangeError ? <p className="alert error" role="alert">{rangeError}</p> : <>
        <div className="ledger-summary" role="status"><strong>{rows.length} {rows.length===1?"título":"títulos"}</strong>
          <span>Saldo em aberto <b>{money(rows.reduce((sum,r)=>sum+r.balance,0))}</b></span>
          <span>{pay?"Pago":"Recebido"} <b>{money(rows.reduce((sum,r)=>sum+Math.round(r.entry.settled_amount*100),0))}</b></span>
        </div>
        {!rows.length ? <p className="nfe-empty">Nenhum título encontrado.</p> : <div className="table-wrap"><table>
          <thead><tr><th>Vencimento</th><th>{person}</th><th>Descrição</th><th>Valor</th><th>Saldo</th><th>Situação</th><th /></tr></thead>
          <tbody>{rows.map(({entry:e,partial,state,name,document,invoice,category,centerNames,balance})=>
            <tr key={e.id} className={state==="overdue"?"late":""}>
              <td><strong>{dateLabel(e.due_date)}</strong></td>
              <td>{name||"—"}<small className="cell-sub">{document}</small></td>
              <td>{e.description}<small className="cell-sub">{[invoice,category,centerNames].filter(Boolean).join(" · ")}</small></td>
              <td>{financeMoney(Number(e.amount))}</td><td>{money(balance)}</td>
              <td><strong>{{paid:pay?"Pago":"Recebido",cancelled:"Cancelado",today:"Vence hoje",future:"A vencer",overdue:"Vencido"}[state]}</strong>
                {partial && <small className="cell-sub">Baixa parcial</small>}</td>
              <td><button className="text-button" onClick={()=>open(e.id)}>Detalhes</button></td>
            </tr>)}</tbody>
        </table></div>}
      </>}
    </section>
  </>;
}
