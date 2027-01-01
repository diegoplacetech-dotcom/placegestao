import { useCallback, useEffect, useState, type FormEvent } from "react";
import "./finance-banks.css";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll } from "./customer-history";
import { formatTaxId, isValidCnpj, isValidCpf, normalizeTaxId } from "./customer-document";

const blank = {
  name:"", bank_name:"Sicoob", bank_code:"756", ispb:"", agency:"", agency_digit:"", service_point:"",
  account_number:"", account_digit:"", account_type:"checking", holder_name:"", holder_document:"",
  billing_contract:"", billing_modality:"", wallet:"", document_kind:"", api_environment:"sandbox",
};
type Fields = typeof blank;
type Bank = Fields & {id:string;revision:number;is_active:boolean};
type Company = {id:string;legal_name:string;cnpj:string};
const columns = ["id","revision","is_active",...Object.keys(blank)].join(",");
const newBank = ():Bank=>({...blank,id:crypto.randomUUID(),revision:-1,is_active:true});
const bankTypes = {checking:"Corrente",savings:"Poupança",payment:"Pagamento"};

export function FinanceBanks({admin,supabase,disabled,reload,setBusy}:{
  admin:boolean;
  supabase:SupabaseClient; disabled:boolean; reload:()=>Promise<boolean>; setBusy:(state:boolean)=>void;
}) {
  const [rows,setRows]=useState<Bank[]>([]);
  const [companies,setCompanies]=useState<Company[]>([]);
  const [bank,setBank]=useState<Bank|null>(null);
  const [kind,setKind]=useState<"individual"|"company">("company");
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [loading,setLoading]=useState(true);
  const load=useCallback(async()=>{
    setLoading(true);
    try {
      const [accounts,establishments]=await Promise.all([
        fetchAll<Bank>((a,b)=>supabase.from("finance_bank_accounts").select(columns).order("name").order("id").range(a,b).overrideTypes<Bank[],{merge:false}>()),
        fetchAll<Company>((a,b)=>supabase.from("company_establishments").select("id,legal_name,cnpj").order("id").range(a,b)),
      ]);
      setRows(accounts);setCompanies(establishments);
    } catch {setError("Não foi possível carregar o cadastro bancário. Atualize a lista.");}
    finally {setLoading(false);}
  },[supabase]);
  useEffect(()=>{void load();},[load]);
  const [result,setResult]=useState("");
  async function testConnection(row:Bank) {
    setBusy(true);setResult("Testando conexão…");setNotice("");setError("");
    try {
      const {data:{session}}=await supabase.auth.getSession();
      if(!session) throw new Error();
      const response=await fetch("/api/sicoob",{
        method:"POST", headers:{Authorization:"Bearer "+session.access_token,"Content-Type":"application/json"},
        body:JSON.stringify({id:row.id,revision:row.revision,environment:row.api_environment}),
        signal:AbortSignal.timeout(15000),redirect:"error",
      });
      const data=await response.json();
      setResult(row.name+" · "+data.message);
    } catch {setResult("Teste indisponível. Confira sua sessão e a configuração do servidor.");}
    finally {setBusy(false);}
  }
  function start(row?:Bank) {
    setResult("");
    setNotice("");setError("");
    const next=newBank();
    if(row){
      next.id=row.id;next.revision=row.revision;next.is_active=row.is_active;
      for(const key of Object.keys(blank) as (keyof Fields)[]) next[key]=row[key]??"";
      if(!next.account_type) next.account_type="checking";
    }
    setKind(next.holder_document.length===11?"individual":"company");
    setBank(next);
  }
  function change(patch:Partial<Bank>) {
    if (patch.bank_code==="756") patch.bank_name="Sicoob";
    setBank(current=>current && {...current,...patch});setError("");
  }
  function input(key:keyof Fields,label:string,max:number,pattern?:string,required=false,placeholder="") {
    return <label>{label}{required?" *":""}<input name={key} required={required} maxLength={max}
      value={bank?.[key]??""} placeholder={placeholder} pattern={pattern}
      inputMode={pattern?.startsWith("[0-9]")?"numeric":"text"}
      onChange={e=>change({[key]:pattern?e.target.value.toUpperCase():e.target.value})} /></label>;
  }
  async function save(event:FormEvent) {
    event.preventDefault();
    if(!bank || disabled) return;
    const {id,revision,is_active,...fields}=bank;
    const doc=normalizeTaxId(fields.holder_document,kind);
    if(!(kind==="company"?isValidCnpj(doc):isValidCpf(doc))){
      setError("Confira o CPF ou CNPJ do titular.");return;
    }
    if(!fields.name.trim() || !fields.bank_name.trim() || !fields.holder_name.trim()){
      setError("Informe o nome da conta, do banco e do titular.");return;
    }
    const values=Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,v.trim()||null]));
    setBusy(true);setError("");setNotice("");
    try{
      const {data,error:issue}=await supabase.rpc("finance_save_bank_profile",{
        p_id:id,p_revision:revision,p_data:{...values,is_active,holder_document:doc},
      });
      if(issue || data!==id){
        setError(issue?.code==="P0001"?issue.message:"Não foi possível confirmar a gravação. Atualize a lista antes de tentar novamente.");
        return;
      }
      setBank(null);
      setNotice("Conta salva. A integração bancária continua desconectada.");
      await Promise.all([load(),reload()]);
    } catch {setError("Falha de conexão. Confira a lista antes de repetir o cadastro.");}
    finally {setBusy(false);}
  }

  return <section className="panel nfe-form sales-payment-form bank-profile">
    <div className="form-section-heading"><h2>{bank ? bank.revision<0?"Nova conta bancária":"Editar conta bancária":"Contas bancárias"}</h2>
      {!bank && <div className="purchase-actions"><button className="text-button" disabled={disabled || loading} onClick={()=>{setError("");void load();}}>Atualizar</button>
        <button className="button primary" disabled={disabled || loading} onClick={()=>start()}>+ Nova conta bancária</button></div>}
    </div>
    {result && <p className="bank-info" role="status">{result}</p>}
    {notice && <div role="status" className="alert success">{notice}</div>}
    {loading && <p>Carregando contas…</p>}
    {!bank && !loading && (!rows.length ? <p>Nenhuma conta bancária cadastrada.</p> :
      <div className="table-wrap"><table><thead><tr><th>CONTA</th><th>BANCO</th><th>AGÊNCIA</th><th>FINAL DA CONTA</th><th>CADASTRO</th><th>SITUAÇÃO</th><th/></tr></thead>
        <tbody>{rows.map(row=><tr key={row.id}>
          <td>{row.name}</td><td>{row.bank_code ? row.bank_code+" · "+row.bank_name:"—"}</td>
          <td>{row.agency||"—"}</td><td>{row.account_number?"•••• "+row.account_number.slice(-4):"—"}</td>
          <td>{!row.bank_code?"Dados pendentes":row.billing_contract?"Com contrato":"Sem contrato"}</td>
          <td>{row.is_active?"Ativa":"Inativa"}</td>
          <td><button className="text-button" disabled={disabled} onClick={()=>start(row)}>{row.bank_code?"Editar":"Completar cadastro"}</button>
            {admin && row.is_active && row.bank_code==="756" &&
              <button className="text-button" disabled={disabled} onClick={()=>testConnection(row)}>
                {row.api_environment==="sandbox"?"Testar Sandbox":"Testar autenticação em produção"}
              </button>}
          </td>
        </tr>)}</tbody></table></div>)}
    {bank && <form onSubmit={save} autoComplete="off">
      <fieldset disabled={disabled} className="purchase-fields">
        <section className="form-section">
          <h3>Identificação da conta</h3>
          <span>Os campos com * são obrigatórios. Preserve os zeros à esquerda e separe os dígitos verificadores.</span>
          <div className="customer-grid">
            {input("name","Apelido no financeiro",120,undefined,true,"Ex. Sicoob · Matriz")}
            <label>Instituição<select value={bank.bank_code==="756"?"sicoob":"other"} onChange={e=>change({
              bank_code:e.target.value==="sicoob"?"756":"",bank_name:e.target.value==="sicoob"?"Sicoob":"",
              ispb:"",service_point:"",billing_contract:"",billing_modality:"",wallet:"",document_kind:"",api_environment:"sandbox",
            })}><option value="sicoob">756 · Sicoob</option><option value="other">Outro banco</option></select></label>
            {bank.bank_code!=="756" && <>
              {input("bank_name","Nome do banco",100,undefined,true)}
              {input("bank_code","Código do banco",3,"[0-9]{3}",true)}
            </>}
            {input("ispb","ISPB",8,"[0-9]{8}",false,"8 dígitos, se aplicável")}
            <label>Tipo de conta<select value={bank.account_type} onChange={e=>change({account_type:e.target.value})}>
              {Object.entries(bankTypes).map(([value,label])=><option key={value} value={value}>{label}</option>)}
            </select></label>
            {input("agency",bank.bank_code==="756"?"Cooperativa / agência":"Agência",12,"[0-9]+",true)}
            {input("agency_digit","Dígito da agência",2,"[0-9A-Z]+")}
            {input("account_number","Número da conta",24,"[0-9]+",true)}
            {input("account_digit","Dígito da conta",2,"[0-9A-Z]+")}
            {bank.bank_code==="756" && input("service_point","Posto de atendimento (PA)",8,"[0-9]+")}
          </div>
          <label className="purchase-review"><input type="checkbox" checked={bank.is_active} onChange={e=>change({is_active:e.target.checked})}/>Conta ativa para lançamentos e baixas</label>
        </section>
        <section className="form-section">
          <h3>Titular e beneficiário</h3>
          {companies.length>0 && <label>Preencher com dados da empresa<select value="" onChange={e=>{
            const company=companies.find(c=>c.id===e.target.value);
            if(company){setKind("company");change({holder_name:company.legal_name,holder_document:company.cnpj});}
          }}><option value="">Selecione um estabelecimento ou preencha manualmente</option>
            {companies.map(c=><option key={c.id} value={c.id}>{c.legal_name} · {formatTaxId(c.cnpj,"company")}</option>)}
          </select></label>}
          <div className="customer-grid">
            <label>Tipo de pessoa<select value={kind} onChange={e=>{setKind(e.target.value==="company"?"company":"individual");change({holder_document:""});}}>
              <option value="company">Pessoa jurídica</option><option value="individual">Pessoa física</option>
            </select></label>
            <label>{kind==="company"?"CNPJ":"CPF"} *<input required value={formatTaxId(bank.holder_document,kind)}
              onChange={e=>change({holder_document:normalizeTaxId(e.target.value,kind).slice(0,kind==="company"?14:11)})}/></label>
            {input("holder_name","Nome ou razão social",120,undefined,true)}
          </div>
        </section>
        <section className="form-section">
          <h3>Cobrança por boleto · API não conectada</h3>
          <span>Use os dados do contrato com o banco. Se ainda não tiver essas informações, complete esta seção depois.</span>
          <div className="customer-grid">
            {input("billing_contract",bank.bank_code==="756"?"Número do cliente / contrato de cobrança":"Convênio de cobrança",30,bank.bank_code==="756"?"[0-9]+":"[A-Z0-9.\\/\\-]+")}
            {input("billing_modality","Código da modalidade",6,"[0-9]+")}
            {input("wallet","Carteira",15,"[A-Z0-9.\\/\\-]+")}
            {input("document_kind","Espécie do documento",8,"[A-Z0-9]+",false,"Ex. DM ou DS")}
            <label>Ambiente previsto<select value={bank.api_environment} onChange={e=>change({api_environment:e.target.value})}>
              <option value="sandbox">Homologação</option><option value="production">Produção</option>
            </select></label>
          </div>
          <p className="bank-info">Salvar os dados não emite boletos nem ativa baixas automáticas. Não informe senhas, chaves, tokens ou certificados aqui.</p>
        </section>
        <div className="purchase-actions">
          <button className="button secondary" type="button" onClick={()=>{setBank(null);setError("");}}>Cancelar</button>
          <button className="button primary" type="submit">Salvar conta bancária</button>
        </div>
      </fieldset>
    </form>}
    {error && <div className="alert error" role="alert">{error}</div>}
  </section>;
}
