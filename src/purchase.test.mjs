import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("./purchase.ts", import.meta.url), "utf8");
const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText;
const { stockQuantity, suggestProduct } = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`);

test("conversion must produce an exact, bounded integer quantity", () => {
  assert.equal(stockQuantity("1.2500", "4"), 5);
  assert.equal(stockQuantity("0.001", "1000"), 1);
  assert.equal(stockQuantity("0.1", "3"), null);
  assert.equal(stockQuantity("0", "1"), null);
  assert.equal(stockQuantity("100000", "11"), null);
  assert.equal(stockQuantity("1e2", "1"), null);
  assert.equal(stockQuantity("1", "0.0000001"), null);
});

test("suggestions require an unambiguous exact GTIN or SKU", () => {
  const products = [
    { id: "a", sku: "ABC", barcode: "12345678" },
    { id: "b", sku: "OTHER", barcode: "87654321" },
  ];
  assert.equal(suggestProduct({ barcode: "12345678", supplier_code: "OTHER" }, products), "a");
  assert.equal(suggestProduct({ barcode: "", supplier_code: "abc" }, products), "a");
  assert.equal(suggestProduct({ barcode: "12345678", supplier_code: "OTHER" }, [...products, { id: "c", sku: "C", barcode: "12345678" }]), "");
  assert.equal(suggestProduct({ barcode: "", supplier_code: "MISSING" }, products), "");
});
