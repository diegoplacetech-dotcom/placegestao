import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("./nfe-draft.ts", import.meta.url), "utf8");
const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText;
const { parseNfeItems } = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`);
const item = { description: " Peça ", sku: " SKU ", quantity: "1.250", unit_price: "10.30" };

test("draft items preserve decimal quantities and prices and accept an unfinished draft", () => {
  assert.deepEqual(parseNfeItems([]), { ok: true, items: [] });
  assert.deepEqual(parseNfeItems([item]), { ok: true, items: [{ description: "Peça", sku: "SKU", quantity: 1.25, unit_price: 10.3 }] });
});

test("draft items reject invalid values, precision and item limits", () => {
  for (const patch of [
    { description: " " }, { quantity: "" }, { quantity: "0" }, { quantity: "1.0001" },
    { quantity: "1e2" }, { unit_price: "" }, { unit_price: "-1" }, { unit_price: "2.345" },
    { quantity: "1000000" }, { unit_price: "1000000000" }, { description: "a".repeat(121) }, { sku: "a".repeat(41) },
  ]) assert.equal(parseNfeItems([{ ...item, ...patch }]).ok, false);
  assert.equal(parseNfeItems(Array(200).fill(item)).ok, true);
  assert.equal(parseNfeItems(Array(201).fill(item)).ok, false);
});
