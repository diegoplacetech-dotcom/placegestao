import { FormEvent, useState } from "react";
import { FinanceData, FinanceDirection, FinanceNamed, FinanceRpc } from "./finance-ui";

type Kind = "category" | "bank_account" | "cost_center";

const titles = {category:"Plano de contas",bank_account:"Contas bancárias",cost_center:"Centros de custo"};
const codes = /^(\d+(?:\.\d+)*) — (.+)$/;
export function FinanceDictionaries({ kind, data, busy, run }: {kind:Kind; data: FinanceData; busy: boolean; run: FinanceRpc }) {
  const [code,setCode]=useState("");
  const [issue,setIssue]=useState("");
  const [id, setId] = useState<string>(() => crypto.randomUUID());
  const [name, setName] = useState("");
  const [direction, setDirection] = useState<FinanceDirection>("payable");
  const [active, setActive] = useState(true);
  const [editing, setEditing] = useState(false);
  const rows = [...(kind === "category" ? data.categories : kind === "bank_account" ? data.accounts : data.centers)].sort((a,b)=>a.name.localeCompare(b.name,"pt-BR",{numeric:true}));

  function reset() { setIssue(""); setCode(""); setId(crypto.randomUUID()); setName(""); setActive(true); setEditing(false); }
  function select(item: FinanceNamed, itemDirection?: FinanceDirection) {
    const parsed=kind==="category"?codes.exec(item.name):null;
    setIssue(""); setCode(parsed?.[1]??"");
    setId(item.id); setName(parsed?.[2]??item.name); setActive(item.is_active); setEditing(true);
    if (itemDirection) setDirection(itemDirection);
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fullName=code ? code+" — "+name.trim() : name.trim();
    if(!name.trim() || fullName.length>120) {setIssue("Informe o nome. Código e nome juntos podem ter até 120 caracteres.");return;}
    if(code && data.categories.some(c=>c.id!==id && c.direction===direction && codes.exec(c.name)?.[1]===code)){
      setIssue("Este código já está em uso nesse tipo de conta.");return;
    }
    setIssue("");
    if (await run("finance_save_dictionary", {
      p_kind: kind, p_id: id, p_name: fullName, p_direction: kind === "category" ? direction : null, p_active: active,
    })) reset();
  }

  return <section className="panel nfe-form sales-payment-form">
    <h2>{titles[kind]}</h2>
    {kind==="category" && <p>Organize receitas e despesas por código e nome. As categorias existentes continuam disponíveis nos lançamentos.</p>}
    {kind==="cost_center" && <p>Cadastre áreas como Oficina e Loja. Para dividir uma despesa, abra Detalhes em Contas a pagar e informe o percentual de cada centro.</p>}
    {issue && <div className="alert error" role="alert">{issue}</div>}
    <form className="form-section" onSubmit={(event) => void save(event)}>
      <h3>{editing ? "Editar cadastro" : "Novo cadastro"}</h3>
      <div className="customer-grid">
        {kind==="category" && <label>Código da conta<input value={code} onChange={e=>setCode(e.target.value)} maxLength={25} pattern="[0-9]+([.][0-9]+)*" placeholder="Ex. 2.01.03" /></label>}
        <label>Nome<input required maxLength={120} value={name} placeholder={kind==="category"?"Ex. Manutenção de equipamentos":""} onChange={(event) => setName(event.target.value)} /></label>
        {kind === "category" && <label>Tipo<select value={direction} disabled={editing} onChange={(event) => setDirection(event.target.value as FinanceDirection)}><option value="payable">Despesa · a pagar</option><option value="receivable">Receita · a receber</option></select></label>}
      </div>
      <label className="purchase-review"><input type="checkbox" checked={active} onChange={(event) => setActive(event.target.checked)} /> Cadastro ativo</label>
      <div className="purchase-actions"><button className="button primary" disabled={busy}>Salvar</button>{editing && <button className="button secondary" type="button" onClick={reset}>Novo</button>}</div>
    </form>
    <div className="table-wrap"><table><thead><tr><th>NOME</th>{kind === "category" && <th>TIPO</th>}<th>SITUAÇÃO</th><th /></tr></thead><tbody>
      {rows.map((item) => <tr key={item.id}><td>{item.name}</td>{kind === "category" && <td>{"direction" in item && item.direction === "payable" ? "Despesa" : "Receita"}</td>}<td>{item.is_active ? "Ativo" : "Inativo"}</td>
        <td><button className="text-button" type="button" onClick={() => select(item, data.categories.find((category) => category.id === item.id)?.direction)}>Editar</button></td></tr>)}
    </tbody></table></div>
  </section>;
}
