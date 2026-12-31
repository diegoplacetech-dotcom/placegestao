import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("./work-order-deadline.ts", import.meta.url), "utf8");
const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText;
const { defaultWorkOrderDeadline, normalizeWorkOrderDeadline } = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`);

test("add three calendar days before applying business hours", () => {
  for (const [start, expected] of [
    ["2027-01-04T08:59", "2027-01-07T09:00"],
    ["2027-01-04T18:00", "2027-01-07T18:00"],
    ["2027-01-04T18:01", "2027-01-08T09:00"],
    ["2027-01-05T19:45", "2027-01-11T09:00"],
    ["2027-01-06T13:00", "2027-01-11T09:00"],
    ["2026-12-31T18:12", "2027-01-04T09:00"],
    ["2027-01-08T14:32", "2027-01-11T14:32"],
  ]) assert.equal(defaultWorkOrderDeadline(new Date(start)), expected);
});

test("manual urgent dates keep their day and time within opening hours", () => {
  assert.equal(normalizeWorkOrderDeadline("2027-01-08T09:00"), "2027-01-08T09:00");
  assert.equal(normalizeWorkOrderDeadline("2027-01-08T11:20"), "2027-01-08T11:20");
  assert.equal(normalizeWorkOrderDeadline("2027-01-08T18:01"), "2027-01-11T09:00");
  assert.equal(normalizeWorkOrderDeadline(""), "");
});
