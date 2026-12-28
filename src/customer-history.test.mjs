import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("./customer-history.ts", import.meta.url), "utf8");
const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText;
const { fetchAll } = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`);

test("history loads every page even when the server applies a smaller page limit", async () => {
  const expected = Array.from({ length: 205 }, (_, index) => index);
  const offsets = [];
  const result = await fetchAll(async (start) => {
    offsets.push(start);
    return { data: expected.slice(start, start + 100), error: null };
  });
  assert.deepEqual(result, expected);
  assert.deepEqual(offsets, [0, 100, 200, 205]);
});

test("history reports query failures instead of showing an incomplete list", async () => {
  await assert.rejects(fetchAll(async () => ({ data: null, error: { message: "consulta indisponível" } })), /consulta indisponível/);
  await assert.rejects(fetchAll(async () => ({ data: null, error: null })), /não retornou os registros/);
});
