import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("./company-lookup.ts", import.meta.url), "utf8");
const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText;
const { lookupCompany } = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`);

test("company lookup maps the public registration and forwards the abort signal", async (t) => {
  const signal = new AbortController().signal;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://brasilapi.com.br/api/cnpj/v1/11222333000181");
    assert.equal(options.signal, signal);
    return { ok: true, json: async () => ({
      cnpj: "11.222.333/0001-81", razao_social: "Empresa Exemplo", nome_fantasia: "Loja",
      ddd_telefone_1: "1133334444", cep: "01001000", logradouro: "Praça da Sé",
      numero: "1", bairro: "Sé", municipio: "São Paulo", uf: "sp", codigo_municipio_ibge: 3550308, cnae_fiscal: 111301,
    }) };
  });
  const result = await lookupCompany("11222333000181", signal);
  assert.equal(result.name, "Empresa Exemplo");
  assert.equal(result.phone, "(11) 3333-4444");
  assert.equal(result.postal_code, "01001000");
  assert.equal(result.street, "Praça da Sé");
  assert.equal(result.state, "SP");
  assert.equal(result.ibge_code, "3550308");
  assert.equal(result.cnae_main, "0111301");
});

test("company lookup rejects unavailable or inconsistent results", async (t) => {
  const signal = new AbortController().signal;
  const fetchMock = t.mock.method(globalThis, "fetch");
  fetchMock.mock.mockImplementation(async () => ({ status: 404, ok: false }));
  await assert.rejects(lookupCompany("11222333000181", signal), /não encontrado/);
  fetchMock.mock.mockImplementation(async () => ({ ok: false }));
  await assert.rejects(lookupCompany("11222333000181", signal), /indisponível/);
  fetchMock.mock.mockImplementation(async () => ({ ok: true, json: async () => ({ cnpj: "00000000000000", razao_social: "Empresa" }) }));
  await assert.rejects(lookupCompany("11222333000181", signal), /inconsistentes/);
  fetchMock.mock.mockImplementation(async () => ({ ok: true, json: async () => ({}) }));
  await assert.rejects(lookupCompany("11222333000181", signal), /inconsistentes/);
});
