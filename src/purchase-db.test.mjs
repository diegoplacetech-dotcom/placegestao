import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("purchase confirmation is atomic, idempotent and protected from duplicate notes", async () => {
  const db = new PGlite();
  try {
    const taxSql = await readFile(new URL("../supabase/migrations/20261228120000_require_customer_tax_id.sql", import.meta.url), "utf8");
    const migration = await readFile(new URL("../supabase/migrations/20261228150000_purchase_receipts.sql", import.meta.url), "utf8");
    await db.exec(`
      create role anon;
      create role authenticated;
      create schema auth;
      create table auth.users (id uuid primary key);
      insert into auth.users values ('11111111-1111-4111-8111-111111111111');
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('test.user_id', true), '')::uuid
      $$;
      grant usage on schema auth to authenticated;
      grant execute on function auth.uid() to authenticated;
      select set_config('test.user_id', '11111111-1111-4111-8111-111111111111', false);
      create table public.products (
        id uuid primary key default gen_random_uuid(),
        name text not null, sku text not null unique, category text not null,
        unit text not null default 'UN', sale_price numeric(12,2) not null default 0,
        barcode text, stock integer not null default 0 check (stock >= 0)
      );
      insert into public.products (id, name, sku, category, stock)
        values ('22222222-2222-4222-8222-222222222222', 'Cabo', 'CABO', 'Acessórios', 10);
    `);
    await db.exec(taxSql.slice(0, taxSql.indexOf("\ndo $$")));
    await db.exec(migration);

    const existing = {
      description: "Cabo", supplier_code: "CABO", commercial_unit: "CX",
      quantity: "1.25", conversion_factor: "4", unit_cost: "2.50",
      product_id: "22222222-2222-4222-8222-222222222222", new_product: null,
    };
    const make = (request, number, items, accessKey = null) => [
      request, accessKey ? "xml" : "manual", accessKey, "Fornecedor",
      "11222333000181", number, "1", null, JSON.stringify(items),
    ];
    const call = (params) => db.query(
      "select public.confirm_purchase_receipt($1::uuid,$2::text,$3::text,$4::text,$5::text,$6::text,$7::text,$8::date,$9::jsonb) as result",
      params,
    );
    const counts = async () => (await db.query(`
      select (select stock from public.products where sku='CABO') as stock,
        (select count(*)::int from public.purchase_receipts) as receipts,
        (select count(*)::int from public.purchase_receipt_items) as items,
        (select count(*)::int from public.products) as products
    `)).rows[0];

    const params = make("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "00012", [existing]);
    await db.exec("set role authenticated");
    assert.equal((await call(params)).rows[0].result.already_created, false);
    await assert.rejects(db.exec("insert into public.purchase_receipts default values"), /permission denied/i);
    await db.exec("reset role");
    assert.deepEqual(await counts(), { stock: 15, receipts: 1, items: 1, products: 1 });
    assert.equal((await call(params)).rows[0].result.already_created, true);
    assert.deepEqual(await counts(), { stock: 15, receipts: 1, items: 1, products: 1 });

    await assert.rejects(call(make("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "12", [existing])), /unique/i);
    await assert.rejects(call(make("cccccccc-cccc-4ccc-8ccc-cccccccccccc", "13", [
      existing, { ...existing, quantity: "0.1", conversion_factor: "3" },
    ])), /conversão/i);
    assert.deepEqual(await counts(), { stock: 15, receipts: 1, items: 1, products: 1 });

    const created = {
      ...existing, quantity: "2", conversion_factor: "1", product_id: null,
      new_product: { name: "Nova peça", sku: "NEW", category: "Peças", unit: "UN", sale_price: "10.00", barcode: null },
    };
    await assert.rejects(call(make("dddddddd-dddd-4ddd-8ddd-dddddddddddd", "14", [
      created, { ...existing, product_id: "33333333-3333-4333-8333-333333333333" },
    ])), /não encontrado/i);
    assert.deepEqual(await counts(), { stock: 15, receipts: 1, items: 1, products: 1 });
    await call(make("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", "15", [created], "1".repeat(44)));
    assert.equal((await db.query("select stock from public.products where sku='NEW'")).rows[0].stock, 2);
    await assert.rejects(call(make("ffffffff-ffff-4fff-8fff-ffffffffffff", "16", [existing], "1".repeat(44))), /unique/i);
    await db.query("select set_config('test.user_id', '', false)");
    await assert.rejects(call(make("99999999-9999-4999-8999-999999999999", "17", [existing])), /entrar no sistema/i);
    const privileges = await db.query(`
      select has_function_privilege('anon', 'public.confirm_purchase_receipt(uuid,text,text,text,text,text,text,date,jsonb)', 'execute') as anon_execute
    `);
    assert.equal(privileges.rows[0].anon_execute, false);
  } finally {
    await db.close();
  }
});

test("suppliers are linked to historical and new receipts without compromising stock transactions", async () => {
  const db = new PGlite();
  try {
    const taxSql = await readFile(new URL("../supabase/migrations/20261228120000_require_customer_tax_id.sql", import.meta.url), "utf8");
    const purchaseSql = await readFile(new URL("../supabase/migrations/20261228150000_purchase_receipts.sql", import.meta.url), "utf8");
    const supplierSql = await readFile(new URL("../supabase/migrations/20261228160000_suppliers.sql", import.meta.url), "utf8");
    await db.exec(`
      create role anon;
      create role authenticated;
      create schema auth;
      create table auth.users (id uuid primary key);
      insert into auth.users values ('11111111-1111-4111-8111-111111111111');
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('test.user_id', true), '')::uuid
      $$;
      grant usage on schema auth to authenticated;
      grant execute on function auth.uid() to authenticated;
      select set_config('test.user_id', '11111111-1111-4111-8111-111111111111', false);
      create table public.products (
        id uuid primary key default gen_random_uuid(), name text not null,
        sku text not null unique, category text not null, unit text not null default 'UN',
        sale_price numeric(12,2) not null default 0, barcode text,
        stock integer not null default 0 check (stock >= 0)
      );
      insert into public.products (id, name, sku, category, stock)
        values ('22222222-2222-4222-8222-222222222222', 'Cabo', 'CABO', 'Acessórios', 10);
    `);
    await db.exec(taxSql.slice(0, taxSql.indexOf("\ndo $$")));
    await db.exec(purchaseSql);
    const item = {
      description: "Cabo", supplier_code: "CABO", commercial_unit: "UN", quantity: "1",
      conversion_factor: "1", unit_cost: "2", product_id: "22222222-2222-4222-8222-222222222222", new_product: null,
    };
    const call = (request, source, document, number, items = [item], name = "Fornecedor") => db.query(
      "select public.confirm_purchase_receipt($1::uuid,$2::text,$3::text,$4::text,$5::text,$6::text,$7::text,$8::date,$9::jsonb) as result",
      [request, source, source === "xml" ? number.padStart(44, "0") : null, name, document, number, "1", null, JSON.stringify(items)],
    );
    await call("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "manual", "11222333000181", "1", [item], "Nome histórico");
    await db.exec(supplierSql);
    const historical = await db.query(`
      select s.name, s.tax_id, r.supplier_id = s.id as linked
      from public.purchase_receipts r join public.suppliers s on s.id = r.supplier_id
    `);
    assert.deepEqual(historical.rows, [{ name: "Nome histórico", tax_id: "11222333000181", linked: true }]);

    await assert.rejects(call("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "manual", "52998224725", "2"), /cadastre o fornecedor/i);
    await assert.rejects(call("cccccccc-cccc-4ccc-8ccc-cccccccccccc", "xml", "52998224725", "3", [
      { ...item, product_id: "33333333-3333-4333-8333-333333333333" },
    ]), /não encontrado/i);
    assert.equal((await db.query("select count(*)::int as total from public.suppliers where tax_id='52998224725'")).rows[0].total, 0);

    await db.exec("set role authenticated");
    const xmlRequest = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    assert.equal((await call(xmlRequest, "xml", "52998224725", "4", [item], "Emitente XML")).rows[0].result.already_created, false);
    assert.equal((await call(xmlRequest, "xml", "52998224725", "4", [item], "Emitente XML")).rows[0].result.already_created, true);
    await assert.rejects(db.exec("insert into public.suppliers (name,tax_id) values ('Duplicado','52998224725')"), /unique/i);
    await assert.rejects(db.exec("insert into public.suppliers (name,tax_id) values ('Inválido','11111111111')"), /check/i);
    await assert.rejects(db.exec("delete from public.suppliers where tax_id='52998224725'"), /foreign key/i);
    await db.exec("update public.suppliers set is_active=false where tax_id='52998224725'");
    await assert.rejects(call("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", "xml", "52998224725", "5"), /inativo/i);
    await assert.rejects(call("ffffffff-ffff-4fff-8fff-ffffffffffff", "manual", "52998224725", "6"), /inativo/i);
    await db.exec("update public.suppliers set is_active=true, name='Nome atualizado' where tax_id='52998224725'");
    await call("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", "manual", "52998224725", "7", [item], "Nome adulterado");
    await db.exec("reset role");
    const result = await db.query(`
      select (select stock from public.products where sku='CABO') as stock,
        (select count(*)::int from public.purchase_receipts) as receipts,
        (select count(*)::int from public.suppliers) as suppliers,
        (select supplier_name from public.purchase_receipts where invoice_number='7') as manual_name,
        (select supplier_name from public.purchase_receipts where invoice_number='4') as xml_name,
        has_table_privilege('anon', 'public.suppliers', 'select') as anon_read
    `);
    assert.deepEqual(result.rows[0], { stock: 13, receipts: 3, suppliers: 2, manual_name: "Nome atualizado", xml_name: "Emitente XML", anon_read: false });
  } finally {
    await db.close();
  }
});
