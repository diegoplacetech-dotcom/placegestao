import { useEffect, useState, useRef, type FormEvent } from "react";
import {createClient, FunctionsHttpError, type SupabaseClient} from "@supabase/supabase-js";
import { fetchAll } from "./customer-history";
import "./sale-history.css";

type Sale = {
  id:string; sale_number:number; sale_type:"pdv"|"nfce"; customer_name:string|null; total_amount:number;
  payment_status:"paid"|"partial"|"pending"; created_at:string;
  nfce_status:"not_requested"|"awaiting_provider"|"processing"|"authorized"|"rejected"|"cancelled";
  cancelled_at:string|null; cancellation_reason:string|null; cancelled_by:string|null; cancellation_requested_by:string|null;
  reversed_amount:number|null;
};
type Item={id:string;sku:string;product_name:string;quantity:number;unit_price:number;line_total:number};
type Payment={id:string;payment_method:string;amount:number;installment_count:number};
type Props={
  printError:string;
  client:SupabaseClient;role:string;close:()=>void;refresh:()=>Promise<void>;
  printSale:(sale:Sale)=>Promise<void>;paymentLabel:(status:Sale["payment_status"])=>string;
  fiscalLabel:(status:Sale["nfce_status"])=>string;
};
const methods:Record<string,string>={cash:"Dinheiro",pix:"Pix",debit_card:"Cartão de débito",credit_card:"Cartão de crédito",boleto:"Boleto",store_credit:"Fiado"};
const money=(v:number)=>Number(v).toLocaleString("pt-BR",{style:"currency",currency:"BRL"});
const date=(v:string)=>new Date(v).toLocaleString("pt-BR",{dateStyle:"short",timeStyle:"short"});
const size=25;

