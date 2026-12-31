import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("manual purchases and payables are atomic, authorized and idempotent", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create schema auth;
      create table auth.users (id uuid primary key);
      insert into auth.users values ('11111111-1111-4111-8111-111111111111'), ('22222222-2222-4222-8222-222222222222');
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('test.user_id', true), '')::uuid
      $$;
      grant usage on schema auth to authenticated;
      grant execute on function auth.uid() to authenticated;
      create function public.current_work_order_role() returns text language sql stable as $$
        select case when auth.uid() = '11111111-1111-4111-8111-111111111111' then 'admin' else 'staff' end
      $$;
      select set_config('test.user_id', '11111111-1111-4111-8111-111111111111', false);
      create table public.customers (id uuid primary key, is_active boolean not null default true);
      create table public.products (
        id uuid primary key default gen_random_uuid(), name text not null, sku text not null unique,
        category text not null, unit text not null default 'UN', sale_price numeric(12,2) not null default 0,
        barcode text, stock integer not null default 0 check (stock >= 0)
      );
      insert into public.products (id, name, sku, category, stock)
        values ('33333333-3333-4333-8333-333333333333', 'Cabo', 'CABO', 'Acessórios', 10);
    `);
    const taxSql = await readFile(new URL("../supabase/migrations/20261228120000_require_customer_tax_id.sql", import.meta.url), "utf8");
    await db.exec(taxSql.slice(0, taxSql.indexOf("\ndo $$")));
    for (const file of [
      "../supabase/migrations/20261228150000_purchase_receipts.sql",
      "../supabase/migrations/20261228160000_suppliers.sql",
      "../supabase/finance_core_draft.sql",
      "../supabase/finance_purchase_draft.sql",
      "../supabase/purchase_manual_finance.sql",
    ]) await db.exec(await readFile(new URL(file, import.meta.url), "utf8"));
    await db.exec("insert into public.suppliers (name, tax_id) values ('Fornecedor', '11222333000181')");
    const item = {
      description: "Cabo", supplier_code: "CABO", commercial_unit: "UN", quantity: "2",
      conversion_factor: "1", unit_cost: "2.505", product_id: "33333333-3333-4333-8333-333333333333", new_product: null,
    };
    const receipt = (id, number = "1") => ({
      p_request_id: id, p_source: "manual", p_access_key: null, p_supplier_name: "Fornecedor",
      p_supplier_document: "11222333000181", p_invoice_number: number, p_invoice_series: "1",
      p_issue_date: "2026-12-01", p_items: [item],
    });
    const installments = {
      mode: "installments", method: "Boleto", freight: "1.00", discount: "0.01", extra: "0.00", paid_on: null,
      installments: [{ amount: "3.00", due_date: "2027-01-31" }, { amount: "3.00", due_date: "2027-02-28" }],
    };
    const call = (id, r, p) => db.query("select public.confirm_manual_purchase($1::uuid,$2::jsonb,$3::jsonb) as result",
      [id, JSON.stringify(r), JSON.stringify(p)]);
    const counts = async () => (await db.query(`select
      (select stock from public.products where sku='CABO') as stock,
      (select count(*)::int from public.purchase_receipts) as receipts,
      (select count(*)::int from public.finance_entries) as entries,
      (select count(*)::int from public.finance_settlements) as settlements`)).rows[0];
    const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    await assert.rejects(call(id, receipt(id), { ...installments, installments: installments.installments.slice(0, 1) }), /soma/i);
    assert.deepEqual(await counts(), { stock: 10, receipts: 0, entries: 0, settlements: 0 });
    const first = (await call(id, receipt(id), installments)).rows[0].result;
    assert.equal(first.already_created, false);
    assert.equal((await call(id, receipt(id), installments)).rows[0].result.already_created, true);
    await assert.rejects(call(id, receipt(id), { ...installments, extra: "0.01" }), /outra operação/i);
    await assert.rejects(call(id, receipt(id, "8"), installments), /outra operação/i);
    assert.deepEqual(await counts(), { stock: 12, receipts: 1, entries: 2, settlements: 0 });
    assert.equal((await db.query("select count(*)::int as n from public.finance_entries where source_type='purchase' and purchase_installment in (1,2)")).rows[0].n, 2);
    await assert.rejects(db.query("select public.finance_create_purchase_payable($1::uuid,$2::uuid,$3::jsonb,true)", [
      "dddddddd-dddd-4ddd-8ddd-dddddddddddd", first.receipt_id,
      JSON.stringify({ amount: "6.00", description: "Compra", competence: "2026-12-01", due_date: "2027-01-31" }),
    ]), /já possui uma conta/i);

    const cashId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const cash = { mode: "cash", method: "Pix", freight: "0", discount: "0", extra: "0", paid_on: "2026-12-30",
      installments: [{ amount: "5.01", due_date: "2026-12-30" }] };
    await call(cashId, receipt(cashId, "2"), cash);
    assert.deepEqual(await counts(), { stock: 14, receipts: 2, entries: 3, settlements: 1 });
    assert.equal((await db.query("select count(*)::int as n from public.finance_entries where source_type='purchase' and amount=settled_amount")).rows[0].n, 1);
    const invalidId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    await assert.rejects(call(invalidId, { ...receipt(invalidId, "3"), p_items: [{ ...item, product_id: "44444444-4444-4444-8444-444444444444" }] }, cash), /não encontrado/i);
    assert.deepEqual(await counts(), { stock: 14, receipts: 2, entries: 3, settlements: 1 });
    await db.exec(`
      create function public.test_fail_second_installment() returns trigger language plpgsql as $$
      begin
        if new.description like 'Compra 3/%parcela 2/2' then raise exception 'Falha financeira simulada'; end if;
        return new;
      end;
      $$;
      create trigger test_fail_second_installment before insert on public.finance_entries
        for each row execute function public.test_fail_second_installment();
    `);
    await assert.rejects(call(invalidId, receipt(invalidId, "3"), installments), /Falha financeira simulada/);
    assert.deepEqual(await counts(), { stock: 14, receipts: 2, entries: 3, settlements: 1 });
    assert.equal((await db.query("select count(*)::int as n from public.purchase_manual_requests where request_id=$1", [invalidId])).rows[0].n, 0);
    await db.exec("drop trigger test_fail_second_installment on public.finance_entries; drop function public.test_fail_second_installment()");
    await db.query("select set_config('test.user_id', $1, false)", ["22222222-2222-4222-8222-222222222222"]);
    await db.exec("set role authenticated");
    await assert.rejects(call(invalidId, receipt(invalidId, "3"), cash), /somente administradores/i);
    await assert.rejects(db.query("select public.confirm_purchase_receipt($1::uuid,'manual',null,'Fornecedor','11222333000181','3','1',null,$2::jsonb)",
      [invalidId, JSON.stringify([item])]), /dados de pagamento/i);
    await assert.rejects(db.query("select public.confirm_purchase_receipt_internal($1::uuid,'manual',null,'Fornecedor','11222333000181','3','1',null,$2::jsonb)",
      [invalidId, JSON.stringify([item])]), /permission denied/i);
    assert.equal((await db.query("select has_function_privilege('authenticated', 'public.confirm_purchase_receipt_internal(uuid,text,text,text,text,text,text,date,jsonb)', 'execute') as allowed")).rows[0].allowed, false);
    await db.exec("reset role");
    await db.query("select set_config('test.user_id', $1, false)", ["11111111-1111-4111-8111-111111111111"]);
    const xmlId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    await db.query("select public.confirm_purchase_receipt($1::uuid,'xml',$2,'Fornecedor','11222333000181','4','1',null,$3::jsonb)",
      [xmlId, "1".repeat(44), JSON.stringify([item])]);
    assert.deepEqual(await counts(), { stock: 16, receipts: 3, entries: 3, settlements: 1 });
    const parts = (await db.query("select id from public.finance_entries where source_id=$1 order by purchase_installment", [first.receipt_id])).rows;
    await db.query("select public.finance_cancel_entry($1::uuid,$2::uuid,'Correção')",
      ["10101010-1010-4010-8010-101010101010", parts[0].id]);
    const legacy = () => db.query("select public.finance_create_purchase_payable($1::uuid,$2::uuid,$3::jsonb,true)", [
      "dddddddd-dddd-4ddd-8ddd-dddddddddddd", first.receipt_id,
      JSON.stringify({ amount: "6.00", description: "Compra", competence: "2026-12-01", due_date: "2027-01-31" }),
    ]);
    await assert.rejects(legacy(), /já possui uma conta/i);
    await db.query("select public.finance_cancel_entry($1::uuid,$2::uuid,'Correção')",
      ["20202020-2020-4020-8020-202020202020", parts[1].id]);
    await legacy();
    assert.deepEqual(await counts(), { stock: 16, receipts: 3, entries: 4, settlements: 1 });
  } finally {
    await db.close();
  }
});
