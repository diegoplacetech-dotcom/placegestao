import test from 'node:test'
import assert from 'node:assert/strict'
import handler,{checkBank} from '../api/sicoob.mjs'

test('Sicoob exige sessão antes de consultar a conta',async()=>{
  const response={setHeader(){},status(n){this.code=n;return this},end(){}}
  await handler({method:'POST',headers:{}},response)
  assert.equal(response.code,401)
})

test('Sandbox usa apenas dados fictícios e não retorna o boleto',async()=>{
  const bank={api_environment:'sandbox',billing_contract:'999'}
  assert.match(await checkBank(bank,{},assert.fail),/Faltam/)
  const env={SICOOB_SANDBOX_CLIENT_ID:'client',SICOOB_SANDBOX_TOKEN:'mock',
    SICOOB_SANDBOX_CONTRATO:'123',SICOOB_SANDBOX_NOSSO_NUMERO:'45'}
  const message=await checkBank(bank,env,(url,opts)=>{
    assert.equal(url.href,'https://sandbox.sicoob.com.br/sicoob/sandbox/cobranca-bancaria/v3/boletos?numeroContrato=123&modalidade=1&nossoNumero=45')
    assert.equal(opts.method,'GET')
    assert.equal(opts.headers.Authorization,'Bearer mock')
    assert.equal(opts.headers.client_id,'client')
    return {status:200,data:{resultado:{nome:'privado'}}}
  })
  assert.match(message,/simulada/)
  assert.doesNotMatch(message,/privado/)
  assert.match(await checkBank(bank,env,()=>({status:401})),/não confirmada/)
})

test('Produção limita a autenticação à conta vinculada e não expõe o token',async()=>{
  const bank={api_environment:'production',id:'abc'}
  const env={SICOOB_CLIENT_ID:'client',SICOOB_PFX_BASE64:'ZmFrZQ==',SICOOB_PFX_PASSWORD:'mock',
    SICOOB_READ_SCOPE:'read',SICOOB_ACCOUNT_ID:'other'}
  assert.match(await checkBank(bank,env,assert.fail),/desativado/)
  env.SICOOB_ENABLE_PRODUCTION_TEST='true'
  assert.match(await checkBank(bank,env,assert.fail),/vinculada/)
  assert.match(await checkBank(bank,{...env,SICOOB_ACCOUNT_ID:'abc',SICOOB_PFX_PASSWORD:''},assert.fail),/incompleta/)
  env.SICOOB_ACCOUNT_ID=bank.id
  const message=await checkBank(bank,env,(url,opts,body)=>{
    assert.equal(url,'https://auth.sicoob.com.br/auth/realms/cooperado/protocol/openid-connect/token')
    assert.equal(opts.pfx.toString(),'fake')
    assert.equal(opts.method,'POST')
    assert.equal(body,'grant_type=client_credentials&client_id=client&scope=read')
    return {status:200,data:{access_token:'secret'}}
  })
  assert.match(message,/confirmada/)
  assert.doesNotMatch(message,/secret/)
})
