import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("./postal-code.ts", import.meta.url), "utf8");
const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText;
const { lookupPostalCode } = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`);

test("CEP lookup maps address fields and leaves missing street and neighborhood empty", async (t) => {
  const signal = new AbortController().signal;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://viacep.com.br/ws/01001000/json/");
    assert.equal(options.signal, signal);
    return { ok: true, json: async () => ({ cep: "01001-000", logradouro: "", bairro: "", localidade: "São Paulo", uf: "SP", ibge: "3550308" }) };
  });
  assert.deepEqual(await lookupPostalCode("01001000", signal), {
    street: "", neighborhood: "", city: "São Paulo", state: "SP", ibge_code: "3550308",
  });
});

test("CEP lookup reports not found, unavailable and inconsistent responses", async (t) => {
  const signal = new AbortController().signal;
  const fetchMock = t.mock.method(globalThis, "fetch");
  fetchMock.mock.mockImplementation(async () => ({ ok: true, json: async () => ({ erro: true }) }));
  await assert.rejects(lookupPostalCode("01001000", signal), /não encontrado/);
  fetchMock.mock.mockImplementation(async () => ({ ok: false }));
  await assert.rejects(lookupPostalCode("01001000", signal), /indisponível/);
  fetchMock.mock.mockImplementation(async () => ({ ok: true, json: async () => ({ cep: "99999-999", logradouro: "", bairro: "", localidade: "", uf: "", ibge: "" }) }));
  await assert.rejects(lookupPostalCode("01001000", signal), /dados inválidos/);
});
