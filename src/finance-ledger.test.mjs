import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("./finance-ledger.ts",import.meta.url),"utf8");
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2020}}).outputText;
const {ledgerRows,filterLedger,initialFilters,matchesStatus}=await import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`);
const base={id:"p",description:"Peças",due_date:"2026-12-31",amount:123.45,settled_amount:23.44,
  source_type:"purchase",source_id:"nf",direction:"payable",category_id:"cat",bank_account_id:"b"};
const data={
  customers:[{id:"c",name:"João Lima",phone:"(11) 99876-1234",email:"loja@exemplo.com"}],
  suppliers:[{id:"s",name:"Distribuidora",trade_name:"Solução",tax_id:"12345678000190"}],
  receipts:[{id:"nf",supplier_id:"s",supplier_name:"Distribuidora",invoice_number:"456",invoice_series:"2"}],
  centers:[{id:"cc",name:"Oficina"}],allocations:[{entry_id:"p",cost_center_id:"cc"}],
  categories:[{id:"cat",name:"2.01 — Manutenção"}],
  entries:[base,{...base,id:"today",due_date:"2027-01-01"},{...base,id:"later",due_date:"2027-01-02",settled_amount:0},
    {...base,id:"paid",settled_amount:123.45},{...base,id:"cancelled",cancelled_at:"2027-01-01"},
    {...base,id:"r",source_type:"manual",direction:"receivable",customer_id:"c"}]
};
const pay=ledgerRows(data,"payable","2027-01-01");
const receive=ledgerRows(data,"receivable","2027-01-01");
test("cancelled PDV receivables stay in the cancellation history only",()=>{
  const row={...pay.at(-1),entry:{...pay.at(-1).entry,source_type:"sale_receivable"}};
  assert.equal(matchesStatus(row,"all"),false);
  assert.equal(matchesStatus(row,"open"),false);
  assert.equal(matchesStatus(row,"cancelled"),true);
});
test("separates sides and only counts overdue balances, including partial amounts",()=>{
  assert.equal(pay.length,5);
  assert.deepEqual(receive.map(r=>r.entry.id),["r"]);
  assert.deepEqual(pay.map(r=>r.state),["overdue","today","future","paid","cancelled"]);
  assert.deepEqual(pay.filter(r=>matchesStatus(r,"overdue")).map(r=>r.balance),[10001]);
  assert.equal(pay.filter(r=>matchesStatus(r,"partial")).length,2);
  assert.equal(pay.filter(r=>matchesStatus(r,"open")).length,3);
  assert.equal(pay.at(-1).balance,0);
});
test("combines dates, amounts, supplier, receipt, plan, cost center, source and bank",()=>{
  const filters={...initialFilters,query:"solucao 12.345.678/0001-90 pecas 456/2",party:"s",category:"cat",center:"cc",bank:"b",
    source:"purchase",min:"123.45",max:"123.45",from:"2026-12-31",to:"2026-12-31"};
  assert.deepEqual(filterLedger(pay,filters).map(r=>r.entry.id),["p"]);
  assert.deepEqual(filterLedger(pay,{...filters,center:"none"}).map(r=>r.entry.id),["paid","cancelled"]);
  for(const exclusion of [{from:"2027-01-01"},{min:"124"},{party:"c"},{category:"none"}])
    assert.equal(filterLedger(pay,{...filters,...exclusion}).length,0);
});
test("finds customers by name, unformatted phone or email",()=>{
  for(const query of ["joao lima","11998761234","loja@exemplo.com"])
    assert.equal(filterLedger(receive,{...initialFilters,query}).length,1);
});