export function SaleHistory({printError,client,role,close,refresh,printSale,paymentLabel,fiscalLabel}:Props){
  const [rows,setRows]=useState<Sale[]>([]);
  const [page,setPage]=useState(0);
  const [count,setCount]=useState(0);
  const [term,setTerm]=useState("");
  const [filter,setFilter]=useState("all");
  const [selected,select]=useState<Sale|null>(null);
  const [details,setDetails]=useState<{items:Item[];payments:Payment[];actor?:string;requester?:string}|null>(null);
  const [reason,setReason]=useState("");
  const [preview,setPreview]=useState<{received:number;outstanding:number;challenge:string;admins?:{id:string;name:string}[]}|null>(null);
  const delegated=role==="sales";
  const dialog=useRef<HTMLDialogElement>(null);
  const [dialogError,setDialogError]=useState("");
  const [saving,setSaving]=useState(false);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [version,reload]=useState(0);

  useEffect(()=>{
    let active=true;
    setLoading(true);setError("");
    const timer=setTimeout(async()=>{
      let query=client.from("sales").select("id,sale_number,sale_type,customer_name,total_amount,payment_status,nfce_status,created_at,cancelled_at,cancellation_reason,cancelled_by,cancellation_requested_by,reversed_amount",{count:"exact"});
      const text=term.trim();
      if(/^#?\d+$/.test(text)) query=query.eq("sale_number",text.replace("#",""));
      else if(text) query=query.ilike("customer_name","%"+text.replace(/[\\%_]/g,"\\$&")+"%");
      if(filter==="cancelled") query=query.not("cancelled_at","is",null);
      if(filter==="active") query=query.is("cancelled_at",null);
      const result=await query.order("created_at",{ascending:false}).order("id").range(page*size,(page+1)*size-1);
      if(!active) return;
      if(result.error) setError("Não foi possível carregar as vendas. Atualize a lista.");
      setRows(result.data??[]);setCount(result.count??0);setLoading(false);
      if(result.count && page*size>=result.count) setPage(Math.ceil(result.count/size)-1);
    },term?260:0);
    return ()=>{active=false;clearTimeout(timer);};
  },[client,page,term,filter,version]);

  useEffect(()=>{
    if(!selected) return;
    let active=true;
    const id=selected.id;
    void Promise.all([
      fetchAll<Item>((a,b)=>client.from("sale_items").select("id,sku,product_name,quantity,unit_price,line_total").eq("sale_id",id).order("id").range(a,b)),
      fetchAll<Payment>((a,b)=>client.from("sale_payments").select("id,payment_method,amount,installment_count").eq("sale_id",id).order("id").range(a,b)),
      selected.cancelled_by ? client.from("profiles").select("full_name").eq("id",selected.cancelled_by).maybeSingle():null,
      selected.cancellation_requested_by && selected.cancellation_requested_by!==selected.cancelled_by
        ? client.from("profiles").select("full_name").eq("id",selected.cancellation_requested_by).maybeSingle():null,
    ]).then(([items,payments,actor,requester])=>{
      if(!items.length || !payments.length) throw new Error();
      if(active) setDetails({items,payments,requester:requester?.data?.full_name,actor:actor?.data?.full_name});
    }).catch(()=>{if(active)setError("Não foi possível conferir os itens e pagamentos. Volte à lista e tente novamente.");});
    return ()=>{active=false;};
  },[client,selected]);

  function open(row:Sale|null){
    setDetails(null);select(row);setReason("");setPreview(null);setError("");setNotice("");
  }
  async function prepare(){
    if(!selected || saving) return;
    setSaving(true);setError("");setDialogError("");setReason("");
    try {
      const {data,error}=await client.rpc("preview_pdv_cancellation",{p_sale_id:selected.id});
      if(error || !data?.challenge){setError(error?.code==="P0001"?error.message:"Não foi possível conferir os saldos.");return;}
      if(delegated && !data.admins?.length){setError("Não há administrador disponível para autorizar.");return;}
      setPreview(data);
      dialog.current?.showModal();
    } finally {setSaving(false);}
  }

  async function cancel(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!selected || !preview || saving || !reason.trim()) return;
    const input=event.currentTarget.elements.namedItem("password") as HTMLInputElement;
    const password=input.value;
    input.value="";
    setSaving(true);setDialogError("");
    try{
      if(delegated){
        const selectedAdmin=event.currentTarget.elements.namedItem("admin") as HTMLSelectElement|null;
        const {data,error}=await client.functions.invoke("pdv-approve",{body:{
          sale:selected.id,challenge:preview.challenge,admin:selectedAdmin?.value??preview.admins?.[0]?.id,
          password,reason:reason.trim()
        }});
        if(error || data?.sale!==selected.id){
          const body=error instanceof FunctionsHttpError ? await error.context.json().catch(()=>null) : null;
          setDialogError(body?.message??"Não foi possível autorizar. Confira o histórico antes de repetir.");
          return;
        }
      } else {
        // A segunda sessão existe só em memória. A sessão original continua autorizando o caixa.
        const verifier=createClient(import.meta.env.VITE_SUPABASE_URL!,import.meta.env.VITE_SUPABASE_ANON_KEY!,
          {auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false,storageKey:crypto.randomUUID()}});
        try{
          const {data:{user}}=await client.auth.getUser();
          if(!user?.email){setDialogError("Confira a sessão antes de prosseguir.");return;}
          const login=await verifier.auth.signInWithPassword({email:user.email,password});
          if(login.error || login.data.user?.id!==user.id){
            setDialogError(login.error?.status===429?"Aguarde antes de tentar novamente.":"Não foi possível confirmar sua senha.");return;
          }
          const claims=await verifier.auth.getClaims();
          if(!claims.data?.claims.session_id){setDialogError("Não foi possível verificar a sessão.");return;}
          const {data,error}=await client.rpc("cancel_pdv_sale",{p_sale_id:selected.id,p_reason:reason.trim(),
            p_challenge:preview.challenge,p_password_session:claims.data.claims.session_id});
          if(error || data!==selected.id){
            setDialogError(error?.code==="P0001"?error.message:"Cancelamento não confirmado. Atualize o histórico antes de tentar novamente.");return;
          }
        } finally {await verifier.auth.signOut({scope:"local"}).catch(()=>{});}
      }
      dialog.current?.close();
      open(null);
      setNotice("Venda #"+selected.sale_number+" cancelada. Estorno interno de "+money(preview.received)+". Estoque recomposto e títulos cancelados.");
      reload(v=>v+1);
      try {await refresh();} catch {setNotice("Venda cancelada. Atualize o sistema para consultar os novos saldos.");}
    } catch {setDialogError("Falha de conexão. Atualize o histórico para conferir a situação da venda.");}
    finally {setSaving(false);}
  }

  const canCancel=["admin","manager","sales"].includes(role);
  return <section className="panel data-panel sale-history">
    <div className="panel-heading"><div><h2>{selected?"Venda #"+selected.sale_number:"Histórico de vendas"}</h2>
      <p>{selected?date(selected.created_at):"Selecione uma venda para conferir cliente, produtos e pagamento."}</p></div>
      <button type="button" className="button secondary" disabled={saving} onClick={()=>selected?open(null):close()}>{selected?"Voltar ao histórico":"Voltar ao PDV"}</button>
    </div>
    {notice && <p className="alert success" role="status">{notice}</p>}
    {selected && printError && <p className="alert error" role="alert">{printError}</p>}
    {error && <p className="alert error" role="alert">{error}</p>}
    {!selected ? <>
      <div className="history-controls sales-payment-form">
        <label>Pesquisar venda<input type="search" value={term} maxLength={100} placeholder="Número da venda ou nome do cliente" onChange={e=>{setPage(0);setTerm(e.target.value);}}/></label>
        <label>Situação<select value={filter} onChange={e=>{setPage(0);setFilter(e.target.value);}}>
          <option value="all">Todas</option><option value="active">Ativas</option><option value="cancelled">Canceladas</option>
        </select></label>
        <button className="button secondary" onClick={()=>reload(v=>v+1)}>Atualizar</button>
      </div>
      <div className="history-legend"><span>{count} vendas</span><span className="history-void">Cancelada</span></div>
      <div className="table-wrap"><table><thead><tr><th>VENDA</th><th>DATA</th><th>CLIENTE</th><th>TOTAL</th><th>SITUAÇÃO</th><th>DOCUMENTO</th></tr></thead>
        <tbody>{loading?<tr><td colSpan={6}>Carregando vendas…</td></tr>:!rows.length?<tr><td colSpan={6}>Nenhuma venda encontrada.</td></tr>:
          rows.map(row=><tr key={row.id} className={row.cancelled_at?"void-row":""} onClick={()=>open(row)}>
            <td><button className="text-button" aria-label={"Ver venda "+row.sale_number}>#{row.sale_number}</button></td>
            <td>{date(row.created_at)}</td><td>{row.customer_name||"Consumidor não identificado"}</td><td>{money(row.total_amount)}</td>
            <td>{row.cancelled_at?<span className="history-void">Cancelada</span>:paymentLabel(row.payment_status)}</td>
            <td>{row.sale_type==="pdv"?"Cupom avulso":row.cancelled_at?"NFC-e":"NFC-e · "+fiscalLabel(row.nfce_status)}</td>
          </tr>)}</tbody></table></div>
      <div className="history-nav"><button className="button secondary" disabled={!page||loading} onClick={()=>setPage(page-1)}>Anterior</button>
        <span>Página {page+1} de {Math.max(1,Math.ceil(count/size))}</span>
        <button className="button secondary" disabled={(page+1)*size>=count||loading} onClick={()=>setPage(page+1)}>Próxima</button></div>
    </>:<div className="history-details">
      <div className="history-summary"><div>Cliente<strong>{selected.customer_name||"Consumidor não identificado"}</strong></div>
        <div>Total<strong>{money(selected.total_amount)}</strong></div>
        <div>Situação<strong>{selected.cancelled_at?"Cancelada":paymentLabel(selected.payment_status)}</strong></div></div>
      {selected.cancelled_at && <div className="history-void">Cancelada em {date(selected.cancelled_at)} {details?.actor && "por "+details.actor} {details?.requester && "· Solicitada por "+details.requester} · Estorno interno de {money(selected.reversed_amount??0)} · {selected.cancellation_reason}</div>}
      {!details ? !error && <p>Carregando detalhes…</p>:<>
        <div className="table-wrap"><table><thead><tr><th>PRODUTO</th><th>SKU</th><th>QTD.</th><th>UNITÁRIO</th><th>SUBTOTAL</th></tr></thead>
          <tbody>{details.items.map(i=><tr key={i.id}><td>{i.product_name}</td><td>{i.sku}</td><td>{i.quantity}</td><td>{money(i.unit_price)}</td><td>{money(i.line_total)}</td></tr>)}</tbody></table></div>
        <h3>Pagamento</h3>
        {details.payments.map(p=><div key={p.id}>{methods[p.payment_method]??p.payment_method} · {p.installment_count}x · {money(p.amount)}</div>)}
        {!selected.cancelled_at && <div className="history-actions">
          <button className="button secondary" disabled={saving} onClick={()=>void printSale(selected)}>Imprimir 80 mm</button>
          {canCancel && <button className="button danger" disabled={saving} onClick={()=>void prepare()}>{delegated?"Solicitar cancelamento":"Cancelar venda"}</button>}
        </div>}
        <dialog ref={dialog} className="checkout-document" aria-labelledby="cancel-title"
          onCancel={e=>{if(saving)e.preventDefault();}} onClose={()=>setPreview(null)}>
          {preview && <form className="history-confirm" onSubmit={cancel}>
            <h2 id="cancel-title">Cancelar venda #{selected.sale_number}?</h2>
            <p>{selected.customer_name||"Consumidor não identificado"} · Total {money(selected.total_amount)}</p>
            <div className="document-note">
              <p>Estorno de recebimentos no financeiro <strong>{money(preview.received)}</strong></p>
              <p>Saldo que sairá de Contas a receber <strong>{money(preview.outstanding)}</strong></p>
            </div>
            <p>Todos os produtos voltarão ao estoque. A devolução de dinheiro ao cliente e o cancelamento de boletos no banco ou de documentos na SEFAZ devem ser tratados separadamente.</p>
            <label>Motivo do cancelamento<textarea required maxLength={500} value={reason} onChange={e=>setReason(e.target.value)} disabled={saving}/></label>
            {delegated && preview.admins && preview.admins.length>1 && <label>Administrador responsável
              <select name="admin" required defaultValue="" disabled={saving}>
                <option value="">Selecione o administrador</option>
                {preview.admins.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}
              </select></label>}
            <label>{delegated?"Senha do administrador":"Sua senha de gerente ou administrador"}
              <input type="password" name="password" autoComplete={delegated?"off":"current-password"} required disabled={saving}/>
            </label>
            {dialogError && <p role="alert" className="alert error">{dialogError}</p>}
            <div className="history-actions"><button className="button secondary" type="button" disabled={saving} onClick={()=>dialog.current?.close()}>Não, voltar</button>
              <button className="button danger" disabled={saving||!reason.trim()}>{saving?"Cancelando…":"Sim, cancelar venda"}</button></div>
          </form>}
        </dialog>
      </>}
    </div>}
  </section>;
}
