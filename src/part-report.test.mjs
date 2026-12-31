import test from "node:test";
import assert from "node:assert/strict";
import { reportLines, supplierMessage, whatsappNumber } from "./part-report.ts";

test("report combines requests by product without disclosing customer or cost", () => {
  const row = { id: "1", product_id: "p", description: "Tela", quantity: 2, received_quantity: 0,
    status: "requested", supplier: "A", customer_name: "Cliente privado", unit_cost: 700 };
  const rows = [row, { ...row, id: "2", quantity: 4, supplier: "" },
    { ...row, id: "3", status: "ordered" }, { ...row, id: "4", status: "received" },
    { ...row, id: "5", product_id: "q" }];
  const products = ["p","q"].map((id) => ({ id, name: "Tela", sku: id }));
  const lines = reportLines(rows, products, null);
  assert.deepEqual(lines.map((line) => line.quantity), [6,2]);
  assert.deepEqual(reportLines(rows, products, "A").map((line) => line.quantity), [2,2]);
  assert.equal(reportLines(rows, products, "")[0].quantity, 4);
  assert.match(supplierMessage(lines), /6 × Tela/);
  assert.doesNotMatch(supplierMessage(lines), /Cliente privado|700/);
});

test("WhatsApp accepts contact picker, DDD and international numbers", () => {
  assert.equal(whatsappNumber(""), "");
  assert.equal(whatsappNumber("(55) 99999-1111"), "5555999991111");
  assert.equal(whatsappNumber("+55 19 99999-1111"), "5519999991111");
  assert.equal(whatsappNumber("123"), null);
});
