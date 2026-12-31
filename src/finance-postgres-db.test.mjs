import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";

const psql = process.env.FINANCE_TEST_PSQL;
const port = process.env.FINANCE_TEST_PORT;
const marker = process.env.FINANCE_TEST_MARKER;
const password = process.env.FINANCE_TEST_PASSWORD;
const enabled = Boolean(psql && port && marker && password);
const admin = "11111111-1111-4111-8111-111111111111";

function command(sql, application = "finance-test") {
  const env = {
    SystemRoot: process.env.SystemRoot,
    PATH: process.env.PATH,
    PGPASSWORD: password,
    PGAPPNAME: application,
    PGCLIENTENCODING: "UTF8",
  };
  const args = ["-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1",
    "-h", "127.0.0.1", "-p", port, "-U", "finance_test_admin", "-d", "finance_validation"];
  return { executable: psql, args, env, sql };
}

function query(sql) {
  const { executable, args, env } = command(sql);
  const result = spawnSync(executable, args, { env, input: sql, encoding: "utf8", timeout: 30000 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

function openSession(application) {
  const { executable, args, env } = command("", application);
  const child = spawn(executable, args, { env, stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const done = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
  return { child, done, output: () => stdout, error: () => stderr };
}

async function waitFor(predicate, message) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(message);
}

async function competingTransactions(firstSql, secondSql) {
  const first = openSession("finance-first");
  let second;
  try {
    first.child.stdin.write(`begin; select set_config('test.user_id','${admin}',true); set local role authenticated; ${firstSql}; select 'LOCK_HELD';\n`);
    await waitFor(() => {
      if (first.child.exitCode !== null) throw new Error(`A primeira transação falhou: ${first.error()}`);
      return first.output().includes("LOCK_HELD");
    }, "A primeira transação não obteve o bloqueio.");
    second = openSession("finance-second");
    second.child.stdin.end(`begin; select set_config('test.user_id','${admin}',true); set local role authenticated; ${secondSql}; commit;\n`);
    await waitFor(() => query("select count(*) from pg_stat_activity where application_name='finance-second' and wait_event_type='Lock'") === "1",
      "A segunda transação não aguardou o bloqueio esperado.");
    first.child.stdin.end("commit;\n");
    const [firstResult, secondResult] = await Promise.all([first.done, second.done]);
    assert.equal(firstResult.code, 0, firstResult.stderr);
    return secondResult;
  } finally {
    if (first.child.exitCode === null) first.child.kill();
    if (second && second.child.exitCode === null) second.child.kill();
  }
}

test("financeiro mantém integridade em transações simultâneas no PostgreSQL", { skip: !enabled, timeout: 120000 }, async () => {
  assert.match(port, /^\d{1,5}$/);
  assert.match(marker, /^[0-9a-f-]{36}$/);
  assert.equal(query("select marker from public.finance_test_marker"), marker);
  assert.equal(query("select current_database() || ':' || inet_server_addr()::text"), "finance_validation:127.0.0.1/32");
  assert.equal(query("select count(*) from pg_roles where rolname in ('anon','authenticated')"), "0");

  query(`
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
    const sql = await readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), "utf8");
    query(`begin;\n${sql}\ncommit;`);
  }
  query(`
    insert into auth.users (id,email) values ('${admin}','admin@example.test');
    update public.profiles set role='admin' where id='${admin}';
  `);
  const checks = query(await readFile(new URL("../supabase/finance_preflight.sql", import.meta.url), "utf8"));
  assert.ok(checks.split(/\r?\n/).every((line) => line.endsWith("|0")));
  const financeDrafts = await Promise.all([
    "finance_core_draft.sql", "finance_integration_draft.sql", "finance_recurrence_draft.sql",
    "finance_purchase_draft.sql", "finance_edit_draft.sql", "finance_attachments_draft.sql", "finance_series_edit_draft.sql",
    "finance_legacy_balances_draft.sql",
  ].map((name) => readFile(new URL(`../supabase/${name}`, import.meta.url), "utf8")));
  const candidate = await readFile(new URL("../supabase/finance_candidate.sql", import.meta.url), "utf8");
  const header = "-- CANDIDATA PARA HOMOLOGACAO. NAO APLICAR EM PRODUCAO.\n-- Gerada a partir dos rascunhos financeiros; todos devem ser executados em uma transacao.\n";
  const normalizeLines = (text) => text.replace(/\r\n/g, "\n");
  assert.equal(normalizeLines(candidate), `${header}begin;\n${financeDrafts.map(normalizeLines).join("\n")}\ncommit;\n`);
  query(candidate);

  const createEntry = (request) => query(`
    select set_config('test.user_id','${admin}',false);
    set role authenticated;
    select public.finance_create_entry('${request}',
      '{"direction":"receivable","description":"Teste","amount":"100","competence":"2026-12-28","due_date":"2026-12-28"}'::jsonb);
  `).split("\n").at(-1);
  const entry = createEntry("20000000-0000-4000-8000-000000000001");
  const settle = (request, entryId, amount) =>
    `select public.finance_settle('${request}','${entryId}',${amount},'2026-12-28','pix',null)`;
  const conflict = await competingTransactions(
    settle("20000000-0000-4000-8000-000000000002", entry, 70),
    settle("20000000-0000-4000-8000-000000000003", entry, 70),
  );
  assert.notEqual(conflict.code, 0);
  assert.match(conflict.stderr, /excede o saldo pendente/i);
  assert.equal(query(`select settled_amount from public.finance_entries where id='${entry}'`), "70.00");
  assert.equal(query(`select count(*) from public.finance_settlements where entry_id='${entry}'`), "1");

  const retryEntry = createEntry("20000000-0000-4000-8000-000000000004");
  const retry = settle("20000000-0000-4000-8000-000000000005", retryEntry, 40);
  const retried = await competingTransactions(retry, retry);
  assert.equal(retried.code, 0, retried.stderr);
  assert.equal(query(`select settled_amount from public.finance_entries where id='${retryEntry}'`), "40.00");
  assert.equal(query(`select count(*) from public.finance_settlements where entry_id='${retryEntry}'`), "1");

  const customer = "33333333-3333-4333-8333-333333333333";
  const product = "44444444-4444-4444-8444-444444444444";
  const order = "55555555-5555-4555-8555-555555555555";
  query(`
    select set_config('test.user_id','${admin}',false);
    insert into public.customers (id,name,phone,customer_type,tax_id)
      values ('${customer}','Cliente teste','11999999999','individual','12345678909');
    insert into public.products (id,name,sku,category,stock,sale_price)
      values ('${product}','Produto teste','TESTE','Acessórios',10,100);
    insert into public.work_orders (id,customer_id,customer_name,customer_phone,device_type,model,color,reported_issue,created_by)
      values ('${order}','${customer}','Cliente teste','11999999999','Celular','A10','Preto','Teste','${admin}');
    insert into public.work_order_items (work_order_id,item_type,description,quantity,unit_price,created_by)
      values ('${order}','service','Serviço teste',1,100,'${admin}');
    set role authenticated;
    select public.create_sale('66666666-6666-4666-8666-666666666666','pdv','${customer}',
      '[{"product_id":"${product}","quantity":1}]'::jsonb,
      '[{"method":"boleto","amount":100,"installments":2,"first_due_date":"2027-01-31"}]'::jsonb);
  `);
  const saleEntries = query("select id from public.finance_entries where source_type='sale_receivable' order by id").split(/\r?\n/);
  assert.equal(saleEntries.length, 2);
  const simultaneousSale = await competingTransactions(
    settle("20000000-0000-4000-8000-000000000006", saleEntries[0], 50),
    settle("20000000-0000-4000-8000-000000000007", saleEntries[1], 50),
  );
  assert.equal(simultaneousSale.code, 0, simultaneousSale.stderr);
  assert.equal(query("select payment_status from public.sales"), "paid");
  assert.equal(query("select count(*) from public.accounts_receivable where status='paid'"), "2");

  const budgetRace = await competingTransactions(
    `update public.work_order_items set unit_price=60 where work_order_id='${order}'`,
    `select public.create_work_order_payment('${order}',100,'boleto',1,'2027-01-31',null)`,
  );
  assert.notEqual(budgetRace.code, 0);
  assert.match(budgetRace.stderr, /excede o saldo do orçamento/i);
  assert.equal(query(`select unit_price from public.work_order_items where work_order_id='${order}'`), "60.00");
  assert.equal(query(`select count(*) from public.work_order_payments where work_order_id='${order}'`), "0");

  const receipt = "77777777-7777-4777-8777-777777777777";
  query(`
    insert into public.suppliers (name,tax_id) values ('Fornecedor teste','12345678909');
    insert into public.purchase_receipts (id,request_id,source,supplier_name,supplier_document,invoice_number,invoice_series,created_by)
      values ('${receipt}','88888888-8888-4888-8888-888888888888','manual','Fornecedor teste','12345678909','1','1','${admin}');
  `);
  const purchase = (request) => `select public.finance_create_purchase_payable('${request}','${receipt}',
    '{"description":"Compra teste","amount":"100","competence":"2026-12-28","due_date":"2027-01-28"}'::jsonb,true)`;
  const duplicatePurchase = await competingTransactions(
    purchase("20000000-0000-4000-8000-000000000008"),
    purchase("20000000-0000-4000-8000-000000000009"),
  );
  assert.notEqual(duplicatePurchase.code, 0);
  assert.match(duplicatePurchase.stderr, /já possui uma conta a pagar ativa/i);
  assert.equal(query(`select count(*) from public.finance_entries where source_type='purchase' and source_id='${receipt}' and cancelled_at is null`), "1");
  const firstPurchase = query(`select id from public.finance_entries where source_type='purchase' and source_id='${receipt}'`);
  query(`select set_config('test.user_id','${admin}',false); set role authenticated;
    select public.finance_cancel_entry('20000000-0000-4000-8000-000000000010','${firstPurchase}','Correção');
    ${purchase("20000000-0000-4000-8000-000000000011")};`);
  assert.equal(query(`select count(*) from public.finance_entries where source_type='purchase' and source_id='${receipt}'`), "2");
  assert.equal(query(`select count(*) from public.finance_entries where source_type='purchase' and source_id='${receipt}' and cancelled_at is null`), "1");
});
