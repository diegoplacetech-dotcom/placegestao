import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("./customer-search.ts", import.meta.url), "utf8");
const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText;
const { matchesCustomer } = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`);

const customer = {
  name: "José da Silva",
  trade_name: "Loja Exemplo",
  tax_id: "12ABC34501DE35",
  state_registration: "123.456",
  municipal_registration: null,
  phone: "(11) 98765-4321",
  email: "loja@example.test",
  postal_code: "01001000",
  street: "Praça da Sé",
  number: "12",
  complement: null,
  neighborhood: "Sé",
  city: "São Paulo",
  state: "SP",
  ibge_code: "3550308",
};

test("search handles names, addresses, accents and selected fields", () => {
  assert.equal(matchesCustomer(customer, "jose", "name"), true);
  assert.equal(matchesCustomer(customer, "exemplo", "name"), true);
  assert.equal(matchesCustomer(customer, "sao paulo", "address"), true);
  assert.equal(matchesCustomer(customer, "01001-000", "address"), true);
  assert.equal(matchesCustomer(customer, "sao paulo", "name"), false);
  assert.equal(matchesCustomer(customer, "  ", "name"), true);
});

test("search finds formatted and unformatted documents and phones without false empty matches", () => {
  assert.equal(matchesCustomer(customer, "12.ABC.345/01DE-35", "document"), true);
  assert.equal(matchesCustomer(customer, "123456", "document"), true);
  assert.equal(matchesCustomer(customer, "11987654321", "phone"), true);
  assert.equal(matchesCustomer(customer, "(11) 98765-4321", "all"), true);
  assert.equal(matchesCustomer(customer, "---", "document"), false);
  assert.equal(matchesCustomer(customer, "98765", "document"), false);
  assert.equal(matchesCustomer(customer, "example.test", "email"), true);
});
