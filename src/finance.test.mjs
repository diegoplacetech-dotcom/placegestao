import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("./finance.ts", import.meta.url), "utf8");
const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText;
const { occurrenceDate, occurrenceDates, parseMoney, installmentBalance, splitInstallments, allocateCostCenters, financeStatus, mergeWorkOrderBalances, mergeReceivableBalances } = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`);

test("edited purchase installments track missing and excess cents", () => {
  const parts = [{ amount: "3,33" }, { amount: "6.67" }];
  assert.deepEqual(installmentBalance(1000, parts), { amounts: [333, 667], sum: 1000, remaining: 0 });
  assert.equal(installmentBalance(1001, parts).remaining, 1);
  assert.equal(installmentBalance(999, parts).remaining, -1);
  for (const amount of ["", "0", "1,234"]) {
    assert.throws(() => installmentBalance(1000, [parts[0], { amount }]), /Parcela 2/);
  }
});

test("monthly and yearly occurrences preserve the original day when possible", () => {
  assert.deepEqual(occurrenceDates({ start: "2027-01-31", frequency: "monthly", through: "2027-05-31" }),
    ["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31"]);
  assert.equal(occurrenceDate("2028-02-29", "yearly", 1), "2029-02-28");
  assert.equal(occurrenceDate("2028-02-29", "yearly", 4), "2032-02-29");
});

test("recurrences respect explicit horizons and installment counts", () => {
  assert.deepEqual(occurrenceDates({ start: "2026-12-28", frequency: "weekly", through: "2027-01-31", count: 3 }),
    ["2026-12-28", "2027-01-04", "2027-01-11"]);
  assert.throws(() => occurrenceDates({ start: "2026-02-29", frequency: "monthly", through: "2027-01-01" }), /data válida/);
  assert.throws(() => occurrenceDates({ start: "2026-01-01", frequency: "daily", through: "2030-01-01" }), /600 ocorrências/);
  assert.deepEqual(occurrenceDates({ start: "9999-12-27", frequency: "weekly", through: "9999-12-30" }), ["9999-12-27"]);
});

test("money parsing and installment splitting preserve every cent", () => {
  assert.equal(parseMoney("1234,05"), 123405);
  assert.throws(() => parseMoney("1.234,05"), /valor monetário/);
  assert.throws(() => parseMoney("-2"), /valor monetário/);
  assert.deepEqual(splitInstallments(1000, 3), [334, 333, 333]);
  assert.throws(() => splitInstallments(2, 3), /parcelas válidos/);
});

test("work-order payments expose partial balances and reject inconsistent results", () => {
  const payments = [{ id: "a", amount: 100 }, { id: "b", amount: 25 }];
  assert.deepEqual(mergeWorkOrderBalances(payments, [
    { payment_id: "b", settled_amount: "25.00" }, { payment_id: "a", settled_amount: "40.50" },
  ]).map((payment) => payment.settled_amount), [40.5, 25]);
  assert.throws(() => mergeWorkOrderBalances(payments, [{ payment_id: "a", settled_amount: 0 }]), /incompletos/);
  assert.throws(() => mergeWorkOrderBalances(payments, [
    { payment_id: "a", settled_amount: 0 }, { payment_id: "a", settled_amount: 0 },
  ]), /inválidos/);
  assert.throws(() => mergeWorkOrderBalances(payments, [
    { payment_id: "a", settled_amount: 100.01 }, { payment_id: "b", settled_amount: 0 },
  ]), /inconsistentes/);
});

test("sale receivables expose adjusted amounts and reject missing or invalid balances", () => {
  const receivables = [{ id: "a" }, { id: "b" }];
  assert.deepEqual(mergeReceivableBalances(receivables, [
    { receivable_id: "b", amount: "20", settled_amount: "0" },
    { receivable_id: "a", amount: "80", settled_amount: "40" },
  ]), [
    { id: "a", financial_amount: 80, settled_amount: 40 },
    { id: "b", financial_amount: 20, settled_amount: 0 },
  ]);
  assert.throws(() => mergeReceivableBalances(receivables, []), /incompletos/);
  assert.throws(() => mergeReceivableBalances([{ id: "a" }], [
    { receivable_id: "a", amount: 80, settled_amount: 81 },
  ]), /inválidos/);
});

test("cost allocation totals exactly 100 percent and preserves cents", () => {
  assert.deepEqual(allocateCostCenters(101, [{ id: "a", basisPoints: 5000 }, { id: "b", basisPoints: 5000 }]),
    [{ id: "a", cents: 51 }, { id: "b", cents: 50 }]);
  assert.deepEqual(allocateCostCenters(999999999999, [{ id: "a", basisPoints: 3333 }, { id: "b", basisPoints: 6667 }])
    .map((item) => item.cents).reduce((a, b) => a + b, 0), 999999999999);
  assert.throws(() => allocateCostCenters(100, [{ id: "a", basisPoints: 5000 }]), /100%/);
  assert.throws(() => allocateCostCenters(100, [{ id: "a", basisPoints: 5000 }, { id: "a", basisPoints: 5000 }]), /distintos/);
});

test("status prioritizes cancellation and partial or full settlements over due dates", () => {
  const entry = { amountCents: 100, settledCents: 0, dueDate: "2026-12-28", today: "2026-12-28", cancelled: false };
  assert.equal(financeStatus(entry), "due_today");
  assert.equal(financeStatus({ ...entry, today: "2026-12-29" }), "overdue");
  assert.equal(financeStatus({ ...entry, today: "2026-12-27" }), "pending");
  assert.equal(financeStatus({ ...entry, settledCents: 50, today: "2026-12-29" }), "partial");
  assert.equal(financeStatus({ ...entry, settledCents: 100 }), "paid");
  assert.equal(financeStatus({ ...entry, cancelled: true }), "cancelled");
  assert.throws(() => financeStatus({ ...entry, settledCents: 101 }), /inválidos/);
});
