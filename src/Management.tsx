import {useEffect,useState} from "react";
import type {SupabaseClient} from "@supabase/supabase-js";
import {month,shift,summary,type Row} from "./management-metrics";
import "./management.css";
const money=(n:number)=>n.toLocaleString("pt-BR",{style:"currency",currency:"BRL"});
const date=(s:string)=>s.split("-").reverse().join("/");
type Report={rows:Row[];late:number};
export type Jump={side:"receivable"|"payable";from?:string;to?:string;late?:boolean;costs?:boolean};
type Mode="dashboard"|"flow"|"dre";
function Bars({title,points,second}:{title:string;points:[string,number,number][];second?:string}){
 const max=Math.max(1,...points.flatMap(p=>p.slice(1) as number[]));
 return <article><h4>{title}</h4>{second&&<small>● Entradas　<span>● {second}</span></small>}
 <div className="mg-bars">{points.map(([label,a,b])=><div key={label}>
 <div><span>{label}</span><strong>{money(a)} {second&&" / "+money(b)}</strong></div>
 <i style={{width:a/max*100+"%"}}/>{second&&<i style={{width:b/max*100+"%"}}/>}</div>)}
 {!points.length&&<small>Sem movimento no período.</small>}</div></article>
}
export function Management({client,mode="dashboard",jump}:{client:SupabaseClient;mode?:Mode;jump:(j:Jump)=>void}){
 const today=new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Sao_Paulo"}).format(new Date());
 const [period,setPeriod]=useState("Este mês"),[custom,setCustom]=useState(month(today));
 const [from,to]=period==="Hoje"?[today,today]:period==="Personalizado"?custom:month(today,period==="Mês anterior"?-1:0);
 const [data,setData]=useState<Report>(),[error,setError]=useState(false),[v,reload]=useState(0);
 const valid=Boolean(from&&to&&to>=from&&Date.parse(to)-Date.parse(from)<=366*86400000);
 const [start,end]=month(today),next=shift(today,7);
 const lo=mode==="dashboard"?[from,start].sort()[0]:from,hi=mode==="dashboard"?[to,end,next].sort().pop()!:to;
 useEffect(()=>{
  let active=true;
  setError(false);setData(undefined);
  if(!valid)return;
  const get=async(a:string,b:string)=>{
   const {data,error}=await client.rpc("management_report",{p_start:a,p_end:b});
   if(error||!data)throw Error();
   return data as Report;
  };
  Promise.all([get(from,to),...(mode==="dashboard"&&(lo!==from||hi!==to)?[get(start,end>next?end:next)]:[])])
   .then(([r,current])=>{if(active)setData({...r,rows:[...r.rows,...(current?.rows??[]).filter(row=>row.day<from||row.day>to)]})})
   .catch(()=>{if(active)setError(true)});
  return ()=>{active=false};
 },[client,from,to,lo,hi,mode,valid,v,start,end,next]);
 const range=(a:string,b:string)=>(data?.rows??[]).filter(r=>r.day>=a&&r.day<=b);
 const rows=range(from,to),s=summary(rows),daily=summary(range(today,today)),monthly=summary(range(start,end));
 const upcoming=summary(range(today,next));
 const [week,setWeek]=useState([1,2,3,4,5,6]);
 const days=1+Math.round((Date.parse(to)-Date.parse(from))/86400000);
 const operating=Array.from({length:valid?days:0},(_,i)=>shift(from,i)).filter(d=>week.includes(new Date(d).getUTCDay()));
 const remaining=operating.filter(d=>d>=today).length;
 const groups=Array.from(new Set(rows.map(r=>days>40?r.day.slice(0,7):r.day))).sort().map(k=>({
 label:k.split("-").reverse().join("/"),...summary(rows.filter(r=>r.day.startsWith(k)))}));
 const costs=rows.filter(r=>r.category);
 const labels=Array.from(new Set(costs.map(r=>r.category)));
 const line=(label:string,n:number|null)=><div className="mg-line" key={label}><span>{label}</span><strong>{n===null?"—":money(n)}</strong></div>;
 const pct=s.coverage;
 const pace=Math.min(1,Math.max(0,(operating.length-remaining)/Math.max(1,operating.length)));
 return <section className="mg">
 <header><h2>{mode==="flow"?"Fluxo de caixa":mode==="dre"?"DRE gerencial":"Gestão financeira"}</h2>
 <select aria-label="Período financeiro" value={period} onChange={e=>setPeriod(e.target.value)}>
 {["Hoje","Este mês","Mês anterior","Personalizado"].map(p=><option key={p}>{p}</option>)}</select>
 {period==="Personalizado"&&custom.map((d,i)=><input key={i} aria-label={i?"Fim":"Início"} type="date" value={d} onChange={e=>setCustom(custom.map((x,j)=>i===j?e.target.value:x))}/>)}
 <button className="button secondary" onClick={()=>reload(v+1)}>Atualizar</button></header>
 {!valid?<p>Escolha datas válidas com até 367 dias.</p>:error?<p role="alert">Relatório indisponível. Verifique o acesso e a instalação do módulo.</p>:!data?<p>Consultando lançamentos…</p>:<>
 {mode==="dashboard"&&<>
 <div className="mg-grid mg-cards">{([["Faturamento", "revenue"],["Recebido","in"],["Pago","out"],["A pagar em aberto","payable"],["A receber em aberto","receivable"],["Saldo do fluxo","cash"]] as const).map(([label,k])=>{
 const value=(x:typeof s)=>money(k==="revenue"||k==="cash"?x[k]:x.sum(k));
 return <article key={k}><h4>{label}</h4><strong>{value(monthly)}</strong><small>Este mês</small><div className="mg-line">Hoje <b>{value(daily)}</b></div></article>})}</div>
 <div className="mg-links">
 <button onClick={()=>jump({side:"payable",late:true})}>A pagar vencido · {money(data.late)}</button>
 {(["payable","receivable"] as const).map(side=><button key={side} onClick={()=>jump({side,from:today,to:next})}>
 {side==="payable"?"A pagar":"A receber"} até {date(next)} · {money(upcoming.sum(side))}</button>)}
 <button onClick={()=>jump({side:"payable",costs:true})}>Custos operacionais →</button></div></>}
 <h3>{date(from)} a {date(to)}</h3>
 {mode!=="flow"&&<>
 {!s.complete&&<p className="mg-warning">Resultado incompleto. {s.missing&&"Há produtos ou peças sem custo. "}{s.unknown>0&&"Despesas sem classificação: "+money(s.unknown)+". "}Margem, resultado e metas indisponíveis.</p>}
 {s.estimated&&<p>Vendas anteriores à instalação usam o custo do cadastro na data da instalação.</p>}
 {pct!==null&&<div className="mg-links">
 <button onClick={()=>jump({side:"payable",costs:true})}>{pct>=100?"Custos cobertos":"Faltam "+money(s.costs-s.margin)+" de margem para cobrir os custos"}</button>
 {s.costs>s.planned&&<button onClick={()=>jump({side:"payable",costs:true})}>Acima da previsão · {money(s.costs-s.planned)}</button>}
 </div>}
 <div className="mg-grid"><article><h4>Resultado por competência</h4>
 {line("Faturamento · PDV e OS",s.revenue)}{line("Produtos, peças e serviços",s.missing?null:-s.sum("goods"))}
 {line("Despesas variáveis",-s.sum("variable"))}{line("Margem de contribuição",s.complete?s.margin:null)}
 {line("Fixas",-s.sum("fixed"))}{line("Variáveis recorrentes",-s.sum("recurring"))}
 {line("Resultado operacional estimado",s.complete?s.profit:null)}</article>
 <article><h4>Cobertura dos custos operacionais</h4>
 <strong>{pct===null?"Sem base para calcular":pct.toFixed(1).replace(".",",")+"%"}</strong>
 <div className="mg-meter"><i style={{width:Math.max(0,Math.min(100,pct??0))+"%",background:pct!==null&&pct>=100?"#15805a":pct!==null&&pct<70&&pct<pace*100?"#ba3333":"#ff9900"}}/></div>
 {line("Previsão original",s.planned)}{line("Custo atualizado",s.costs)}
 {line("Faturamento de equilíbrio",s.target)}{line("Meta diária média",s.target===null||!operating.length?null:s.target/operating.length)}
 {line("Falta faturar",s.target===null?null:Math.max(0,s.target-s.revenue))}
 {line("Por dia restante",s.target===null||!remaining?null:Math.max(0,s.target-s.revenue)/remaining)}
 <details><summary>Dias de operação · {remaining} de {operating.length} restantes</summary>
 <div className="mg-links">{["Dom","Seg","Ter","Qua","Qui","Sex","Sáb"].map((d,i)=><button key={d} aria-pressed={week.includes(i)} onClick={()=>setWeek(week.includes(i)?week.filter(n=>n!==i):[...week,i])}>{d}</button>)}</div></details>
 <small>Meta pela margem do período, incluindo hoje. Escolha os dias de operação para simular a meta diária.</small></article>
 <Bars title="Faturamento por origem" points={[["PDV",s.sum("pdv"),0],["Ordens de serviço",s.sum("os"),0]]}/>
 <Bars title="Despesas por plano de contas" points={labels.map(l=>[l,costs.filter(r=>r.category===l).reduce((a,r)=>a+r.amount,0),0])}/>
 <Bars title={days>40?"Faturamento mensal":"Faturamento diário"} points={groups.filter(g=>g.revenue).map(g=>[g.label,g.revenue,0])}/>
 </div>
 <small>OS no primeiro faturamento, inclusive antecipado. Custos operacionais incluem fixas e variáveis recorrentes. Compras de estoque entram pelo custo vendido. Inclua taxas e impostos nos títulos manuais. Recebimentos avulsos entram apenas no caixa.</small></>}
 {mode==="dre"&&<article><h4>Resultado por mês no período selecionado</h4>
 {Array.from(new Set(rows.map(r=>r.day.slice(0,7)))).map(m=>{
 const result=summary(rows.filter(r=>r.day.startsWith(m)));
 return line(m.split("-").reverse().join("/"),result.complete?result.profit:null)
 })}</article>}
 {mode!=="dre"&&<div className="mg-grid"><article><h4>Caixa do período</h4>
 {line("Recebido",s.sum("in"))}{line("Pago",s.sum("out"))}{line("Saldo do fluxo",s.cash)}
 {line("A receber em aberto",s.sum("receivable"))}{line("A pagar em aberto",s.sum("payable"))}
 <small>Baixas válidas pela data de pagamento. Saldos em aberto pelo vencimento.</small></article>
 <Bars title="Entradas e saídas" second="Saídas" points={groups.filter(g=>g.sum("in")+g.sum("out")).map(g=>[g.label,g.sum("in"),g.sum("out")])}/></div>}
 </>}</section>
}
