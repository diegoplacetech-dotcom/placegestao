import { FormEvent, useState } from "react";
import { FinanceData, FinanceDirection, FinanceNamed, FinanceRpc } from "./finance-ui";

type Kind = "category" | "bank_account" | "cost_center";

export function FinanceDictionaries({ data, busy, run }: { data: FinanceData; busy: boolean; run: FinanceRpc }) {
  const [kind, setKind] = useState<Kind>("category");
  const [id, setId] = useState<string>(() => crypto.randomUUID());
  const [name, setName] = useState("");
  const [direction, setDirection] = useState<FinanceDirection>("payable");
  const [active, setActive] = useState(true);
  const [editing, setEditing] = useState(false);
  const rows = kind === "category" ? data.categories : kind === "bank_account" ? data.accounts : data.centers;

  function reset() { setId(crypto.randomUUID()); setName(""); setActive(true); setEditing(false); }
  function select(item: FinanceNamed, itemDirection?: FinanceDirection) {
    setId(item.id); setName(item.name); setActive(item.is_active); setEditing(true);
    if (itemDirection) setDirection(itemDirection);
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (await run("finance_save_dictionary", {
      p_kind: kind, p_id: id, p_name: name.trim(), p_direction: kind === "category" ? direction : null, p_active: active,
    })) reset();
  }

  return <section className="panel nfe-form sales-payment-form">
    <h2>Cadastros financeiros</h2>
    <div className="customer-grid"><label>Cadastro<select value={kind} onChange={(event) => { setKind(event.target.value as Kind); reset(); }}>
      <option value="category">Categorias</option><option value="bank_account">Contas bancárias</option><option value="cost_center">Centros de custo</option>
    </select></label></div>
    <form className="form-section" onSubmit={(event) => void save(event)}>
      <h3>{editing ? "Editar cadastro" : "Novo cadastro"}</h3>
      <div className="customer-grid"><label>Nome<input required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} /></label>
        {kind === "category" && <label>Tipo<select value={direction} disabled={editing} onChange={(event) => setDirection(event.target.value as FinanceDirection)}><option value="payable">A pagar</option><option value="receivable">A receber</option></select></label>}
      </div>
      <label className="purchase-review"><input type="checkbox" checked={active} onChange={(event) => setActive(event.target.checked)} /> Cadastro ativo</label>
      <div className="purchase-actions"><button className="button primary" disabled={busy}>Salvar</button>{editing && <button className="button secondary" type="button" onClick={reset}>Novo</button>}</div>
    </form>
    <div className="table-wrap"><table><thead><tr><th>NOME</th>{kind === "category" && <th>TIPO</th>}<th>SITUAÇÃO</th><th /></tr></thead><tbody>
      {rows.map((item) => <tr key={item.id}><td>{item.name}</td>{kind === "category" && <td>{"direction" in item && item.direction === "payable" ? "A pagar" : "A receber"}</td>}<td>{item.is_active ? "Ativo" : "Inativo"}</td>
        <td><button className="text-button" type="button" onClick={() => select(item, data.categories.find((category) => category.id === item.id)?.direction)}>Editar</button></td></tr>)}
    </tbody></table></div>
  </section>;
}
