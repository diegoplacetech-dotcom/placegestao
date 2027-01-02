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
    const invalidDevice = (model,color) => db.query(`insert into public.work_orders
      (customer_id,customer_name,customer_phone,device_type,model,color,reported_issue,created_by)
      values ($1,'Cliente teste','11999999999','Celular',$2,$3,'Teste',$4)`,[customer,model,color,admin]);
    await assert.rejects(invalidDevice("","Preto"), /modelo do equipamento/);
    await assert.rejects(invalidDevice("A10","  "), /cor do equipamento/);
    await db.query(`insert into public.work_orders (id,customer_id,customer_name,customer_phone,device_type,model,color,reported_issue,created_by)
      values ($1,$2,'Cliente teste','11999999999','Celular','A10','Preto','Teste',$3)`, [order, customer, admin]);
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
    await db.exec(await readFile(new URL("../supabase/purchase_supplier_credit.sql", import.meta.url), "utf8"));
    const legacyBank = crypto.randomUUID();
    await db.query("insert into public.finance_bank_accounts(id,name) values($1,'Conta antiga')",[legacyBank]);
    await db.exec(await readFile(new URL("../supabase/finance_bank_profiles.sql", import.meta.url), "utf8"));

    assert.equal((await db.query("select count(*)::int as total from public.finance_entries")).rows[0].total, 2);
    const saleEntry = (await db.query("select id from public.finance_entries where source_type='sale_receivable'")).rows[0].id;
    const orderEntry = (await db.query("select id from public.finance_entries where source_type='work_order_payment'")).rows[0].id;
    await (await import("./pdv-cancellation-check.mjs")).checkCancellation(db,admin,staff,customer,product);
    await db.exec("set role authenticated");
    await db.exec("begin");
    for (const kind of ["pdv","nfce"]) {
      const getStock = async () => Number((await db.query("select stock from public.products where id=$1",[product])).rows[0].stock);
      const beforeSale = await getStock();
      const request = crypto.randomUUID();
      const checkout = async () => (await db.query("select public.create_sale($1,$2,null,$3::jsonb,$4::jsonb) as sale", [
        request, kind, JSON.stringify([{product_id:product,quantity:2}]),
        JSON.stringify([{method:"cash",amount:200,installments:1}])
      ])).rows[0].sale;
      const sale = await checkout();
      assert.equal(sale.nfce_status,kind === "pdv" ? "not_requested" : "awaiting_provider");
      assert.equal(await getStock(),beforeSale-2);
      assert.equal((await checkout()).sale_id,sale.sale_id);
      assert.equal(await getStock(),beforeSale-2);
    }
    await db.exec("rollback");
    const bankId = "aaaa1111-1111-4111-8111-111111111111";
    const profile = { name:"Sicoob PJ", is_active:true, bank_name:"Sicoob", bank_code:"756", agency:"0001",
      account_number:"001234", account_digit:"0", account_type:"checking", holder_name:"Empresa",
      holder_document:"11222333000181", billing_contract:"09876", api_environment:"sandbox" };
    const saveBank = (revision, changes={}, id=bankId) => db.query(
      "select public.finance_save_bank_profile($1,$2,$3::jsonb)",[id,revision,JSON.stringify({...profile,...changes})]);
    await saveBank(0,{name:"Conta antiga",account_number:"000987"},legacyBank);
    assert.equal((await db.query("select revision from public.finance_bank_accounts where id=$1",[legacyBank])).rows[0].revision,1);
    await saveBank(-1);
    const account = (await db.query("select * from public.finance_bank_accounts where id=$1",[bankId])).rows[0];
    assert.equal(account.account_number,"001234");
    await assert.rejects(saveBank(-1,{name:"Outra"},crypto.randomUUID()),/existe uma conta/);
    await assert.rejects(saveBank(account.revision,{holder_document:"11111111111"}),/Confira/);
    await assert.rejects(saveBank(account.revision,{token:"test"}),/permitido/);
    await saveBank(account.revision,{is_active:false});
    await assert.rejects(saveBank(account.revision),/alterada/);
    await db.query("select set_config('test.user_id',$1,false)",[staff]);
    await assert.rejects(saveBank(-1),/Sem acesso/);
    await db.query("select set_config('test.user_id',$1,false)",[admin]);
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
    await db.query(`insert into public.work_orders (id,customer_id,customer_name,customer_phone,device_type,model,color,reported_issue,created_by)
      values ($1,$2,'Cliente teste','11999999999','Celular','A10','Preto','Teste',$3)`, [newOrder, customer, staff]);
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
    const partVendor = (await db.query("select id from public.suppliers where tax_id='12345678909'")).rows[0].id;
    const request = (id, supplier=partVendor) => db.query(`insert into public.work_order_parts
      (work_order_id,product_id,description,quantity,created_by,supplier_id) values ($1,$2,'Tela',3,$3,$4) returning id,supplier`, [order,id,admin,supplier]);
    await assert.rejects(request(product,null), /fornecedor cadastrado/);
    await assert.rejects(request(product,crypto.randomUUID()), /fornecedor cadastrado/);
    await db.query("update public.suppliers set is_active=false where id=$1",[partVendor]);
    await assert.rejects(request(product), /fornecedor cadastrado/);
    await db.query("update public.suppliers set is_active=true where id=$1",[partVendor]);
    await assert.rejects(request(null), /work_order_part_catalog/);
    await assert.rejects(db.query(`insert into public.work_order_items(work_order_id,item_type,description,quantity,created_by)
      values ($1,'part','Sem cadastro',1,$2)`, [order,admin]), /work_order_item_catalog/);
    const part = (await request(product)).rows[0].id;
    const receive = (previous, qty, amount, due = null) => db.query(
      "select public.receive_requested_part($1,$2,$3,$4,$5,$6)", [part,product,previous,qty,amount,due]);
    const stock = async () => (await db.query("select stock from public.products where id=$1",[product])).rows[0].stock;
    await assert.rejects(receive(0,1,30), /pedido/i);
    await assert.rejects(db.query("update public.work_order_parts set status='received' where id=$1",[part]), /permission denied/);
    await assert.rejects(db.query("select public.order_requested_part($1,$2,'')",[part,product]),/fornecedor cadastrado/);
    await db.query("select public.order_requested_part($1,$2,$3)",[part,product,partVendor]);
    assert.equal((await db.query("select supplier from public.work_order_parts where id=$1",[part])).rows[0].supplier,"Fornecedor teste");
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
    const ids = [(await request(product)).rows[0].id, (await request(product)).rows[0].id];
    for (const id of ids) await db.query("select public.order_requested_part($1,$2,$3)",[id,product,partVendor]);
    const invoice = {
      p_request_id:"94949494-9494-4494-8494-949494949494", p_source:"manual", p_access_key:null,
      p_supplier_name:"Fornecedor teste", p_supplier_document:"12345678909", p_invoice_number:"22",
      p_invoice_series:"1", p_issue_date:"2026-12-31", invoice_total:"45.00",
      p_items:ids.map((id,i)=>({part_id:id,previous:0,description:"Produto teste",supplier_code:"TESTE",
        commercial_unit:"UN",quantity:i ? "1":"3",unit_cost:"10.00",conversion_factor:"1",product_id:product,new_product:null})),
    };
    const payment = {mode:"installments",method:"Boleto",paid_on:null,freight:"5.00",discount:"0",extra:"0",
      installments:[{amount:"22.50",due_date:"2027-01-31"},{amount:"22.50",due_date:"2027-02-28"}]};
    const post = async (payload) => (await db.query("select public.confirm_part_invoice($1,$2,$3) as result",
      [payload.p_request_id,JSON.stringify(payload),JSON.stringify(payment)])).rows[0].result;
    await assert.rejects(post({...invoice,invoice_total:"45.01"}),/total calculado/i);
    const stale = structuredClone(invoice);
    stale.p_items[1].previous = 1;
    await assert.rejects(post(stale),/solicitação mudou/i);
    assert.equal(await stock(), stockBefore + 3);
    const result = await post(invoice);
    assert.equal(result.already_created,false);
    assert.equal((await post(invoice)).already_created,true);
    assert.equal(await stock(), stockBefore + 7);
    assert.equal((await db.query("select cost_price::int as cost from public.products where id=$1",[product])).rows[0].cost,10);
    assert.deepEqual((await db.query(`select status,received_quantity,unit_cost::int from public.work_order_parts
      where id=any($1::uuid[]) order by received_quantity`,[ids])).rows,[
      {status:"ordered",received_quantity:1,unit_cost:10},{status:"received",received_quantity:3,unit_cost:10}]);
    assert.deepEqual((await db.query(`select count(*)::int as installments,sum(amount)::int as amount
      from public.finance_entries where source_type='purchase' and source_id=$1`,[result.receipt_id])).rows[0],
      {installments:2,amount:45});
    assert.equal((await db.query("select count(*)::int as n from public.work_order_part_receipts where purchase_receipt_id=$1",[result.receipt_id])).rows[0].n,2);
    const delivered = (await db.query("select id from public.work_order_part_receipts where part_id=$1",[ids[0]])).rows[0].id;
    const vendor = (await db.query("select supplier_id from public.purchase_receipts where id=$1",[result.receipt_id])).rows[0].supplier_id;
    const reserve = (id,qty,send=false) => db.query("select public.start_supplier_return($1,$2,$3,$4,'Não utilizada',$5)",[id,delivered,vendor,qty,send]);
    const one = crypto.randomUUID(),two=crypto.randomUUID(),three=crypto.randomUUID();
    const processReturns = (keys,action) => db.query("select public.process_supplier_returns($1,$2,'Teste')",[keys,action]);
    const record = (kind,id,value) => db.query("select public.record_supplier_credit(gen_random_uuid(),$1,$2,$3,$4,current_date,'Conferido',null)",[vendor,kind,id,value]);
    const balance = async () => (await db.query("select coalesce(sum(amount),0)::int as n from public.supplier_credit_moves where supplier_id=$1",[vendor])).rows[0].n;
    const before = await stock();
    await reserve(one,1);
    await reserve(two,1);
    assert.equal(await stock(),before);
    assert.equal((await db.query("select return_reserved as n from public.products where id=$1",[product])).rows[0].n,2);
    await db.exec("reset role");
    await assert.rejects(db.query("update public.products set stock=1 where id=$1",[product]),/check constraint/i);
    await db.exec("set role authenticated");
    await assert.rejects(reserve(three,2),/saldo/i);
    await assert.rejects(record("credit",one,10),/devolução/i);
    await processReturns([one,two],"send");
    await assert.rejects(processReturns([one],"send"),/situação/i);
    await reserve(three,1,true);
    assert.equal(await stock(),before-3);
    await processReturns([three],"reject");
    await processReturns([three],"restore");
    assert.equal(await stock(),before-2);
    await db.query("select set_config('test.user_id',$1,false)",[staff]);
    await assert.rejects(record("credit",one,10),/permissão/i);
    await db.query("select set_config('test.user_id',$1,false)",[admin]);
    await record("credit",one,10);
    await assert.rejects(record("credit",one,10),/devolução/i);
    await record("credit",two,8);
    await record("opening",null,12);
    assert.equal(await balance(),30);
    await assert.rejects(record("adjustment",null,-31),/insuficiente/i);
    const purchase = async (id,number,cost,credit) => {
      const net=cost-credit;
      const payload={...invoice,p_request_id:id,p_invoice_number:number,p_items:[{...invoice.p_items[0],quantity:"1",unit_cost:String(cost)}]};
      return (await db.query("select public.confirm_manual_purchase($1,$2,$3) as value",[id,JSON.stringify(payload),
        JSON.stringify({...payment,mode:net?"installments":"credit",freight:"0",supplier_credit:String(credit),
          installments:net?[{amount:String(net),due_date:"2027-02-01"}]:[]})])).rows[0].value;
    };
    const key=crypto.randomUUID();
    const full=await purchase(key,"23",20,20);
    assert.equal((await purchase(key,"23",20,20)).already_created,true);
    assert.equal(await balance(),10);
    assert.equal((await db.query("select count(*)::int as n from public.finance_entries where source_id=$1",[full.receipt_id])).rows[0].n,0);
    await assert.rejects(purchase(crypto.randomUUID(),"24",25,11),/insuficiente/i);
    const partial=await purchase(crypto.randomUUID(),"24",25,10);
    assert.equal(await balance(),0);
    assert.equal((await db.query("select amount::int as n from public.finance_entries where source_id=$1",[partial.receipt_id])).rows[0].n,15);
    assert.equal(await stock(),before);
    const unused = crypto.randomUUID();
    await reserve(unused,1);
    await processReturns([unused],"cancel");
    assert.equal((await db.query("select return_reserved as n from public.products where id=$1",[product])).rows[0].n,0);

    // A single OS part uses the same invoice RPC as a batch.
    await record("adjustment",null,12);
    const singleId = crypto.randomUUID();
    const singleInvoice = { ...invoice, p_request_id:singleId, p_invoice_number:"25", invoice_total:"4.00",
      p_items:[{...invoice.p_items[1],previous:1}] };
    const receiveOne = () => db.query("select public.confirm_part_invoice($1,$2,$3)",
      [singleId,JSON.stringify(singleInvoice),JSON.stringify({...payment,freight:"0",supplier_credit:"6",
        installments:[{amount:"4",due_date:"2027-02-01"}]})]);
    await receiveOne();
    await receiveOne();
    assert.equal(await balance(),6);
    assert.equal(await stock(),before+1);
    assert.equal((await db.query(`select sum(e.amount)::int as amount from public.finance_entries e
      join public.purchase_receipts r on r.id=e.source_id where r.request_id=$1`,[singleId])).rows[0].amount,4);

    await db.exec("reset role");
    await db.exec(await readFile(new URL("../supabase/work_order_billing_indicator.sql",import.meta.url),"utf8"));
    const prepaid = crypto.randomUUID();
    await db.exec("reset role");
    await db.query("select set_config('test.user_id',$1,false)", [admin]);
    await db.query(`insert into public.work_orders (id,customer_id,customer_name,customer_phone,device_type,model,color,reported_issue,created_by,technician_id)
      values ($1,$2,'Cliente teste','11999999999','Celular','A10','Preto','Teste',$3,$4)`, [prepaid,customer,admin,staff]);
    await db.query(`insert into public.work_order_items (work_order_id,item_type,description,quantity,unit_price,created_by)
      values ($1,'service','Reparo',1,100,$2)`, [prepaid,admin]);
    await db.exec("set role authenticated");
    const paidOn = async () => (await db.query("select public.work_order_paid_on($1)::text as d", [prepaid])).rows[0].d;
    const advance = amount => db.query("select public.create_work_order_payment($1,$2,'pix',1,null,'Antecipado')",[prepaid,amount]);
    const billedIndicator = async () => (await db.query("select public.os_faturada(o) as billed from public.work_orders o where o.id=$1",[prepaid])).rows[0].billed;
    await db.exec("begin");
    await db.query("select public.create_work_order_payment($1,40,'boleto',1,current_date,null)",[prepaid]);
    await db.query("update public.work_orders set status='completed',completion_description='Reparo',final_tests='OK',warranty_months=3 where id=$1",[prepaid]);
    assert.equal(await billedIndicator(),false);
    await db.query("select public.create_work_order_payment($1,60,'boleto',1,current_date,null)",[prepaid]);
    assert.equal(await billedIndicator(),true);
    assert.equal(await paidOn(),null);
    await db.exec("rollback");
    await advance(40);
    assert.equal(await billedIndicator(),false);
    assert.equal(await paidOn(),null);
    await advance(60);
    assert.equal(await billedIndicator(),false);
    const today = (await db.query("select current_date::text as d")).rows[0].d;
    assert.equal(await paidOn(),today);
    await assert.rejects(advance(100));
    await db.exec("reset role");
    await db.query("update public.profiles set role='technician' where id=$1",[staff]);
    await db.query("select set_config('test.user_id',$1,false)", [staff]);
    await db.exec("set role authenticated");
    assert.equal(await paidOn(),today);
    await db.query(`update public.work_orders set status='completed',completion_description='Reparo',final_tests='OK',warranty_months=3 where id=$1`,[prepaid]);
    assert.equal(await billedIndicator(),true);
    await db.exec("reset role");
    assert.equal((await db.query("select status from public.work_orders where id=$1",[prepaid])).rows[0].status,"completed");
    assert.equal((await db.query(`select count(*)::int as n from public.finance_entries e
      join public.work_order_payments p on p.id=e.source_id where p.work_order_id=$1`,[prepaid])).rows[0].n,2);
    await db.exec("set role authenticated");
    await assert.rejects(db.query(`insert into public.products (name,sku,category,catalog_visible,sale_price)
      values ('Privado','PRIVADO','Teste',true,99)`),/gerentes/);
    await db.exec("reset role");
    await db.query("select set_config('test.user_id',$1,false)",[admin]);
    await db.exec("set role authenticated");
    const imagePath = product + "/" + crypto.randomUUID() + ".webp";
    const galleryPath = product + "/" + crypto.randomUUID() + ".jpg";
    await assert.rejects(db.query("update public.products set catalog_images=array[$1] where id=$2",[crypto.randomUUID()+"/"+crypto.randomUUID()+".jpg",product]),/galeria/);
    await db.query("update public.products set catalog_visible=true,catalog_pix=90,catalog_installments=3,image_path=$2,catalog_images=array[$3],catalog_colors=array['Azul'],catalog_sizes=array[128,256] where id=$1",[product,imagePath,galleryPath]);
    await db.exec("reset role");
    await db.query("insert into storage.objects (bucket_id,name) values ('product-images',$1),('product-images','private.webp')",[imagePath]);
    await db.exec("grant usage on schema storage to anon; grant select on storage.objects to anon; set role anon");
    const catalog = async () => (await db.query("select public.storefront_catalog() as data")).rows[0].data.products;
    const listed = await catalog();
    assert.equal(listed.length,1);
    assert.deepEqual(listed[0].images,[galleryPath]);
    assert.deepEqual(listed[0].colors,["Azul"]);
    assert.deepEqual(listed[0].sizes,[128,256]);
    assert.equal((await db.query("select public.catalog_image_visible($1) as ok",[galleryPath])).rows[0].ok,true);
    assert.equal(listed[0].pix,90);
    assert.equal(listed[0].installments,3);
    assert.equal(listed[0].available,true);
    assert.equal("cost_price" in listed[0],false);
    assert.equal("stock" in listed[0],false);
    await assert.rejects(db.query("select * from public.products"),/permission denied/);
    assert.deepEqual((await db.query("select name from storage.objects")).rows,[{name:imagePath}]);
    await db.exec("reset role");
    const prices=[{color:"Azul",size:128,pix:90,card:100},{color:"Azul",size:256,pix:120,card:135}];
    const priceUpdate = rows => db.query("update public.products set catalog_variants=$2 where id=$1",[product,JSON.stringify(rows)]);
    await db.exec("set role authenticated");
    await assert.rejects(priceUpdate([prices[0],prices[0]]),/repetida/);
    await assert.rejects(priceUpdate([{...prices[0],color:"Verde"}]),/inválida/);
    await assert.rejects(priceUpdate([{...prices[0],pix:110}]),/preços/);
    await priceUpdate(prices);
    await db.exec("reset role; set role anon");
    assert.deepEqual((await catalog())[0].variants,prices);
    await db.exec("reset role");
    await db.query("update public.products set stock=0 where id=$1",[product]);
    await db.exec("set role anon");
    assert.equal((await catalog())[0].available,false);
    assert.equal((await db.query("select public.catalog_quantity_available($1,1) as ok",[product])).rows[0].ok,true);
    assert.equal((await db.query("select public.catalog_is_preorder($1,1) as ok",[product])).rows[0].ok,true);
    await db.exec("reset role");
    await db.query("update public.products set catalog_visible=false where id=$1",[product]);
    await db.exec("set role anon");
    assert.deepEqual(await catalog(),[]);
    assert.equal((await db.query("select public.catalog_image_visible($1) as ok",[galleryPath])).rows[0].ok,false);
    assert.equal((await db.query("select public.catalog_is_preorder($1,1) as ok",[product])).rows[0].ok,null);
    assert.equal((await db.query("select name from storage.objects")).rows.length,0);
    await (await import("./admin-logs-check.mjs")).checkLogs(db,admin,staff,product,customer);
  } finally {
    await db.close();
  }
});
