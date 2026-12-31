import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("company registrations enforce permissions, hierarchy, unique headquarters and version checks", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('test.user_id', true), '')::uuid
      $$;
      create function public.current_work_order_role() returns text language sql stable as $$
        select nullif(current_setting('test.role', true), '')
      $$;
      grant usage on schema auth to authenticated;
      select set_config('test.user_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', false);
      select set_config('test.role', 'staff', false);
    `);
    const taxSql = await readFile(new URL("../supabase/migrations/20261228120000_require_customer_tax_id.sql", import.meta.url), "utf8");
    await db.exec(taxSql.slice(0, taxSql.indexOf("\ndo $$")));
    await db.exec(await readFile(new URL("../supabase/migrations/20261230200000_company_establishments.sql", import.meta.url), "utf8"));
    await db.exec(await readFile(new URL("../supabase/migrations/20261231120000_company_logo.sql", import.meta.url), "utf8"));
    await db.exec("set role authenticated");
    const logo = "data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA";
    const updateLogo = (image) => db.query("update public.company_logo set image=$1 where id=1 returning image", [image]);
    assert.equal((await updateLogo(logo)).rows.length, 0);
    await assert.rejects(db.query("insert into public.company_establishments (kind, cnpj, legal_name, tax_regime_crt) values ('headquarters','11222333000181','Matriz','1')"), /row-level security/i);
    await db.exec("select set_config('test.role', 'manager', false)");
    await assert.rejects(updateLogo("data:image/svg+xml;base64,AAAA"), /check constraint/i);
    assert.equal((await updateLogo(logo)).rows[0].image, logo);
    assert.equal((await updateLogo(null)).rows[0].image, null);
    const head = await db.query("insert into public.company_establishments (kind, cnpj, legal_name, tax_regime_crt) values ('headquarters','11222333000181','Matriz','1') returning id, version");
    const id = head.rows[0].id;
    await assert.rejects(db.query("insert into public.company_establishments (kind, cnpj, legal_name, tax_regime_crt) values ('headquarters','12ABC34501DE35','Outra','3')"), /unique/i);
    await assert.rejects(db.query("insert into public.company_establishments (kind, headquarters_id, cnpj, legal_name, tax_regime_crt) values ('branch',$1,'12ABC34501DE35','Filial','3')", ["00000000-0000-4000-8000-000000000000"]), /foreign key/i);
    const branch = await db.query("insert into public.company_establishments (kind, headquarters_id, cnpj, legal_name, tax_regime_crt) values ('branch',$1,'12ABC34501DE35','Filial','3') returning id", [id]);
    await assert.rejects(db.query("insert into public.company_establishments (kind, headquarters_id, cnpj, legal_name, tax_regime_crt) values ('branch',$1,'11444777000161','Filial incorreta','3')", [branch.rows[0].id]), /foreign key/i);
    await assert.rejects(db.query("insert into public.company_establishments (kind, headquarters_id, cnpj, legal_name, tax_regime_crt) values ('branch',$1,'11111111111111','Inválido','1')", [id]), /check constraint/i);
    await assert.rejects(db.query("update public.company_establishments set ibs_cbs_simples_option='regular' where id=$1", [id]), /check constraint/i);
    await assert.rejects(db.query("update public.company_establishments set tax_regime_crt='4', ibs_cbs_simples_option='regular', ibs_cbs_option_start='2027-01-01' where id=$1", [id]), /check constraint/i);
    await assert.rejects(db.query("update public.company_establishments set kind='branch' where id=$1", [id]), /permission denied/i);
    assert.equal((await db.query("update public.company_establishments set legal_name='Nova' where id=$1 and version=0 returning id", [id])).rows.length, 1);
    assert.equal((await db.query("update public.company_establishments set legal_name='Desatualizada' where id=$1 and version=0 returning id", [id])).rows.length, 0);
    await db.exec("select set_config('test.role', 'staff', false)");
    assert.equal((await db.query("select id from public.company_establishments")).rows.length, 2);
    assert.equal((await db.query("update public.company_establishments set legal_name='Tentativa' returning id")).rows.length, 0);
    await assert.rejects(db.query("delete from public.company_establishments"), /permission denied/i);
    await db.exec("reset role; set role anon");
    await assert.rejects(db.query("select * from public.company_logo"), /permission denied/i);
    await assert.rejects(db.query("select id from public.company_establishments"), /permission denied/i);
    await db.exec("reset role");
    await db.exec(await readFile(new URL("../supabase/migrations/20261230210000_require_headquarters_state_registration.sql", import.meta.url), "utf8"));
    await db.exec("set role authenticated; select set_config('test.role', 'manager', false)");
    assert.equal((await db.query("select id from public.company_establishments where id=$1", [id])).rows.length, 1);
    await assert.rejects(db.query("update public.company_establishments set legal_name='Sem inscrição' where id=$1", [id]), /company_headquarters_state_registration_required/i);
    await assert.rejects(db.query("update public.company_establishments set state_registration=$1 where id=$2", [" \t ", id]), /company_headquarters_state_registration_required/i);
    await db.query("update public.company_establishments set state_registration='123456789' where id=$1", [id]);
    await assert.rejects(db.query("update public.company_establishments set state_registration='' where id=$1", [id]), /company_headquarters_state_registration_required/i);
    assert.equal((await db.query("update public.company_establishments set legal_name='Filial atualizada' where id=$1 returning id", [branch.rows[0].id])).rows.length, 1);
    await db.exec("reset role; delete from public.company_establishments where kind='branch'; delete from public.company_establishments where kind='headquarters'; set role authenticated");
    await assert.rejects(db.query("insert into public.company_establishments (kind, cnpj, legal_name, tax_regime_crt) values ('headquarters','11222333000181','Matriz','1')"), /company_headquarters_state_registration_required/i);
    assert.equal((await db.query("insert into public.company_establishments (kind, cnpj, legal_name, tax_regime_crt, state_registration) values ('headquarters','11222333000181','Matriz','1','123456789') returning id")).rows.length, 1);
  } finally {
    await db.close();
  }
});
