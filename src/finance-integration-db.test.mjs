import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("legacy receivables and work orders synchronize partial payments, adjustments and reversals", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create schema auth;
      create table auth.users (id uuid primary key);
      insert into auth.users values ('11111111-1111-4111-8111-111111111111'), ('22222222-2222-4222-8222-222222222222');
      create table public.profiles (id uuid primary key, role text);
      insert into public.profiles values ('11111111-1111-4111-8111-111111111111','admin'), ('22222222-2222-4222-8222-222222222222','staff');
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('test.user_id', true), '')::uuid
      $$;
      create function public.current_work_order_role() returns text language sql stable security definer set search_path = '' as $$
        select role from public.profiles where id=auth.uid()
      $$;
      grant usage on schema auth to authenticated;
      grant execute on function auth.uid() to authenticated;
      create table public.customers (id uuid primary key, is_active boolean not null default true);
      create table public.suppliers (id uuid primary key, is_active boolean not null default true);
      insert into public.customers (id) values ('33333333-3333-4333-8333-333333333333');
      create table public.sales (id uuid primary key, sale_number bigint, sale_type text, customer_id uuid,
        total_amount numeric(12,2), payment_status text, created_by uuid);
      create table public.sale_payments (id uuid primary key, sale_id uuid references public.sales(id),
        payment_method text, amount numeric(12,2), settled_amount numeric(12,2), created_at timestamptz not null default now());
      create table public.accounts_receivable (id uuid primary key, sale_id uuid references public.sales(id),
        sale_payment_id uuid references public.sale_payments(id), sale_number bigint, customer_id uuid,
        installment_number integer, amount numeric(12,2), due_date date, status text, paid_at timestamptz,
        created_at timestamptz not null default now(),
        check ((status='paid' and paid_at is not null) or (status='pending' and paid_at is null)));
      create table public.work_orders (id uuid primary key, os_number bigint, customer_id uuid, financial_status text);
      create table public.work_order_items (id uuid primary key, work_order_id uuid, quantity numeric, unit_price numeric, discount_amount numeric);
      create table public.work_order_payments (id uuid primary key, work_order_id uuid, amount numeric(12,2),
        method text, installment_number integer, payment_status text, due_at date, paid_at timestamptz,
        received_at timestamptz not null default now(), created_by uuid, created_at timestamptz not null default now(),
        check ((payment_status='paid' and paid_at is not null) or (payment_status='pending' and paid_at is null)));
      create function public.refresh_work_order_financial_status() returns trigger language plpgsql as $$ begin return new; end $$;
      create function public.validate_work_order_item_total() returns trigger language plpgsql as $$ begin return new; end $$;
      create function public.validate_work_order_payment() returns trigger language plpgsql as $$ begin return new; end $$;
      create trigger work_order_payments_refresh_financial_status after insert or update on public.work_order_payments
        for each row execute function public.refresh_work_order_financial_status();
      create trigger work_order_payments_validate before insert or update on public.work_order_payments
        for each row execute function public.validate_work_order_payment();
      create trigger work_order_items_validate_total before update on public.work_order_items
        for each row execute function public.validate_work_order_item_total();
      grant select, update, delete on public.work_order_payments to authenticated;
      grant select, update on public.work_order_items to authenticated;
      insert into public.sales values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',1,'pdv','33333333-3333-4333-8333-333333333333',150,'partial','11111111-1111-4111-8111-111111111111');
      insert into public.sale_payments (id,sale_id,payment_method,amount,settled_amount) values
        ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','pix',50,50),
        ('cccccccc-cccc-4ccc-8ccc-cccccccccccc','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','boleto',100,0);
      insert into public.accounts_receivable (id,sale_id,sale_payment_id,sale_number,customer_id,installment_number,amount,due_date,status)
        values ('dddddddd-dddd-4ddd-8ddd-dddddddddddd','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','cccccccc-cccc-4ccc-8ccc-cccccccccccc',1,'33333333-3333-4333-8333-333333333333',1,100,'2026-12-31','pending');
      insert into public.work_orders values ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',2,'33333333-3333-4333-8333-333333333333','pending');
      insert into public.work_order_items values ('ffffffff-ffff-4fff-8fff-ffffffffffff','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',1,100,0);
      insert into public.work_order_payments (id,work_order_id,amount,method,installment_number,payment_status,due_at,created_by)
        values ('99999999-9999-4999-8999-999999999999','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',100,'boleto',1,'pending','2026-12-31','11111111-1111-4111-8111-111111111111');
    `);
    await db.exec(await readFile(new URL("../supabase/finance_core_draft.sql", import.meta.url), "utf8"));
    const integrationSql = await readFile(new URL("../supabase/finance_integration_draft.sql", import.meta.url), "utf8");
    await db.exec("update public.work_order_items set unit_price=90");
    await assert.rejects(db.exec(integrationSql), /regularize-as antes/i);
    await db.exec("update public.work_order_items set unit_price=100");
    await db.exec(integrationSql);
    await db.exec(await readFile(new URL("../supabase/finance_edit_draft.sql", import.meta.url), "utf8"));
    assert.equal((await db.query("select count(*)::int as total from public.finance_entries")).rows[0].total, 3);
    await db.query("select public.finance_import_sale_receivable($1::uuid)", ["dddddddd-dddd-4ddd-8ddd-dddddddddddd"]);
    assert.equal((await db.query("select count(*)::int as total from public.finance_entries")).rows[0].total, 3);
    const saleEntry = (await db.query("select id from public.finance_entries where source_type='sale_receivable'")).rows[0].id;
    const orderEntry = (await db.query("select id from public.finance_entries where source_type='work_order_payment'")).rows[0].id;
    const settle = (request, id, amount) => db.query(
      "select public.finance_settle($1::uuid,$2::uuid,$3::numeric,'2026-12-28'::date,'pix'::text,null::uuid) as id",
      [request, id, amount],
    );
    await db.exec("select set_config('test.user_id', '11111111-1111-4111-8111-111111111111', false); set role authenticated;");
    await settle("10000000-0000-4000-8000-000000000001", saleEntry, "40");
    await db.query("select public.finance_adjust_amount($1::uuid,$2::uuid,80,'Desconto')", ["10000000-0000-4000-8000-000000000002", saleEntry]);
    const payment = (await settle("10000000-0000-4000-8000-000000000003", saleEntry, "40")).rows[0].id;
    await db.exec("reset role");
    let sale = (await db.query("select total_amount::text, payment_status from public.sales")).rows[0];
    assert.deepEqual(sale, { total_amount: "150.00", payment_status: "paid" });
    assert.equal((await db.query("select status from public.accounts_receivable")).rows[0].status, "paid");
    assert.equal((await db.query("select settled_amount::text from public.sale_payments where payment_method='boleto'")).rows[0].settled_amount, "100.00");
    await db.exec("set role authenticated");
    await db.query("select public.finance_reverse($1::uuid,$2::uuid,'Estorno')", ["10000000-0000-4000-8000-000000000004", payment]);
    await assert.rejects(db.query("select public.finance_adjust_amount($1::uuid,$2::uuid,80,'Desconto')",
      ["10000000-0000-4000-8000-000000000005", orderEntry]), /valor de parcelas de ordens de serviço não pode ser alterado/i);
    const changedOrder = (await db.query("select to_jsonb(e) as data from public.finance_entries e where id=$1", [orderEntry])).rows[0].data;
    changedOrder.amount = 80;
    await assert.rejects(db.query("select public.finance_edit_entry($1::uuid,$2::uuid,$3::jsonb,'Desconto')",
      ["10000000-0000-4000-8000-000000000011", orderEntry, JSON.stringify(changedOrder)]),
    /valor de parcelas de ordens de serviço não pode ser alterado/i);
    await settle("10000000-0000-4000-8000-000000000006", orderEntry, "40");
    const changeDue = async (id, request, dueDate) => {
      const entry = (await db.query("select to_jsonb(e) as data from public.finance_entries e where id=$1", [id])).rows[0].data;
      entry.due_date = dueDate;
      await db.query("select public.finance_edit_entry($1::uuid,$2::uuid,$3::jsonb,'Alteração de vencimento')",
        [request, id, JSON.stringify(entry)]);
    };
    await changeDue(saleEntry, "10000000-0000-4000-8000-000000000007", "2027-01-15");
    await changeDue(orderEntry, "10000000-0000-4000-8000-000000000008", "2027-01-16");
    await db.exec("reset role");
    assert.equal((await db.query("select due_date::text from public.accounts_receivable")).rows[0].due_date, "2027-01-15");
    assert.equal((await db.query("select due_at::text from public.work_order_payments")).rows[0].due_at, "2027-01-16");
    assert.equal((await db.query("select payment_status from public.sales")).rows[0].payment_status, "partial");
    assert.equal((await db.query("select status from public.accounts_receivable")).rows[0].status, "pending");
    assert.equal((await db.query("select financial_status from public.work_orders")).rows[0].financial_status, "partial");
    await db.query("select set_config('test.user_id', $1, false)", ["22222222-2222-4222-8222-222222222222"]);
    await db.exec("set role authenticated");
    await assert.rejects(db.exec("delete from public.work_order_payments"), /permission denied/i);
    assert.equal((await db.query("select count(*)::int as total from public.finance_entries")).rows[0].total, 0);
    await assert.rejects(db.exec("update public.work_order_items set unit_price=39"), /abaixo do valor já recebido/i);
    await assert.rejects(db.exec("update public.work_order_items set unit_price=60"), /abaixo do valor das parcelas/i);
    await assert.rejects(db.query("select public.mark_work_order_payment_paid($1::uuid)", ["99999999-9999-4999-8999-999999999999"]), /módulo financeiro/i);
    await assert.rejects(db.query("select public.mark_receivable_paid($1::uuid)", ["dddddddd-dddd-4ddd-8ddd-dddddddddddd"]), /módulo financeiro/i);
    await db.query("select set_config('test.user_id', $1, false)", ["11111111-1111-4111-8111-111111111111"]);
    await settle("10000000-0000-4000-8000-000000000009", orderEntry, "60");
    await settle("10000000-0000-4000-8000-000000000010", saleEntry, "40");
    await db.exec("reset role");
    sale = (await db.query("select total_amount::text, payment_status from public.sales")).rows[0];
    assert.deepEqual(sale, { total_amount: "150.00", payment_status: "paid" });
    assert.equal((await db.query("select financial_status from public.work_orders")).rows[0].financial_status, "paid");
    assert.equal((await db.query("select payment_status from public.work_order_payments")).rows[0].payment_status, "paid");
    await db.exec(`
      insert into public.sale_payments (id,sale_id,payment_method,amount,settled_amount) values
        ('44444444-4444-4444-8444-444444444444','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','cash',5,5)
    `);
    const newPayment = (await db.query("select amount::text, settled_amount::text from public.finance_entries where source_type='sale_payment' and source_id='44444444-4444-4444-8444-444444444444'")).rows[0];
    assert.deepEqual(newPayment, { amount: "5.00", settled_amount: "5.00" });
  } finally {
    await db.close();
  }
});
