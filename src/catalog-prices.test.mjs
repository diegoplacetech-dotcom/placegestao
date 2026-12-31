import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("./catalog-prices.ts", import.meta.url), "utf8");
const javascript = ts.transpileModule(source, {compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2020}}).outputText;
const { selectedPrice, priceIssue, readVariants } = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`);

test("pair each price with the exact color and capacity", () => {
  const form=new FormData();
  form.set("variant_mode","on");
  for(const row of [["Azul",128,70,80],["Preto",128,75,85],["Preto",256,120,140]]) {
    ["color","size","pix","card"].forEach((name,i)=>form.append("variant_"+name,String(row[i])));
  }
  const variants=readVariants(form);
  const product={variants,colors:["Azul","Preto"],sizes:[128,256],pix:1,card:2};
  assert.equal(priceIssue(variants,3),"");
  assert.equal(selectedPrice(product,"Azul",128).pix,70);
  assert.equal(selectedPrice(product,"Preto",128).pix,75);
  assert.equal(selectedPrice(product,"Preto",256).card,140);
  assert.equal(selectedPrice(product,"Azul",256),null);
  assert.equal(selectedPrice(product,"",0),null);
  assert.ok(priceIssue([...variants,variants[0]],3));
  assert.ok(priceIssue([{...variants[0],card:60}],3));
  assert.equal(selectedPrice({...product,variants:[]},"Azul",256).card,2);
});

test("single-axis products need only their configured option",()=>{
  for(const [color,size] of [["Rosa",0],["",512]]) {
    const product={variants:[{color,size,pix:12,card:15}]};
    assert.equal(selectedPrice(product,color,size).card,15);
    assert.equal(selectedPrice(product,"",0),null);
  }
});
