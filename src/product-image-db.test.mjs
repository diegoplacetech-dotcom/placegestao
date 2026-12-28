import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("product images use a private limited bucket and reject invalid or unauthorized paths", async () => {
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
      grant usage on schema auth, storage to authenticated, anon;
      grant execute on function auth.uid() to authenticated, anon;
      create table public.products (id uuid primary key, name text not null);
      insert into public.products values ('11111111-1111-4111-8111-111111111111', 'Produto');
      grant select, update on public.products to authenticated;
      create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
      create table storage.objects (bucket_id text, name text);
      alter table storage.objects enable row level security;
      grant select, insert, delete on storage.objects to authenticated, anon;
      select set_config('test.user_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', false);
    `);
    await db.exec(await readFile(new URL("../supabase/migrations/20261228170000_product_images.sql", import.meta.url), "utf8"));
    const settings = (await db.query("select public, file_size_limit::int, allowed_mime_types from storage.buckets where id='product-images'")).rows[0];
    assert.deepEqual(settings, { public: false, file_size_limit: 5242880, allowed_mime_types: ["image/jpeg", "image/png", "image/webp"] });

    const valid = "11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222.png";
    await db.exec("set role authenticated");
    await db.query("insert into storage.objects (bucket_id,name) values ('product-images',$1)", [valid]);
    await db.query("update public.products set image_path=$1 where id='11111111-1111-4111-8111-111111111111'", [valid]);
    await assert.rejects(db.query("update public.products set image_path=$1 where id='11111111-1111-4111-8111-111111111111'", ["other/image.svg"]), /check/i);
    await assert.rejects(db.query("insert into storage.objects (bucket_id,name) values ('product-images',$1)", [
      "33333333-3333-4333-8333-333333333333/22222222-2222-4222-8222-222222222222.png",
    ]), /row-level security/i);
    await assert.rejects(db.query("insert into storage.objects (bucket_id,name) values ('product-images',$1)", [
      "11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222.svg",
    ]), /row-level security/i);
    await db.exec("reset role");
    await db.query("select set_config('test.user_id', '', false)");
    await db.exec("set role authenticated");
    await assert.rejects(db.query("insert into storage.objects (bucket_id,name) values ('product-images',$1)", [valid]), /row-level security/i);
    await db.exec("reset role");
    await db.exec("set role anon");
    assert.equal((await db.query("select count(*)::int as total from storage.objects")).rows[0].total, 0);
    await assert.rejects(db.query("insert into storage.objects (bucket_id,name) values ('product-images',$1)", [valid]), /row-level security/i);
  } finally {
    await db.close();
  }
});
