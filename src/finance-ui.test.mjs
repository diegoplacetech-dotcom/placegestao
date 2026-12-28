import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("./finance-ui.ts", import.meta.url), "utf8");
const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText;
const { validFinanceResult, definiteFinanceFailure } = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`);

test("uncertain finance outcomes stay pending and malformed confirmations are rejected", () => {
  assert.equal(definiteFinanceFailure("P0001"), true);
  assert.equal(definiteFinanceFailure("23505"), true);
  assert.equal(definiteFinanceFailure("PGRST000"), false);
  assert.equal(definiteFinanceFailure(""), false);
  assert.equal(validFinanceResult("finance_settle", "11111111-1111-4111-8111-111111111111"), true);
  assert.equal(validFinanceResult("finance_settle", null), false);
  assert.equal(validFinanceResult("finance_generate_series", 0), true);
  assert.equal(validFinanceResult("finance_generate_series", -1), false);
  assert.equal(validFinanceResult("finance_cancel_entry", null), true);
  assert.equal(validFinanceResult("finance_cancel_entry", {}), false);
});
