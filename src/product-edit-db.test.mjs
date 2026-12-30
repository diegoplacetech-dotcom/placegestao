import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("product edits and images require a manager, preserve stock operations and detect stale edits", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create schema auth;
      create schema storage;
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('test.user_id', true), '')::uuid
      $$;
      create function public.current_work_order_role() returns text language sql stable as $$
        select nullif(current_setting('test.role', true), '')
      $$;
      grant usage on schema auth, storage to authenticated;
      create table public.products (
        id uuid primary key, name text, sku text, category text, stock integer,
        min_stock integer, sale_price numeric, cost_price numeric, barcode text, brand text,
        model text, unit text, tax_unit text, tax_conversion_factor numeric, ncm text,
        cest text, icms_origin integer, icms_cst text, icms_csosn text, ipi_cst text,
        pis_cst text, cofins_cst text, ibs_cbs_cst text, cclasstrib text, image_path text
      );
      insert into public.products (id, name, stock) values
        ('11111111-1111-4111-8111-111111111111', 'Produto', 10);
      alter table public.products enable row level security;
      create policy "Signed-in users can read products" on public.products for select to authenticated using (true);
      create policy "Signed-in users can update products" on public.products for update to authenticated using (true) with check (true);
      grant select, update on public.products to authenticated;
      create table storage.objects (bucket_id text, name text);
      alter table storage.objects enable row level security;
      grant select, insert, delete on storage.objects to authenticated;
      create policy "Authenticated users can view product images" on storage.objects for select to authenticated using (true);
      create policy "Authenticated users can upload product images" on storage.objects for insert to authenticated with check (true);
      create policy "Authenticated users can delete product images" on storage.objects for delete to authenticated using (true);
      create function public.simulate_stock_movement() returns void language sql security definer as $$
        update public.products set stock = stock - 1 where id = '11111111-1111-4111-8111-111111111111'
      $$;
      select set_config('test.user_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', false);
      select set_config('test.role', 'staff', false);
    `);
    await db.exec(await readFile(new URL("../supabase/migrations/20261230190000_restrict_product_edits.sql", import.meta.url), "utf8"));
    const path = "11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222.png";
    await db.exec("set role authenticated");
    assert.equal((await db.query("update public.products set name = 'Tentativa' returning id")).rows.length, 0);
    await assert.rejects(db.query("insert into storage.objects values ('product-images', $1)", [path]), /row-level security/i);
    await db.query("select public.simulate_stock_movement()");
    assert.deepEqual((await db.query("select stock, version from public.products")).rows[0], { stock: 9, version: 1 });
    await db.exec("select set_config('test.role', 'manager', false)");
    await assert.rejects(db.query("update public.products set stock = 20"), /permission denied/i);
    assert.equal((await db.query("update public.products set name = 'Atualizado' where version = 0 returning id")).rows.length, 0);
    assert.equal((await db.query("update public.products set name = 'Atualizado' where version = 1 returning id")).rows.length, 1);
    await db.query("insert into storage.objects values ('product-images', $1)", [path]);
    await db.exec("select set_config('test.role', 'staff', false)");
    assert.equal((await db.query("delete from storage.objects returning name")).rows.length, 0);
    await db.exec("select set_config('test.role', 'admin', false)");
    assert.equal((await db.query("update public.products set sale_price = 12 where version = 2 returning id")).rows.length, 1);
    assert.equal((await db.query("delete from storage.objects returning name")).rows.length, 1);
  } finally {
    await db.close();
  }
});
