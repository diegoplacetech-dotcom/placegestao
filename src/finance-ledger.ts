import type { FinanceData, FinanceDirection, FinanceEntry } from "./finance-ui";

export type LedgerStatus = "all" | "open" | "overdue" | "today" | "future" | "paid" | "partial" | "cancelled";
export const initialFilters = {
  query:"", party:"", from:"", to:"", min:"", max:"", category:"", center:"", bank:"", source:"",
  status:"all" as LedgerStatus,
};
export type LedgerFilters = typeof initialFilters;
const normalize = (value:string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
const indexById = <T extends {id:string}>(rows:T[]) => new Map(rows.map(row=>[row.id,row]));
const cents = (value:number) => Math.round(Number(value)*100);

export function dueState(entry:FinanceEntry,today:string) {
  if(entry.cancelled_at) return "cancelled";
  if(cents(entry.amount)===cents(entry.settled_amount)) return "paid";
  return entry.due_date<today ? "overdue" : entry.due_date===today ? "today" : "future";
}

export function ledgerRows(data:FinanceData, direction:FinanceDirection, today:string) {
  const parties=indexById(direction==="payable"?data.suppliers:data.customers);
  const categories=indexById(data.categories);
  const receipts=indexById(data.receipts);
  const centers=indexById(data.centers);
  const allocations=new Map<string,string[]>();
  for(const a of data.allocations) {
    const list=allocations.get(a.entry_id)??[];
    list.push(a.cost_center_id);
    allocations.set(a.entry_id,list);
  }
  return data.entries.filter(e=>e.direction===direction).map(entry=>{
    const receipt=entry.source_type==="purchase"?receipts.get(entry.source_id??""):undefined;
    const partyId=direction==="payable"?entry.supplier_id??receipt?.supplier_id:entry.customer_id;
    const party=parties.get(partyId??"");
    const name=party?.name||receipt?.supplier_name||"";
    const document=party?.tax_id||receipt?.supplier_document||"";
    const category=categories.get(entry.category_id??"")?.name;
    const centerIds=allocations.get(entry.id)??[];
    const centerNames=centerIds.map(id=>centers.get(id)?.name).filter(Boolean).join(", ");
    const invoice=receipt ? "NF "+receipt.invoice_number+"/"+receipt.invoice_series : "";
    const fields=[entry.description,name,party?.trade_name,document,party?.phone,party?.email,
      receipt?.supplier_name,receipt?.supplier_document,invoice,entry.payment_method,entry.notes,category,centerNames];
    const text=fields.filter(Boolean).map(field=>normalize(String(field)).replace(/[.()\s\/-]/g,"")).join(" ");
    const state=dueState(entry,today);
    const balance=entry.cancelled_at?0:cents(entry.amount)-cents(entry.settled_amount);
    return {entry,partyId,name,document,category,centerIds,centerNames,invoice,state,balance,
      partial:balance>0 && cents(entry.settled_amount)>0,
      text};
  });
}

export type LedgerRow = ReturnType<typeof ledgerRows>[number];
export function matchesStatus(row:LedgerRow,status:LedgerStatus) {
  if(status==="all") return !(row.state==="cancelled" && ["sale_payment","sale_receivable"].includes(row.entry.source_type));
  if(status==="open") return row.balance>0;
  if(status==="partial") return row.partial;
  return row.state===status;
}

export function filterLedger(rows:LedgerRow[],filters:LedgerFilters) {
  const terms=normalize(filters.query.trim()).split(/\s+/).map(t=>t.replace(/[.()\/-]/g,""));
  const min=filters.min?cents(Number(filters.min)):0;
  const max=filters.max?cents(Number(filters.max)):Infinity;
  return rows.filter(({entry,partyId,centerIds,text})=>
    (!filters.from || entry.due_date>=filters.from) && (!filters.to || entry.due_date<=filters.to)
    && cents(entry.amount)>=min && cents(entry.amount)<=max
    && (!filters.party || partyId===filters.party)
    && (!filters.category || (filters.category==="none"?!entry.category_id:entry.category_id===filters.category))
    && (!filters.center || (filters.center==="none"?!centerIds.length:centerIds.includes(filters.center)))
    && (!filters.bank || entry.bank_account_id===filters.bank)
    && (!filters.source || entry.source_type===filters.source)
    && terms.every(term=>text.includes(term)));
}
