import { useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import "./admin-logs.css";

type Change = {before?:unknown; after?:unknown; hidden?:boolean};
type Event = {
  id:number; occurred_at:string; actor:string|null; actor_name:string|null; module:string;
  resource:string; record_id:string|null; reference:string; action:string; legacy:boolean;
  changes:Record<string,Change>;
};
type Result = {total:number; rows:Event[];authors:{name:string;id:string}[]};
const modules=["Clientes","Fornecedores","Estoque","Serviços","Ordens de serviço","Compras","Financeiro","Vendas","NF-e","Equipe","Configurações","Sistema"];
const actions:Record<string,string>={INSERT:"Inclusão",UPDATE:"Alteração",DELETE:"Exclusão",CANCEL:"Cancelamento",REVERSE:"Estorno",SETTLE:"Baixa",EVENT:"Evento"};
const resources:Record<string,string>={
  accounts_receivable:"Parcela a receber",cell_phone_brands:"Marca",company_establishments:"Empresa",company_logo:"Logotipo",
  customers:"Cliente",finance_adjustments:"Ajuste",finance_allocation_history:"Histórico de rateio",finance_allocations:"Rateio",
  finance_attachments:"Anexo",finance_bank_accounts:"Conta bancária",finance_categories:"Plano de contas",finance_cost_centers:"Centro de custo",
  finance_entries:"Título",finance_entry_edits:"Edição de título",finance_reversals:"Estorno",finance_series:"Série",
  finance_series_adjustments:"Ajuste de série",finance_series_edits:"Edição de série",finance_settlements:"Recebimento ou pagamento",
  nfe_drafts:"Rascunho",products:"Produto",profiles:"Perfil",purchase_manual_requests:"Entrada avulsa",
  purchase_receipt_items:"Item de compra",purchase_receipts:"Compra",sale_items:"Item vendido",sale_payments:"Pagamento da venda",
  sales:"Venda",services:"Serviço",supplier_credit_moves:"Crédito de fornecedor",supplier_credit_proofs:"Comprovante",
  supplier_returns:"Devolução",suppliers:"Fornecedor",team_user_setups:"Cadastro de usuário",user_data_permissions:"Permissão de dados",
  user_module_permissions:"Permissão de módulo",work_order_attachments:"Anexo da OS",work_order_device_access:"Acesso ao aparelho",
  work_order_events:"Evento da OS",work_order_items:"Item da OS",work_order_part_receipts:"Recebimento de peça",work_order_parts:"Peça",
  work_order_payments:"Pagamento da OS",work_order_settings:"Configurações da OS",work_orders:"Ordem de serviço"
};
const fields:Record<string,string>={
  unit:"Unidade",tax_unit:"Unidade tributável",category:"Categoria",barcode:"Código de barras",image_path:"Imagem do produto",
  catalog_images:"Imagens do catálogo",catalog_sizes:"Capacidades",catalog_colors:"Cores",return_reserved:"Reservado para devolução",
  tax_conversion_factor:"Fator de conversão",icms_origin:"Origem do ICMS",ncm:"NCM",cest:"CEST",icms_csosn:"CSOSN",
  icms_cst:"CST do ICMS",ipi_cst:"CST do IPI",pis_cst:"CST do PIS",cofins_cst:"CST da COFINS",ibs_cbs_cst:"CST do IBS/CBS",
  cclasstrib:"Classificação tributária",basis_points:"Rateio em pontos-base",cost_center_id:"Centro de custo",category_id:"Plano de contas",
  service_id:"Serviço",received_quantity:"Quantidade recebida",first_due_date:"Primeiro vencimento",installments:"Parcelas",
  stock_applied:"Estoque movimentado",stock_added:"Estoque adicionado",warranty_months:"Garantia em meses",frequency:"Frequência",
  access_level:"Nível de acesso",can_view:"Visualização",module_key:"Módulo",data_key:"Permissão de dados",estimate_status:"Orçamento",
  name:"Nome",role:"Perfil",full_name:"Nome completo",stock:"Estoque",min_stock:"Estoque mínimo",quantity:"Quantidade",
  amount:"Valor",total_amount:"Total",sale_price:"Preço de venda",cost_price:"Custo",unit_price:"Preço unitário",
  unit_cost:"Custo unitário",line_total:"Subtotal",discount_amount:"Desconto",original_amount:"Valor original",
  settled_amount:"Valor recebido ou pago",reversed_amount:"Valor estornado",received_amount:"Valor recebido",
  previous_amount:"Valor anterior",new_amount:"Novo valor",price:"Preço",status:"Situação",payment_status:"Pagamento",
  financial_status:"Situação financeira",delivery_status:"Entrega",nfce_status:"Situação da NFC-e",payment_method:"Forma de pagamento",
  method:"Forma de pagamento",due_date:"Vencimento",due_at:"Prazo",settled_on:"Data da baixa",paid_at:"Pagamento em",
  cancelled_at:"Cancelamento em",cancelled_by:"Cancelado por",cancellation_requested_by:"Solicitado por",cancellation_reason:"Motivo do cancelamento",
  customer_id:"Cliente",customer_name:"Nome do cliente",customer_type:"Tipo de cliente",supplier_id:"Fornecedor",
  technician_id:"Técnico",phone:"Telefone",customer_phone:"Telefone do cliente",email:"E-mail",tax_id:"CPF ou CNPJ",
  street:"Endereço",postal_code:"CEP",number:"Número",complement:"Complemento",city:"Cidade",state:"Estado",neighborhood:"Bairro",
  trade_name:"Nome fantasia",is_active:"Ativo",sku:"SKU",model:"Modelo",color:"Cor",brand:"Marca",description:"Descrição",
  notes:"Observações",event_type:"Evento",priority:"Prioridade",catalog_visible:"Visível no catálogo",catalog_variants:"Variações do catálogo",
  catalog_pix:"Preço no Pix",catalog_installments:"Parcelas no catálogo",image:"Imagem",secret:"Acesso ao aparelho",ciphertext:"Acesso protegido",
  due_anchor_date:"Data base",product_id:"Produto",os_number:"Número da OS",sale_number:"Número da venda",invoice_number:"Número da nota",
  sale_type:"Tipo de venda",direction:"Direção",competence:"Competência",installment_number:"Parcela",installment_count:"Parcelas",
  source_type:"Origem",updated_at:"Atualizado em",operation:"Operação",allow_missing_photos:"Permitir avanço sem fotos"
};
const values:Record<string,string>={paid:"Pago",partial:"Parcial",pending:"Pendente",cancelled:"Cancelado",cash:"Dinheiro",pix:"Pix",
  credit_card:"Cartão de crédito",debit_card:"Cartão de débito",store_credit:"Fiado",boleto:"Boleto",receivable:"A receber",
  payable:"A pagar",pdv:"PDV",nfce:"NFC-e",admin:"Administrador",manager:"Gerente",sales:"Vendedor",finance:"Financeiro",
  technician:"Técnico",attendant:"Atendente",staff:"Equipe",not_requested:"Não solicitada",awaiting_provider:"Aguardando integração"};
const dateTime=new Intl.DateTimeFormat("pt-BR",{timeZone:"America/Sao_Paulo",dateStyle:"short",timeStyle:"medium"});
const currency=new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"});
function display(k:string,v:unknown,authors:Result["authors"]){
  if(v==null) return "—";
  if(typeof v==="boolean") return v?"Sim":"Não";
  if(typeof v==="number" && /amount|price|cost$|line_total|catalog_pix/.test(k)) return currency.format(v);
  if(typeof v==="string"){
    if(["technician_id","cancelled_by","cancellation_requested_by"].includes(k)) return authors.find(u=>u.id===v)?.name??v;
    if(/^\d{4}-\d\d-\d\d$/.test(v)) return v.split("-").reverse().join("/");
    if(k.endsWith("_at") && !isNaN(Date.parse(v))) return dateTime.format(new Date(v));
    if(["role","status","payment_method","method","direction","sale_type","payment_status","nfce_status"].includes(k))
      return Object.prototype.hasOwnProperty.call(values,v)?values[v]:v;
  }
  return String(v);
}
const initial={module:"",author:"",action:"",search:"",from:"",until:""};
export function AdminLogs({client}:{client:SupabaseClient}){
  const [filters,set]=useState(initial);
  const [page,go]=useState(0);
  const [version,refresh]=useState(0);
  const [busy,loading]=useState(true);
  const [result,show]=useState<Result|null>(null);
  const [error,fail]=useState("");
  function change(k:keyof typeof initial,v:string){go(0);set(f=>({...f,[k]:v}));}
  useEffect(()=>{
    let active=true;
    loading(true);fail("");
    const timer=setTimeout(async()=>{
      try{
        if(filters.from && filters.until && filters.from>filters.until){
          fail("A data inicial deve ser anterior ou igual à final.");return;
        }
        const {data,error}=await client.rpc("admin_activity_log",{p_module:filters.module,p_action:filters.action,p_author:filters.author,
          p_from:filters.from||null,p_until:filters.until||null,p_search:filters.search.trim(),p_page:page});
        if(!active) return;
        if(error || !data){show(null);fail(error?.code==="42501"?"Acesso restrito aos administradores.":"Não foi possível carregar os registros. Tente atualizar.");return;}
        show(data);
      }catch{if(active){show(null);fail("Não foi possível consultar os logs.");}}
      finally{if(active)loading(false);}
    },filters.search?280:0);
    return ()=>{active=false;clearTimeout(timer);};
  },[client,filters,page,version]);
  const pages=Math.max(1,Math.ceil((result?.total??0)/25));
  return <section className="panel activity">
    <div className="panel-heading"><div><h2>Histórico de alterações</h2><p>Horário de Brasília · Selecione um registro para comparar os valores.</p></div>
      <button className="button secondary" disabled={busy} onClick={()=>{go(0);refresh(v=>v+1);}}>Atualizar</button></div>
    <div className="sales-payment-form activity-filters">
      <label>Módulo<select value={filters.module} onChange={e=>change("module",e.target.value)}><option value="">Todos os módulos</option>
        {modules.map(m=><option key={m}>{m}</option>)}</select></label>
      <label>Usuário<select value={filters.author} onChange={e=>change("author",e.target.value)}><option value="">Todos os usuários</option>
        <option value="system">Sistema / sem identificação</option>
        {result?.authors.map(u=><option key={u.id} value={u.id}>{u.name}</option>)}</select></label>
      <label>Ação<select value={filters.action} onChange={e=>change("action",e.target.value)}><option value="">Todas as ações</option>
        {Object.entries(actions).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
      <label>De<input type="date" value={filters.from} onChange={e=>change("from",e.target.value)}/></label>
      <label>Até<input type="date" value={filters.until} onChange={e=>change("until",e.target.value)}/></label>
      <label className="activity-search">Buscar registro<input type="search" maxLength={100} placeholder="Venda #, OS #, produto, usuário ou ID" value={filters.search} onChange={e=>change("search",e.target.value)}/></label>
      <button className="text-button" onClick={()=>{set(initial);go(0);}}>Limpar filtros</button>
    </div>
    {busy?<p className="activity-info" role="status">Consultando registros…</p>:error?<p className="alert error" role="alert">{error}</p>:result && <>
      <div className="activity-info"><strong>{result.total} {result.total===1?"registro":"registros"}</strong>
        <span>Dados sensíveis ficam ocultos. Registros anteriores à ativação são parciais.</span></div>
      {result.rows.length===0?<p className="activity-info">Nenhuma alteração encontrada com esses filtros.</p>:
        <><div className="activity-line activity-title"><span>Data e hora</span><span>Módulo</span><span>Ação</span><span>Registro</span><span>Usuário</span></div>
        {result.rows.map(row=><details key={row.id}>
          <summary className="activity-line">
            <time dateTime={row.occurred_at}>{dateTime.format(new Date(row.occurred_at))}</time>
            <strong>{row.module}</strong><span className={"activity-kind k-"+row.action}>{actions[row.action]??row.action}</span>
            <span>{resources[row.resource]??row.resource}<small>{row.reference}</small></span>
            <span>{row.actor_name||row.actor?.slice(0,8)||"Sistema / sem identificação"}</span>
          </summary>
          <div className="activity-detail">
            <p>Registro {row.record_id??"sem ID"} {row.actor && " · Usuário "+row.actor} {row.legacy && " · Histórico anterior à ativação"}</p>
            <div className="activity-change"><strong>Campo</strong><strong>Antes</strong><strong>Depois</strong></div>
            {Object.entries(row.changes).map(([k,c])=><div className="activity-change" key={k}><strong>{fields[k]??k.replace(/_/g," ")}</strong>
              {c.hidden?<em>Conteúdo protegido</em>:<><span>{display(k,c.before,result.authors)}</span><span>{display(k,c.after,result.authors)}</span></>}
            </div>)}
            {!Object.keys(row.changes).length && <p>Alteração técnica sem valores disponíveis para exibição.</p>}
          </div>
        </details>)}</>}
      <div className="activity-pages"><button className="button secondary" disabled={page===0} onClick={()=>go(page-1)}>Anterior</button>
        <span>Página {page+1} de {pages}</span><button className="button secondary" disabled={page+1>=pages} onClick={()=>go(page+1)}>Próxima</button></div>
    </>}
  </section>;
}
