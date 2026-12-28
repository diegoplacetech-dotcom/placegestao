import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("./product-image.ts", import.meta.url), "utf8");
const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText;
const { validateProductImage, saveProductImage } = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`);

const product = { id: "11111111-1111-4111-8111-111111111111", image_path: "11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222.jpg" };
const image = { type: "image/png", size: 1024 };

function fakeClient(options = {}) {
  const calls = [];
  const bucket = {
    async upload(path, file, settings) {
      calls.push(["upload", path, file, settings]);
      return { error: options.uploadError ? { message: "falha no envio" } : null };
    },
    async remove(paths) {
      calls.push(["remove", ...paths]);
      return { error: options.removeError ? { message: "falha na limpeza" } : null };
    },
  };
  const query = {
    update(value) { calls.push(["update", value]); return this; },
    eq(field, value) { calls.push(["eq", field, value]); return this; },
    is(field, value) { calls.push(["is", field, value]); return this; },
    select() { return this; },
    async maybeSingle() {
      if (options.throwUpdate) throw new Error("conexão interrompida");
      return { data: options.conflict ? null : { id: product.id }, error: options.updateError ? { message: "falha no banco" } : null };
    },
  };
  return { calls, client: { storage: { from: () => bucket }, from: () => query } };
}

test("product images accept only supported nonempty files within the limit", () => {
  assert.equal(validateProductImage(image), null);
  assert.equal(validateProductImage({ type: "image/jpeg", size: 5 * 1024 * 1024 }), null);
  assert.match(validateProductImage({ type: "image/svg+xml", size: 1 }), /JPEG/);
  assert.match(validateProductImage({ type: "image/png", size: 0 }), /5 MB/);
  assert.match(validateProductImage({ type: "image/png", size: 5 * 1024 * 1024 + 1 }), /5 MB/);
});

test("replacement uploads a unique image, compares the previous path and removes the old file", async () => {
  const { calls, client } = fakeClient();
  assert.equal(await saveProductImage(client, product, image), null);
  assert.match(calls[0][1], new RegExp(`^${product.id}/[0-9a-f-]{36}\\.png$`));
  assert.deepEqual(calls[1], ["update", { image_path: calls[0][1] }]);
  assert.deepEqual(calls[3], ["eq", "image_path", product.image_path]);
  assert.deepEqual(calls[4], ["remove", product.image_path]);
});

test("first image requires an empty previous path and a failed upload never changes the product", async () => {
  const first = fakeClient();
  assert.equal(await saveProductImage(first.client, { ...product, image_path: null }, image), null);
  assert.deepEqual(first.calls[3], ["is", "image_path", null]);
  assert.equal(first.calls.some(([action]) => action === "remove"), false);
  const failed = fakeClient({ uploadError: true });
  await assert.rejects(saveProductImage(failed.client, product, image), /falha no envio/);
  assert.deepEqual(failed.calls.map(([action]) => action), ["upload"]);
});

test("a conflicting update cleans the new file without deleting the current image", async () => {
  const { calls, client } = fakeClient({ conflict: true });
  await assert.rejects(saveProductImage(client, product, image), /outro usuário/);
  assert.deepEqual(calls[4], ["remove", calls[0][1]]);
});

test("an uncertain database outcome never removes a possibly linked new image", async () => {
  for (const options of [{ updateError: true }, { throwUpdate: true }]) {
    const { calls, client } = fakeClient(options);
    await assert.rejects(saveProductImage(client, product, image), /Atualize a lista/);
    assert.equal(calls.some(([action]) => action === "remove"), false);
  }
});

test("removal clears the database first and reports storage cleanup failures", async () => {
  const { calls, client } = fakeClient({ removeError: true });
  assert.match(await saveProductImage(client, product, null), /não foi possível excluir/);
  assert.deepEqual(calls[0], ["update", { image_path: null }]);
  assert.deepEqual(calls[3], ["remove", product.image_path]);
});
