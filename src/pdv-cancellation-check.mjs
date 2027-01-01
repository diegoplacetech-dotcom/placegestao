import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";

export async function checkCancellation(db,admin,staff,customer,product) {
  await db.exec("begin");
  await db.exec(`create table auth.sessions(id uuid primary key,user_id uuid,created_at timestamptz default clock_timestamp(),not_after timestamptz);
    create table auth.mfa_amr_claims(session_id uuid,authentication_method text);
    create table auth.mfa_factors(user_id uuid,status text);
    create function auth.jwt() returns jsonb language sql stable as $$ select current_setting('test.claims',true)::jsonb $$;`);
  const migration=await readFile(new URL("../supabase/pdv_cancellation.sql",import.meta.url),"utf8");
  await db.exec(migration.replace(/^begin;$/m,"").replace(/^commit;$/m,""));
  const row=async(sql,args=[])=>(await db.query(sql,args)).rows[0];
  const denied=async(fn,msg)=>{
    await db.exec("savepoint check_denied");
    await assert.rejects(fn(),msg);
    await db.exec("rollback to check_denied");
  };
  const session=async(id,method="password")=>{
    const sid=crypto.randomUUID();
    await db.exec("reset role");
    await db.query("insert into auth.sessions(id,user_id) values($1,$2)",[sid,id]);
    await db.query("insert into auth.mfa_amr_claims values($1,$2)",[sid,method]);
    await db.exec("set role authenticated");
    return sid;
  };
  const login=async(id)=>{
    const sid=await session(id);
    await row("select set_config('test.user_id',$1,false),set_config('test.claims',$2,false)",[id,JSON.stringify({session_id:sid})]);
    return sid;
  };
  const stock=async()=>Number((await row("select stock from public.products where id=$1",[product])).stock);
  await login(admin);
  const initial=await stock();
  const {sale}=await row("select public.create_sale($1,'pdv',$2,$3::jsonb,$4::jsonb) sale",[
    crypto.randomUUID(),customer,JSON.stringify([{product_id:product,quantity:2}]),
    JSON.stringify([{method:"pix",amount:50,installments:1},{method:"boleto",amount:100,installments:2,first_due_date:"2027-03-01"},
      {method:"store_credit",amount:50,installments:1,first_due_date:"2027-03-01"}])]);
  const id=sale.sale_id;
  const preview=async()=> (await row("select public.preview_pdv_cancellation($1) c",[id])).c;
  await login(staff);
  await denied(preview,/administradores/);
  const original=await login(admin);
  let quote=await preview();
  assert.equal(quote.received,50);
  assert.equal(quote.outstanding,150);
  const cancel=async sid=>row("select public.cancel_pdv_sale($1,'Devolução',$2,$3) as id",[id,quote.challenge,sid]);
  await denied(()=>cancel(original),/senha/);
  await denied(async()=>cancel(await session(staff)),/senha/);
  await denied(async()=>cancel(await session(admin,"otp")),/senha/);
  const payment=await row(`select e.id,r.id rid from public.finance_entries e join public.accounts_receivable r
    on e.source_id=r.id and e.source_type='sale_receivable' where r.sale_id=$1 limit 1`,[id]);
  await row("select public.finance_settle($1,$2,10,current_date,'pix',null)",[crypto.randomUUID(),payment.id]);
  const proof=await session(admin);
  await denied(()=>cancel(proof),/saldos/);
  assert.equal(await stock(),initial-2);
  quote=await preview();
  assert.equal(quote.received,60);
  await denied(()=>cancel(proof),/senha/);
  const fresh=await session(admin);
  assert.equal((await cancel(fresh)).id,id);
  assert.equal(await stock(),initial);
  await denied(()=>cancel(fresh),/senha/);
  await denied(preview,/cancelada/);
  assert.equal(await stock(),initial);
  assert.equal((await row("select count(*)::int n from public.accounts_receivable where sale_id=$1 and status='cancelled'",[id])).n,3);
  assert.equal((await row("select count(*)::int n from public.finance_entries where cancelled_at is not null and settled_amount=0 and cancelled_by=$1",[admin])).n,4);
  assert.equal((await row("select count(*)::int n from public.finance_reversals where created_by=$1",[admin])).n,2);
  await denied(()=>row("select public.mark_receivable_paid($1)",[payment.rid]),/cancelado/);
  await db.exec("reset role");
  await db.query("update public.profiles set role='sales' where id=$1",[staff]);
  const manager=crypto.randomUUID();
  await db.query("insert into auth.users(id,email) values($1,'manager@example.test')",[manager]);
  await db.query("update public.profiles set role='manager' where id=$1",[manager]);
  const sellerSession=await login(staff);
  const another=(await row("select public.create_sale($1,'pdv',$2,$3::jsonb,$4::jsonb) sale",[
    crypto.randomUUID(),customer,JSON.stringify([{product_id:product,quantity:1}]),
    JSON.stringify([{method:"cash",amount:100,installments:1}])])).sale.sale_id;
  const q=(await row("select public.preview_pdv_cancellation($1) c",[another])).c;
  assert.equal(q.admins.length,1);
  assert.equal(q.admins[0].id,admin);
  const approve=()=>row("select public.cancel_pdv_sale($1,'Teste de autorização',$2,null) as id",[another,q.challenge]);
  await denied(approve,/administradores/);
  const lookup=async who=>(await row("select public.pdv_approval_target($1,$2,$3,$4,$5) email",
    [staff,sellerSession,another,q.challenge,who])).email;
  await denied(()=>lookup(admin),/permission denied/);
  await db.exec("reset role; set role service_role");
  assert.equal(await lookup(manager),null);
  assert.equal(await lookup(admin),"admin@example.test");
  await db.exec("savepoint limit_test");
  for(let i=0;i<4;i++) await lookup(admin);
  assert.equal(await lookup(admin),null);
  await db.exec("rollback to limit_test");
  await login(manager);
  await denied(approve,/administrador/);
  await login(admin);
  await db.exec("reset role");
  await db.query("insert into auth.mfa_factors values($1,'verified')",[admin]);
  await db.exec("set role authenticated");
  await denied(approve,/administrador/);
  await db.exec("reset role; delete from auth.mfa_factors; set role authenticated");
  assert.equal(await stock(),initial-1);
  assert.equal((await approve()).id,another);
  assert.deepEqual(await row("select cancelled_by,cancellation_requested_by from public.sales where id=$1",[another]),
    {cancelled_by:admin,cancellation_requested_by:staff});
  assert.equal(await stock(),initial);
  await denied(approve,/senha/);
  await db.exec("rollback");
}
