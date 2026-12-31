import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("finance drafts preserve real sales and work-order migrations and their permissions", async () => {
  const db = new PGlite();
  const admin = "11111111-1111-4111-8111-111111111111";
  const staff = "22222222-2222-4222-8222-222222222222";
  const customer = "33333333-3333-4333-8333-333333333333";
  const product = "44444444-4444-4444-8444-444444444444";
  const order = "55555555-5555-4555-8555-555555555555";
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      create schema extensions;
      create schema storage;
      create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb not null default '{}');
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('test.user_id', true), '')::uuid
      $$;
      grant usage on schema auth, storage to authenticated;
      grant execute on function auth.uid() to authenticated;
      create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
      create table storage.objects (bucket_id text, name text, primary key (bucket_id, name));
      alter table storage.objects enable row level security;
      grant select, insert, delete on storage.objects to authenticated;
    `);
    const migrations = (await readdir(new URL("../supabase/migrations/", import.meta.url))).filter((name) => name.endsWith(".sql")).sort();
    for (const name of migrations) {
      let sql = await readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), "utf8");
      if (name === "20261224000000_initial_schema.sql") {
        sql = sql.replace("create extension if not exists pgcrypto;", "");
      }
      await db.exec(sql);
    }
    await db.query("insert into auth.users (id,email) values ($1,'admin@example.test'),($2,'staff@example.test')", [admin, staff]);
    await db.query("update public.profiles set role='admin' where id=$1", [admin]);
    await db.query("select set_config('test.user_id',$1,false)", [admin]);
    await db.query("insert into public.customers (id,name,phone,customer_type,tax_id) values ($1,'Cliente teste','11999999999','individual','12345678909')", [customer]);
    await db.query("insert into public.products (id,name,sku,category,stock,sale_price) values ($1,'Produto teste','TESTE','Acessórios',10,100)", [product]);
    await db.query(`insert into public.work_orders (id,customer_id,customer_name,customer_phone,device_type,reported_issue,created_by)
      values ($1,$2,'Cliente teste','11999999999','Celular','Teste',$3)`, [order, customer, admin]);
    await db.query(`insert into public.work_order_items (work_order_id,item_type,description,quantity,unit_price,created_by)
      values ($1,'service','Serviço teste',1,100,$2)`, [order, admin]);
    await db.query("select public.create_work_order_payment($1::uuid,100,'boleto',1,current_date,null)", [order]);
    await db.query("select public.create_sale($1::uuid,'pdv',$2::uuid,$3::jsonb,$4::jsonb)", [
      "66666666-6666-4666-8666-666666666666", customer,
      JSON.stringify([{ product_id: product, quantity: 1 }]),
      JSON.stringify([{ method: "boleto", amount: 100, installments: 1, first_due_date: "2027-01-31" }]),
    ]);

    const preflight = await readFile(new URL("../supabase/finance_preflight.sql", import.meta.url), "utf8");
    const initialChecks = (await db.query(preflight)).rows;
    assert.ok(initialChecks.every((row) => Number(row.ocorrencias) === 0));
    await db.query("update public.work_order_items set unit_price=60 where work_order_id=$1", [order]);
    const inconsistentChecks = (await db.query(preflight)).rows;
    assert.equal(Number(inconsistentChecks.find((row) => row.verificacao === "os_parcelas_acima_do_orcamento").ocorrencias), 1);
    await db.query("update public.work_order_items set unit_price=100 where work_order_id=$1", [order]);

    const financeDrafts = await Promise.all([
      "finance_core_draft.sql", "finance_integration_draft.sql", "finance_recurrence_draft.sql",
      "finance_purchase_draft.sql", "finance_edit_draft.sql", "finance_attachments_draft.sql", "finance_series_edit_draft.sql",
      "finance_legacy_balances_draft.sql",
    ].map((name) => readFile(new URL(`../supabase/${name}`, import.meta.url), "utf8")));
    const candidate = await readFile(new URL("../supabase/finance_candidate.sql", import.meta.url), "utf8");
    const header = "-- CANDIDATA PARA HOMOLOGACAO. NAO APLICAR EM PRODUCAO.\n-- Gerada a partir dos rascunhos financeiros; todos devem ser executados em uma transacao.\n";
    const normalizeLines = (text) => text.replace(/\r\n/g, "\n");
    assert.equal(normalizeLines(candidate), `${header}begin;\n${financeDrafts.map(normalizeLines).join("\n")}\ncommit;\n`);
    await db.exec(candidate);
    await db.exec(await readFile(new URL("../supabase/purchase_manual_finance.sql", import.meta.url), "utf8"));

    assert.equal((await db.query("select count(*)::int as total from public.finance_entries")).rows[0].total, 2);
    const saleEntry = (await db.query("select id from public.finance_entries where source_type='sale_receivable'")).rows[0].id;
    const orderEntry = (await db.query("select id from public.finance_entries where source_type='work_order_payment'")).rows[0].id;
    await db.exec("set role authenticated");
    const orderSettlement = (await db.query("select public.finance_settle($1::uuid,$2::uuid,40,current_date,'pix',null) as id",
      ["77777777-7777-4777-8777-777777777777", orderEntry])).rows[0].id;
    await db.query("select public.finance_settle($1::uuid,$2::uuid,25,current_date,'pix',null)",
      ["88888888-8888-4888-8888-888888888888", saleEntry]);
    await db.query("select public.finance_adjust_amount($1::uuid,$2::uuid,80,'Desconto acordado')",
      ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaf", saleEntry]);
    await db.query("select set_config('test.user_id',$1,false)", [staff]);
    assert.equal(Number((await db.query("select settled_amount from public.finance_work_order_balances($1)", [order])).rows[0].settled_amount), 40);
    assert.equal(Number((await db.query("select public.work_order_dashboard() as dashboard")).rows[0].dashboard.month_revenue), 40);
    await db.query("select set_config('test.user_id',$1,false)", [admin]);
    await db.query("select public.finance_reverse($1::uuid,$2::uuid,'Correção')",
      ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaad", orderSettlement]);
    assert.equal(Number((await db.query("select public.work_order_dashboard() as dashboard")).rows[0].dashboard.month_revenue), 0);
    await db.query("select public.finance_settle($1::uuid,$2::uuid,40,current_date,'pix',null)",
      ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaae", orderEntry]);
    await db.query("select set_config('test.user_id',$1,false)", [staff]);
    await assert.rejects(db.exec("update public.work_order_items set unit_price=60"), /parcelas já registradas/i);
    const receivableId = (await db.query("select id from public.accounts_receivable")).rows[0].id;
    const saleBalance = (await db.query("select amount,settled_amount from public.finance_receivable_balances(array[$1::uuid])", [receivableId])).rows[0];
    assert.deepEqual([Number(saleBalance.amount), Number(saleBalance.settled_amount)], [80, 25]);
    const orderPaymentId = (await db.query("select id from public.work_order_payments")).rows[0].id;
    await assert.rejects(db.query("select public.mark_receivable_paid($1::uuid)", [receivableId]), /módulo financeiro/i);
    await assert.rejects(db.query("select public.mark_work_order_payment_paid($1::uuid)", [orderPaymentId]), /módulo financeiro/i);
    await assert.rejects(db.exec("delete from public.work_order_payments"), /permission denied/i);
    await db.query("select set_config('test.user_id',$1,false)", [admin]);
    await db.query("select public.finance_settle($1::uuid,$2::uuid,60,current_date,'pix',null)",
      ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab", orderEntry]);
    await db.query("select public.finance_settle($1::uuid,$2::uuid,55,current_date,'pix',null)",
      ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac", saleEntry]);
    assert.equal(Number((await db.query("select public.work_order_dashboard() as dashboard")).rows[0].dashboard.month_revenue), 100);
    await db.exec("reset role");
    assert.equal((await db.query("select financial_status from public.work_orders where id=$1", [order])).rows[0].financial_status, "paid");
    assert.equal((await db.query("select payment_status from public.sales")).rows[0].payment_status, "paid");
    assert.equal((await db.query("select total_amount::text from public.sales")).rows[0].total_amount, "100.00");
    const newOrder = "99999999-9999-4999-8999-999999999999";
    await db.query(`insert into public.work_orders (id,customer_id,customer_name,customer_phone,device_type,reported_issue,created_by)
      values ($1,$2,'Cliente teste','11999999999','Celular','Teste',$3)`, [newOrder, customer, staff]);
    await db.query(`insert into public.work_order_items (work_order_id,item_type,description,quantity,unit_price,created_by)
      values ($1,'service','Serviço teste',1,100,$2)`, [newOrder, staff]);
    await db.exec("set role authenticated");
    await db.query("select public.create_work_order_payment($1::uuid,100,'boleto',1,current_date,null)", [newOrder]);
    await db.query("select public.create_sale($1::uuid,'pdv',$2::uuid,$3::jsonb,$4::jsonb)", [
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", customer,
      JSON.stringify([{ product_id: product, quantity: 1 }]),
      JSON.stringify([{ method: "pix", amount: 50, installments: 1 }, { method: "boleto", amount: 50, installments: 1, first_due_date: "2027-01-31" }]),
    ]);
    const newOrderPaymentId = (await db.query("select id from public.work_order_payments where work_order_id=$1", [newOrder])).rows[0].id;
    const newReceivableId = (await db.query("select id from public.accounts_receivable where id<>$1", [receivableId])).rows[0].id;
    await db.query("select public.mark_work_order_payment_paid($1::uuid)", [newOrderPaymentId]);
    await db.query("select public.mark_receivable_paid($1::uuid)", [newReceivableId]);
    await db.exec("reset role");
    assert.equal((await db.query("select count(*)::int as total from public.finance_entries")).rows[0].total, 5);
    assert.equal((await db.query("select financial_status from public.work_orders where id=$1", [newOrder])).rows[0].financial_status, "paid");
    assert.equal((await db.query("select payment_status from public.sales where request_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'")).rows[0].payment_status, "paid");

    const receipt = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    await db.query("insert into public.suppliers (name,tax_id) values ('Fornecedor teste','12345678909')");
    await db.query(`insert into public.purchase_receipts (id,request_id,source,supplier_name,supplier_document,invoice_number,invoice_series,created_by)
      values ($1,'cccccccc-cccc-4ccc-8ccc-cccccccccccc','manual','Fornecedor teste','12345678909','1','1',$2)`, [receipt, admin]);
    await db.query(`insert into public.purchase_receipt_items
      (receipt_id,product_id,description,commercial_unit,quantity,conversion_factor,stock_quantity,unit_cost)
      values ($1,$2,'Produto teste','UN',1,1,1,50)`, [receipt, product]);
    const stockBefore = (await db.query("select stock from public.products where id=$1", [product])).rows[0].stock;
    await db.exec("set role authenticated");
    const purchaseEntry = (await db.query("select public.finance_create_purchase_payable($1::uuid,$2::uuid,$3::jsonb,true) as id", [
      "dddddddd-dddd-4ddd-8ddd-dddddddddddd", receipt,
      JSON.stringify({ description: "Compra", amount: "50", competence: "2027-01-01", due_date: "2027-02-01" }),
    ])).rows[0].id;
    await db.query("select public.finance_cancel_entry($1::uuid,$2::uuid,'Conta incorreta')",
      ["eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", purchaseEntry]);
    await db.exec("reset role");
    assert.equal((await db.query("select stock from public.products where id=$1", [product])).rows[0].stock, stockBefore);
    assert.equal((await db.query("select count(*)::int as total from public.purchase_receipt_items where receipt_id=$1", [receipt])).rows[0].total, 1);
    await db.exec("set role authenticated");
    const request = (id) => db.query(`insert into public.work_order_parts
      (work_order_id,product_id,description,quantity,created_by) values ($1,$2,'Tela',3,$3) returning id`, [order,id,admin]);
    await assert.rejects(request(null), /work_order_part_catalog/);
    await assert.rejects(db.query(`insert into public.work_order_items(work_order_id,item_type,description,quantity,created_by)
      values ($1,'part','Sem cadastro',1,$2)`, [order,admin]), /work_order_item_catalog/);
    const part = (await request(product)).rows[0].id;
    const receive = (previous, qty, amount, due = null) => db.query(
      "select public.receive_requested_part($1,$2,$3,$4,$5,$6)", [part,product,previous,qty,amount,due]);
    const stock = async () => (await db.query("select stock from public.products where id=$1",[product])).rows[0].stock;
    await assert.rejects(receive(0,1,30), /pedido/i);
    await assert.rejects(db.query("update public.work_order_parts set status='received' where id=$1",[part]), /permission denied/);
    await db.query("select public.order_requested_part($1,$2,'Fornecedor')",[part,product]);
    assert.equal(await stock(), stockBefore);
    await assert.rejects(receive(0,4,30), /quantidade/i);
    await assert.rejects(receive(0,1,0), /valor/i);
    await receive(0,1,30);
    await assert.rejects(receive(0,1,30), /pedido/i);
    await db.query("select set_config('test.user_id',$1,false)", [staff]);
    await assert.rejects(receive(1,2,61,"2027-02-01"), /permissão/i);
    assert.equal(await stock(), stockBefore + 1);
    await db.query("select set_config('test.user_id',$1,false)", [admin]);
    await receive(1,2,61,"2027-02-01");
    await assert.rejects(receive(1,2,61,"2027-02-01"), /pedido/i);
    assert.equal(await stock(), stockBefore + 3);
    assert.deepEqual((await db.query("select status,received_quantity,received_amount::int from public.work_order_parts where id=$1",[part])).rows[0],
      {status:"received",received_quantity:3,received_amount:91});
    assert.deepEqual((await db.query(`select count(*)::int as receipts, count(f.id)::int as payables, sum(f.amount)::int as amount
      from public.work_order_part_receipts r left join public.finance_entries f on f.id=r.finance_entry_id
      where r.part_id=$1`,[part])).rows[0], {receipts:2,payables:1,amount:61});
  } finally {
    await db.close();
  }
});
