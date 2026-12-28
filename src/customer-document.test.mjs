import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("./customer-document.ts", import.meta.url), "utf8");
const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText;
const { formatTaxId, hasValidCustomerDocument, isValidCnpj, isValidCpf, normalizeTaxId } = await import(
  `data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`
);

test("CPF requires valid check digits and rejects repeated or missing digits", () => {
  assert.equal(isValidCpf("529.982.247-25"), true);
  for (const value of ["", "111.111.111-11", "529.982.247-24", "529.982.247"]) {
    assert.equal(isValidCpf(value), false);
  }
});

test("CNPJ accepts numeric and alphanumeric identifiers only with valid check digits", () => {
  assert.equal(isValidCnpj("11.222.333/0001-81"), true);
  assert.equal(isValidCnpj("12.ABC.345/01DE-35"), true);
  for (const value of ["", "00.000.000/0000-00", "11.222.333/0001-82", "12.ABC.345/01DE-36"]) {
    assert.equal(isValidCnpj(value), false);
  }
});

test("normalized documents are used consistently and legacy missing values are rejected", () => {
  assert.equal(normalizeTaxId("12.abc.345/01de-35", "company"), "12ABC34501DE35");
  assert.equal(formatTaxId("52998224725", "individual"), "529.982.247-25");
  assert.equal(hasValidCustomerDocument({ customer_type: "individual", tax_id: null }), false);
  assert.equal(hasValidCustomerDocument({ customer_type: "company", tax_id: "11222333000181" }), true);
});
