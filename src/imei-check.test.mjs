import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("./imei-check.ts", import.meta.url), "utf8");
const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText;
const { imeiForConsulta, imeiCheckError, imeiCheckNotes } = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`);

test("manual IMEI consultation copies only the first 14 digits of a complete identifier", () => {
  assert.equal(imeiForConsulta("123456789012345"), "12345678901234");
  assert.equal(imeiForConsulta("12345678901234"), "12345678901234");
  assert.equal(imeiForConsulta("1234567890123"), null);
  assert.equal(imeiForConsulta("12345678901234x"), null);
});

test("manual outcome requires an explicit selection and acknowledgement of risks", () => {
  const imei = "123456789012345";
  assert.match(imeiCheckError("Celular", imei, "", false), /resultado/);
  for (const status of ["blocked", "unavailable", "not_checked"]) {
    assert.match(imeiCheckError("Celular", imei, status, false), /Confirme/);
    assert.equal(imeiCheckError("Celular", imei, status, true), "");
  }
  assert.equal(imeiCheckError("Celular", imei, "clear", false), "");
  assert.match(imeiCheckError("Celular", "123", "clear", true), /14 ou 15/);
  assert.equal(imeiCheckError("Notebook", imei, "", false), "");
  assert.equal(imeiCheckError("Celular", "", "", false), "");
});

test("saved notes distinguish a manually reported outcome from automated verification", () => {
  const result = imeiCheckNotes("Celular", "123456789012345", "blocked", "Reparo urgente");
  assert.match(result, /Reparo urgente/);
  assert.match(result, /Com impedimento informado pelo site/);
  assert.match(result, /informado manualmente/);
  assert.match(result, /não verificado automaticamente/);
  assert.equal(imeiCheckNotes("Notebook", "123", "blocked", "Nota"), "Nota");
});
