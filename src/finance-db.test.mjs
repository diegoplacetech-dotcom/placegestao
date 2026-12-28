import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("financial settlements, adjustments and reversals are atomic, authorized and auditable", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create schema auth;
      create table auth.users (id uuid primary key);
      insert into auth.users values
        ('11111111-1111-4111-8111-111111111111'),
        ('22222222-2222-4222-8222-222222222222'),
        ('33333333-3333-4333-8333-333333333333');
      create table public.profiles (id uuid primary key, role text not null);
      insert into public.profiles values
        ('11111111-1111-4111-8111-111111111111', 'admin'),
        ('22222222-2222-4222-8222-222222222222', 'manager'),
        ('33333333-3333-4333-8333-333333333333', 'staff');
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
      insert into public.suppliers (id) values ('19191919-1919-4191-8191-191919191919');
      create table public.purchase_receipts (id uuid primary key, supplier_id uuid not null references public.suppliers(id));
      insert into public.purchase_receipts values ('20202020-2020-4202-8202-202020202020', '19191919-1919-4191-8191-191919191919');
      create schema storage;
      create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
      create table storage.objects (bucket_id text, name text, primary key (bucket_id, name));
      alter table storage.objects enable row level security;
      grant usage on schema storage to authenticated;
      grant select, insert, delete on storage.objects to authenticated;
    `);
    await db.exec(await readFile(new URL("../supabase/finance_core_draft.sql", import.meta.url), "utf8"));
    await db.exec(await readFile(new URL("../supabase/finance_recurrence_draft.sql", import.meta.url), "utf8"));
    await db.exec(await readFile(new URL("../supabase/finance_purchase_draft.sql", import.meta.url), "utf8"));
    await db.exec(await readFile(new URL("../supabase/finance_edit_draft.sql", import.meta.url), "utf8"));
    await db.exec(await readFile(new URL("../supabase/finance_attachments_draft.sql", import.meta.url), "utf8"));
    await db.exec(await readFile(new URL("../supabase/finance_series_edit_draft.sql", import.meta.url), "utf8"));
    await db.exec(`
      insert into public.finance_entries (
        id, request_id, direction, description, original_amount, amount, competence, due_date, created_by
      ) values (
        'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        'receivable', 'Venda', 100, 100, '2026-12-01', '2026-12-31', '11111111-1111-4111-8111-111111111111'
      );
      select set_config('test.user_id', '11111111-1111-4111-8111-111111111111', false);
      set role authenticated;
    `);
    const entry = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const settle = (request, amount) => db.query(
      "select public.finance_settle($1::uuid,$2::uuid,$3::numeric,'2026-12-28'::date,'pix'::text,null::uuid) as id",
      [request, entry, amount],
    );
    const adjust = (request, amount, reason = "Desconto") => db.query(
      "select public.finance_adjust_amount($1::uuid,$2::uuid,$3::numeric,$4::text) as id",
      [request, entry, amount, reason],
    );
    const reverse = (request, settlement, reason = "Pagamento incorreto") => db.query(
      "select public.finance_reverse($1::uuid,$2::uuid,$3::text) as id",
      [request, settlement, reason],
    );
    const state = async () => (await db.query("select original_amount::text, amount::text, settled_amount::text from public.finance_entries where id=$1", [entry])).rows[0];
    const settlementRequest = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const payment = (await settle(settlementRequest, "40.00")).rows[0].id;
    assert.equal((await settle(settlementRequest, "40.00")).rows[0].id, payment);
    await assert.rejects(settle(settlementRequest, "41"), /outra operação/i);
    await assert.rejects(settle("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", "60.01"), /excede/i);
    await assert.rejects(settle("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", "0.001"), /válidos/i);
    await assert.rejects(settle("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", "NaN"), /válidos/i);
    await assert.rejects(adjust("ffffffff-ffff-4fff-8fff-ffffffffffff", "39.99"), /estorne/i);
    await db.query("select set_config('test.user_id', $1, false)", ["22222222-2222-4222-8222-222222222222"]);
    await assert.rejects(adjust("ffffffff-ffff-4fff-8fff-ffffffffffff", "90"), /administradores/i);
    await db.query("select set_config('test.user_id', $1, false)", ["11111111-1111-4111-8111-111111111111"]);
    const adjustment = (await adjust("ffffffff-ffff-4fff-8fff-ffffffffffff", "90")).rows[0].id;
    assert.equal((await adjust("ffffffff-ffff-4fff-8fff-ffffffffffff", "90")).rows[0].id, adjustment);
    assert.deepEqual(await state(), { original_amount: "100.00", amount: "90.00", settled_amount: "40.00" });
    const reversalRequest = "99999999-9999-4999-8999-999999999999";
    const reversal = (await reverse(reversalRequest, payment)).rows[0].id;
    assert.equal((await reverse(reversalRequest, payment)).rows[0].id, reversal);
    await assert.rejects(reverse("88888888-8888-4888-8888-888888888888", payment), /já foi estornada/i);
    assert.deepEqual(await state(), { original_amount: "100.00", amount: "90.00", settled_amount: "0.00" });
    await assert.rejects(db.query("delete from public.finance_entries where id=$1", [entry]), /permission denied/i);
    const creationRequest = "77777777-7777-4777-8777-777777777777";
    const draft = { direction: "payable", description: "Aluguel", amount: "120.00", competence: "2026-12-01", due_date: "2026-12-31", expense_kind: "fixed" };
    const create = (data) => db.query("select public.finance_create_entry($1::uuid,$2::jsonb) as id", [creationRequest, JSON.stringify(data)]);
    const createdId = (await create(draft)).rows[0].id;
    assert.equal((await create(draft)).rows[0].id, createdId);
    await assert.rejects(create({ ...draft, amount: "121.00" }), /outra operação/i);
    await assert.rejects(db.query("select public.finance_create_entry($1::uuid,$2::jsonb)",
      ["31313131-3131-4313-8313-313131313131", JSON.stringify({ ...draft, due_date: "10000-01-01" })]), /check constraint/i);
    const centerA = "44444444-4444-4444-8444-444444444444";
    const centerB = "55555555-5555-4555-8555-555555555555";
    await db.query("select public.finance_save_dictionary('cost_center',$1::uuid,'Loja',null,true)", [centerA]);
    await db.query("select public.finance_save_dictionary('cost_center',$1::uuid,'Oficina',null,true)", [centerB]);
    const allocations = [{ cost_center_id: centerA, basis_points: 6000 }, { cost_center_id: centerB, basis_points: 4000 }];
    const allocate = (data, request = "27272727-2727-4272-8272-272727272727") => db.query(
      "select public.finance_set_allocations($1::uuid,$2::uuid,$3::jsonb,'Rateio inicial')", [request, createdId, JSON.stringify(data)],
    );
    await allocate(allocations);
    await allocate(allocations);
    await assert.rejects(allocate([{ cost_center_id: centerA, basis_points: 2000 }]), /outra operação/i);
    await assert.rejects(allocate([{ cost_center_id: centerA, basis_points: 2000 }], "28282828-2828-4282-8282-282828282828"), /100%/i);
    await assert.rejects(allocate([{ cost_center_id: centerA, basis_points: 5000 }, { cost_center_id: centerA, basis_points: 5000 }], "29292929-2929-4292-8292-292929292929"), /distintos/i);
    assert.equal((await db.query("select sum(basis_points)::int as total from public.finance_allocations where entry_id=$1", [createdId])).rows[0].total, 10000);
    assert.equal((await db.query("select count(*)::int as total from public.finance_allocation_history where entry_id=$1", [createdId])).rows[0].total, 1);
    const edit = (request, data) => db.query("select public.finance_edit_entry($1::uuid,$2::uuid,$3::jsonb,'Correção') as id",
      [request, createdId, JSON.stringify(data)]);
    const editData = { ...draft, description: "Aluguel corrigido", amount: "130.00" };
    await db.query("select set_config('test.user_id', $1, false)", ["22222222-2222-4222-8222-222222222222"]);
    await assert.rejects(edit("23232323-2323-4232-8232-232323232323", editData), /administradores/i);
    await db.query("select set_config('test.user_id', $1, false)", ["11111111-1111-4111-8111-111111111111"]);
    const editId = (await edit("23232323-2323-4232-8232-232323232323", editData)).rows[0].id;
    assert.equal((await edit("23232323-2323-4232-8232-232323232323", editData)).rows[0].id, editId);
    await assert.rejects(edit("23232323-2323-4232-8232-232323232323", { ...editData, amount: "140.00" }), /outra operação/i);
    assert.deepEqual((await db.query("select description, original_amount::text, amount::text from public.finance_entries where id=$1", [createdId])).rows[0],
      { description: "Aluguel corrigido", original_amount: "120.00", amount: "130.00" });
    const attachmentPath = `${createdId}/11111111-1111-4111-8111-111111111111/24242424-2424-4242-8242-242424242424.pdf`;
    await assert.rejects(db.query("select public.finance_register_attachment($1::uuid,$2::text,'Comprovante.pdf')", [createdId, attachmentPath]), /não encontrado no armazenamento/i);
    await db.query("insert into storage.objects (bucket_id,name) values ('finance-attachments',$1)", [attachmentPath]);
    const registerAttachment = (name) => db.query("select public.finance_register_attachment($1::uuid,$2::text,$3::text) as id", [createdId, attachmentPath, name]);
    const attachmentId = (await registerAttachment("Comprovante.pdf")).rows[0].id;
    assert.equal((await registerAttachment("Comprovante.pdf")).rows[0].id, attachmentId);
    await assert.rejects(registerAttachment("Outro nome.pdf"), /outra operação/i);
    await db.query("delete from storage.objects where name=$1", [attachmentPath]);
    assert.equal((await db.query("select count(*)::int as total from storage.objects where name=$1", [attachmentPath])).rows[0].total, 1);
    const cancelRequest = "66666666-6666-4666-8666-666666666666";
    const cancel = (reason) => db.query("select public.finance_cancel_entry($1::uuid,$2::uuid,$3::text)", [cancelRequest, createdId, reason]);
    await cancel("Lançamento incorreto");
    await cancel("Lançamento incorreto");
    await assert.rejects(cancel("Outro motivo"), /já foi cancelado/i);
    assert.equal((await db.query("select count(*)::int as total from public.finance_entry_history where entry_id=$1", [createdId])).rows[0].total, 4);
    const seriesTemplate = { direction: "payable", description: "Aluguel", competence: "2027-01-31", expense_kind: "fixed" };
    const seriesRequest = "12121212-1212-4121-8121-121212121212";
    const installments = { series_type: "installments", frequency: "monthly", start_date: "2027-01-31", count: 3, amount: "100.00", template: seriesTemplate };
    const createSeries = (request, data) => db.query("select public.finance_create_series($1::uuid,$2::jsonb) as id", [request, JSON.stringify(data)]);
    const installmentId = (await createSeries(seriesRequest, installments)).rows[0].id;
    assert.equal((await createSeries(seriesRequest, installments)).rows[0].id, installmentId);
    await assert.rejects(createSeries(seriesRequest, { ...installments, amount: "101.00" }), /outra operação/i);
    assert.deepEqual((await db.query(
      "select due_date::text, amount::text from public.finance_entries where series_id=$1 order by occurrence_index", [installmentId],
    )).rows, [
      { due_date: "2027-01-31", amount: "33.34" },
      { due_date: "2027-02-28", amount: "33.33" },
      { due_date: "2027-03-31", amount: "33.33" },
    ]);
    await assert.rejects(createSeries("13131313-1313-4131-8131-131313131313", { ...installments, end_date: "2027-02-28" }), /não comporta/i);
    const recurring = { ...installments, series_type: "recurring", count: null, amount: "100.00", generate_through: "2027-03-31" };
    const recurringId = (await createSeries("14141414-1414-4141-8141-141414141414", recurring)).rows[0].id;
    const generate = (through) => db.query("select public.finance_generate_series($1::uuid,$2::date) as total", [recurringId, through]);
    assert.equal((await generate("2027-03-31")).rows[0].total, 0);
    assert.equal((await generate("2027-05-31")).rows[0].total, 2);
    assert.equal((await generate("2027-05-31")).rows[0].total, 0);
    assert.equal((await db.query("select count(*)::int as total from public.finance_entries where series_id=$1", [recurringId])).rows[0].total, 5);
    const occurrences = (await db.query("select id from public.finance_entries where series_id=$1 order by occurrence_index", [recurringId])).rows;
    await db.query("select public.finance_settle($1::uuid,$2::uuid,100,'2027-01-31','pix',null)",
      ["16161616-1616-4161-8161-161616161616", occurrences[0].id]);
    await db.query("select public.finance_settle($1::uuid,$2::uuid,80,'2027-02-28','pix',null)",
      ["17171717-1717-4171-8171-171717171717", occurrences[1].id]);
    const adjustSeries = (amount) => db.query(
      "select public.finance_adjust_series_amount($1::uuid,$2::uuid,$3::uuid,$4::numeric,'Reajuste do contrato') as id",
      ["18181818-1818-4181-8181-181818181818", recurringId, occurrences[0].id, amount],
    );
    await assert.rejects(adjustSeries("70"), /estorne/i);
    assert.equal((await db.query("select amount::text from public.finance_entries where id=$1", [occurrences[2].id])).rows[0].amount, "100.00");
    const seriesAdjustment = (await adjustSeries("120")).rows[0].id;
    assert.equal((await adjustSeries("120")).rows[0].id, seriesAdjustment);
    await assert.rejects(adjustSeries("130"), /outra operação/i);
    assert.deepEqual((await db.query(
      "select amount::text from public.finance_entries where series_id=$1 order by occurrence_index", [recurringId],
    )).rows.map((row) => row.amount), ["100.00", "120.00", "120.00", "120.00", "120.00"]);
    const editSeries = (changes) => db.query(
      "select public.finance_edit_series($1::uuid,$2::uuid,$3::uuid,$4::jsonb,'Correção contratual') as id",
      ["25252525-2525-4252-8252-252525252525", recurringId, occurrences[0].id, JSON.stringify(changes)],
    );
    const futureChanges = { description: "Aluguel reajustado", amount: "140.00" };
    const seriesEdit = (await editSeries(futureChanges)).rows[0].id;
    assert.equal((await editSeries(futureChanges)).rows[0].id, seriesEdit);
    await assert.rejects(editSeries({ ...futureChanges, amount: "150" }), /outra operação/i);
    assert.deepEqual((await db.query(
      "select description,amount::text from public.finance_entries where series_id=$1 order by occurrence_index", [recurringId],
    )).rows.map((row) => [row.description, row.amount]), [
      ["Aluguel", "100.00"], ["Aluguel reajustado", "140.00"], ["Aluguel reajustado", "140.00"],
      ["Aluguel reajustado", "140.00"], ["Aluguel reajustado", "140.00"],
    ]);
    assert.equal((await generate("2027-06-30")).rows[0].total, 1);
    assert.deepEqual((await db.query(
      "select description,amount::text from public.finance_entries where series_id=$1 and occurrence_index=5", [recurringId],
    )).rows[0], { description: "Aluguel reajustado", amount: "140.00" });
    await db.query("select public.finance_edit_series($1::uuid,$2::uuid,$3::uuid,$4::jsonb,'Novo acordo')",
      ["26262626-2626-4262-8262-262626262626", recurringId, occurrences[1].id,
        JSON.stringify({ description: "Aluguel renegociado", amount: "80.00" })]);
    assert.deepEqual((await db.query(
      "select description,amount::text,settled_amount::text from public.finance_entries where id=$1", [occurrences[1].id],
    )).rows[0], { description: "Aluguel renegociado", amount: "80.00", settled_amount: "80.00" });
    assert.equal((await db.query("select description from public.finance_entries where id=$1", [occurrences[0].id])).rows[0].description, "Aluguel");
    await db.query("select public.finance_edit_series($1::uuid,$2::uuid,$3::uuid,$4::jsonb,'Novo calendário')",
      ["30303030-3030-4303-8303-303030303030", recurringId, occurrences[1].id,
        JSON.stringify({ due_date: "2027-03-15", competence: "2027-03-01" })]);
    assert.deepEqual((await db.query(
      "select due_date::text,competence::text from public.finance_entries where series_id=$1 and occurrence_index between 1 and 2 order by occurrence_index", [recurringId],
    )).rows, [
      { due_date: "2027-02-28", competence: "2027-02-28" },
      { due_date: "2027-04-15", competence: "2027-04-01" },
    ]);
    assert.equal((await generate("2027-08-15")).rows[0].total, 1);
    assert.deepEqual((await db.query(
      "select due_date::text,competence::text from public.finance_entries where series_id=$1 and occurrence_index=6", [recurringId],
    )).rows[0], { due_date: "2027-08-15", competence: "2027-08-01" });
    const boundedSeries = (await createSeries("32323232-3232-4232-8232-323232323232", {
      ...recurring, end_date: "2027-03-31", generate_through: null,
    })).rows[0].id;
    const boundedOccurrences = (await db.query(
      "select id from public.finance_entries where series_id=$1 order by occurrence_index", [boundedSeries],
    )).rows;
    await db.query("select public.finance_edit_series($1::uuid,$2::uuid,$3::uuid,$4::jsonb,'Novo calendário')",
      ["33333333-3333-4333-8333-333333333334", boundedSeries, boundedOccurrences[1].id,
        JSON.stringify({ due_date: "2027-04-15" })]);
    assert.deepEqual((await db.query(
      "select due_date::text from public.finance_entries where series_id=$1 order by occurrence_index", [boundedSeries],
    )).rows.map((row) => row.due_date), ["2027-01-31", "2027-04-15", "2027-05-15"]);
    assert.equal((await db.query("select public.finance_generate_series($1::uuid,'2027-12-31'::date) as total",
      [boundedSeries])).rows[0].total, 0);
    await assert.rejects(createSeries("15151515-1515-4151-8151-151515151515", { ...recurring, generate_through: null }), /até que data/i);
    const purchaseRequest = "21212121-2121-4212-8212-212121212121";
    const purchaseData = { description: "Compra revisada", amount: "150.00", competence: "2027-01-01", due_date: "2027-02-01" };
    const purchasePayable = (request, data, reviewed) => db.query(
      "select public.finance_create_purchase_payable($1::uuid,'20202020-2020-4202-8202-202020202020'::uuid,$2::jsonb,$3::boolean) as id",
      [request, JSON.stringify(data), reviewed],
    );
    await assert.rejects(purchasePayable(purchaseRequest, purchaseData, false), /revisão/i);
    const purchaseEntry = (await purchasePayable(purchaseRequest, purchaseData, true)).rows[0].id;
    assert.equal((await purchasePayable(purchaseRequest, purchaseData, true)).rows[0].id, purchaseEntry);
    await assert.rejects(purchasePayable("22222222-2222-4222-8222-222222222222", purchaseData, true), /já possui/i);
    await assert.rejects(purchasePayable(purchaseRequest, { ...purchaseData, amount: "151" }, true), /outra operação/i);
    assert.deepEqual((await db.query("select direction, source_type, supplier_id, amount::text from public.finance_entries where id=$1", [purchaseEntry])).rows[0], {
      direction: "payable", source_type: "purchase", supplier_id: "19191919-1919-4191-8191-191919191919", amount: "150.00",
    });
    const purchaseSettlement = (await db.query("select public.finance_settle($1::uuid,$2::uuid,10,'2027-01-01','pix',null) as id",
      ["34343434-3434-4343-8343-343434343434", purchaseEntry])).rows[0].id;
    const cancelPurchase = () => db.query("select public.finance_cancel_entry($1::uuid,$2::uuid,'Conta incorreta')",
      ["35353535-3535-4353-8353-353535353535", purchaseEntry]);
    await assert.rejects(cancelPurchase(), /estorne/i);
    await db.query("select public.finance_reverse($1::uuid,$2::uuid,'Correção')",
      ["36363636-3636-4363-8363-363636363636", purchaseSettlement]);
    await cancelPurchase();
    await cancelPurchase();
    assert.equal((await purchasePayable(purchaseRequest, purchaseData, true)).rows[0].id, purchaseEntry);
    const replacement = (await purchasePayable("37373737-3737-4373-8373-373737373737", purchaseData, true)).rows[0].id;
    assert.notEqual(replacement, purchaseEntry);
    assert.equal((await db.query("select count(*)::int as total from public.finance_entries where source_type='purchase'")).rows[0].total, 2);
    assert.equal((await db.query("select count(*)::int as total from public.finance_entries where source_type='purchase' and cancelled_at is null")).rows[0].total, 1);
    await db.exec("reset role");
    assert.equal((await db.query("select count(*)::int as total from public.purchase_receipts")).rows[0].total, 1);
    await db.exec("set role authenticated");
    await assert.rejects(purchasePayable("38383838-3838-4383-8383-383838383838", purchaseData, true), /já possui/i);
    await db.query("select set_config('test.user_id', $1, false)", ["22222222-2222-4222-8222-222222222222"]);
    await assert.rejects(adjustSeries("130"), /administradores/i);
    await db.query("select set_config('test.user_id', $1, false)", ["33333333-3333-4333-8333-333333333333"]);
    assert.equal((await db.query("select count(*)::int as total from public.finance_entries")).rows[0].total, 0);
    await assert.rejects(settle("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", "1"), /perfil/i);
    await assert.rejects(generate("2027-06-30"), /perfil/i);
    assert.equal((await db.query("select count(*)::int as total from public.finance_attachments")).rows[0].total, 0);
    assert.equal((await db.query("select count(*)::int as total from storage.objects")).rows[0].total, 0);
    await db.exec("reset role");
    const totals = (await db.query(`
      select (select count(*)::int from public.finance_settlements) as payments,
        (select count(*)::int from public.finance_adjustments) as adjustments,
        (select count(*)::int from public.finance_reversals) as reversals
    `)).rows[0];
    assert.deepEqual(totals, { payments: 4, adjustments: 15, reversals: 2 });
    assert.equal((await db.query("select has_function_privilege('anon', 'public.finance_settle(uuid,uuid,numeric,date,text,uuid)', 'execute') as permitted")).rows[0].permitted, false);
  } finally {
    await db.close();
  }
});
