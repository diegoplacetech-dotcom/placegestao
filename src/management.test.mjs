import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import ts from "typescript";
const src=await readFile(new URL("./management-metrics.ts",import.meta.url),"utf8");
const js=ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2020}}).outputText;
const {month,summary}=await import("data:text/javascript;base64,"+Buffer.from(js).toString("base64"));
const row=(kind,amount,planned=0)=>({kind,amount,planned});
test("Faturamento, competência, caixa e custo recorrente não se confundem",()=>{
 const r=summary([row("os",12000),row("pdv",36000),row("goods",25000),row("variable",3000),
 row("fixed",15950,15950),row("recurring",650,600),row("in",39000),row("out",28000),row("receivable",9000)]);
 assert.equal(r.revenue,48000);assert.equal(r.cash,11000);assert.equal(r.profit,3400);
 assert.equal(r.target,39840);assert.equal(r.planned,16550);assert.equal(r.costs,16600);
});
test("Dados incompletos ou margem negativa não produzem meta fictícia",()=>{
 for(const extra of [{...row("goods",0),missing:1},row("unknown",10),row("variable",130)]){
 const r=summary([row("fixed",20),row("os",100),extra]);
 assert.equal(r.target,null);
 }
 assert.equal(summary([]).coverage,null);
});
test("Períodos respeitam virada de ano e fevereiro bissexto",()=>{
 assert.deepEqual(month("2027-01-02",-1),["2026-12-01","2026-12-31"]);
 assert.deepEqual(month("2028-02-15"),["2028-02-01","2028-02-29"]);
});
