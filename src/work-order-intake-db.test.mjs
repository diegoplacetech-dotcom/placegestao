import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("device access requires consent, is restricted to authorized roles and is deleted on delivery", async () => {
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
      create table public.work_orders (
        id uuid primary key default gen_random_uuid(), technician_id uuid, delivery_status text default 'in_service'
      );
      create table storage.objects (bucket_id text, name text);
      create table public.work_order_attachments (
        work_order_id uuid references public.work_orders(id), object_path text unique,
        file_name text, content_type text, photo_stage text, device_face text, created_by uuid
      );
      create function public.create_work_order(p_order jsonb) returns jsonb language plpgsql as $$
      declare v_id uuid;
      begin
        insert into public.work_orders(technician_id) values ((p_order ->> 'technician_id')::uuid) returning id into v_id;
        return jsonb_build_object('id', v_id, 'tracking_token', 'example');
      end;
      $$;
      create function public.create_work_order_with_customer(p_order jsonb, p_customer jsonb) returns jsonb language sql as $$
        select public.create_work_order(p_order)
      $$;
      select set_config('test.user_id', '11111111-1111-4111-8111-111111111111', false);
      select set_config('test.role', 'attendant', false);
    `);
    await db.exec(await readFile(new URL("../supabase/migrations/20261230180000_work_order_device_access.sql", import.meta.url), "utf8"));
    const order = (authorized = true) => JSON.stringify({
      technician_id: "22222222-2222-4222-8222-222222222222",
      customer_authorizations: { device_unlock_type: "pattern", device_unlock_authorized: authorized },
    });

    const photos = ["front", "back", "left", "right", "top", "bottom"].map((face) => ({
      face, path: `11111111-1111-4111-8111-111111111111/intake/batch/${face}`, file_name: `${face}.png`, content_type: "image/png",
    }));
    for (const photo of photos) await db.query("insert into storage.objects values ('work-order-photos', $1)", [photo.path]);
    const create = (payload, secret, selectedPhotos = photos) => db.query("select public.create_work_order_intake($1::jsonb, null, $2, $3::jsonb) as result", [payload, secret, JSON.stringify(selectedPhotos)]);
    await assert.rejects(create(order(false), "1234"), /autorizar/);
    await assert.rejects(create(order(), "1214"), /padrão válido/);
    await assert.rejects(create(order(), "1236", photos.slice(0, 5)), /cada face/);
    await assert.rejects(create(order(), "1236", [...photos.slice(0, 5), { ...photos[5], path: "missing" }]), /inválida ou não foi enviada/);
    assert.equal((await db.query("select count(*)::int as count from public.work_orders")).rows[0].count, 0);
    const id = (await create(order(), "1236")).rows[0].result.id;
    assert.equal((await db.query("select count(*)::int as count from public.work_order_attachments")).rows[0].count, 6);
    await db.exec("set role authenticated");
    await assert.rejects(db.query("select * from public.work_order_device_access"), /permission denied/i);
    await assert.rejects(db.query("select public.get_work_order_device_access($1)", [id]), /não pode consultar/);
    await db.exec("select set_config('test.role', 'technician', false)");
    await assert.rejects(db.query("select public.get_work_order_device_access($1)", [id]), /não pode consultar/);
    await db.exec("select set_config('test.user_id', '22222222-2222-4222-8222-222222222222', false)");
    assert.deepEqual((await db.query("select public.get_work_order_device_access($1) as value", [id])).rows[0].value, { type: "pattern", secret: "1236" });
    await db.exec("reset role");
    await db.query("update public.work_orders set delivery_status = 'delivered' where id = $1", [id]);
    assert.equal((await db.query("select count(*)::int as count from public.work_order_device_access")).rows[0].count, 0);
    await assert.rejects(db.query("select public.get_work_order_device_access($1)", [id]), /não pode consultar/);
    await db.exec(await readFile(new URL("../supabase/migrations/20261231210000_work_order_photo_policy.sql", import.meta.url), "utf8"));
    await db.exec("grant usage on schema auth to authenticated; set role authenticated");
    await db.exec("select set_config('test.user_id','11111111-1111-4111-8111-111111111111',false); select set_config('test.role','attendant',false)");
    const toggle = (value) => db.query("update public.work_order_settings set allow_missing_photos=$1 where id=1 returning allow_missing_photos", [value]);
    assert.equal((await toggle(false)).rows.length, 0);
    const none = (await create(order(), "1236", [])).rows[0].result.id;
    const single = {...photos[0],path:photos[0].path+"-optional"};
    await db.exec("reset role");
    await db.query("insert into storage.objects values ('work-order-photos',$1)",[single.path]);
    await db.exec("set role authenticated");
    await assert.rejects(create(order(), "1236", [single, single]), /diferente/);
    await assert.rejects(create(order(), "1236", [{...single,path:"missing"}]), /inválida/);
    await assert.rejects(create(order(false), "1236", []), /autorizar/);
    const partial = (await create(order(), "1236", [single])).rows[0].result.id;
    await db.exec("select set_config('test.role','manager',false)");
    assert.equal((await toggle(false)).rows[0].allow_missing_photos,false);
    await assert.rejects(create(order(), "1236", []), /cada face/);
    await assert.rejects(create(order(), "1236", [single]), /cada face/);
    await db.exec("select set_config('test.role','admin',false)");
    assert.equal((await toggle(true)).rows[0].allow_missing_photos,true);
    await db.exec("reset role");
    assert.equal((await db.query("select count(*)::int as n from public.work_order_attachments where work_order_id=$1",[none])).rows[0].n,0);
    assert.equal((await db.query("select count(*)::int as n from public.work_order_attachments where work_order_id=$1",[partial])).rows[0].n,1);
  } finally {
    await db.close();
  }
});

test("cell phone brands are reusable, unique ignoring case and restricted to the work order team", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create function public.work_order_can_read() returns boolean language sql stable as $$
        select current_setting('test.role', true) in ('attendant', 'finance')
      $$;
      create function public.work_order_can_edit() returns boolean language sql stable as $$
        select current_setting('test.role', true) = 'attendant'
      $$;
    `);
    await db.exec(await readFile(new URL("../supabase/migrations/20261230183000_create_cell_phone_brands.sql", import.meta.url), "utf8"));
    await db.exec("set role authenticated; select set_config('test.role', 'attendant', false)");
    await db.query("insert into public.cell_phone_brands(name) values ($1)", ["Samsung"]);
    assert.deepEqual((await db.query("select name from public.cell_phone_brands")).rows, [{ name: "Samsung" }]);
    await assert.rejects(db.query("insert into public.cell_phone_brands(name) values ($1)", ["samsung"]), /unique/i);
    await assert.rejects(db.query("insert into public.cell_phone_brands(name) values ($1)", ["   "]), /check constraint/i);
    await assert.rejects(db.query("insert into public.cell_phone_brands(name) values ($1)", [" Apple "]), /check constraint/i);
    await db.exec("select set_config('test.role', 'finance', false)");
    assert.equal((await db.query("select name from public.cell_phone_brands")).rows.length, 1);
    await assert.rejects(db.query("insert into public.cell_phone_brands(name) values ($1)", ["Apple"]), /row-level security/i);
    await db.exec("select set_config('test.role', 'other', false)");
    assert.equal((await db.query("select name from public.cell_phone_brands")).rows.length, 0);
  } finally {
    await db.close();
  }
});
