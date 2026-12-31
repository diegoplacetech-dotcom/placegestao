import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("./purchase.ts", import.meta.url), "utf8");
const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText;
const { stockQuantity, suggestProduct, purchaseItemsTotalCents } = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`);

test("purchase item totals use exact arithmetic and round only the final sum", () => {
  assert.equal(purchaseItemsTotalCents([{ quantity: "1.25", unit_cost: "2.50" }]), 313);
  assert.equal(purchaseItemsTotalCents([
    { quantity: "1", unit_cost: "0.004" }, { quantity: "1", unit_cost: "0.004" },
  ]), 1);
  assert.equal(purchaseItemsTotalCents([{ quantity: "1", unit_cost: "0.0049" }]), 0);
  assert.throws(() => purchaseItemsTotalCents([{ quantity: "0", unit_cost: "10" }]), /quantidade/i);
  assert.throws(() => purchaseItemsTotalCents([{ quantity: "1e2", unit_cost: "10" }]), /quantidade/i);
  assert.throws(() => purchaseItemsTotalCents([{ quantity: "999999", unit_cost: "9999999999" }]), /limite/i);
});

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
