import { request } from 'node:https'
import { createClient } from '@supabase/supabase-js'

function send(url, options, body) {
  return new Promise((resolve, reject) => {
    const req = request(url, { ...options, signal: AbortSignal.timeout(9000) }, res => {
      let raw = ''
      res.setEncoding('utf8')
      res.on('error', reject)
      res.on('data', chunk => {
        raw += chunk
        if (raw.length > 2_000_000) res.destroy(new Error('Resposta grande'))
      })
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, data: JSON.parse(raw) })
        } catch { reject(new Error('Resposta inválida')) }
      })
    })
    req.on('error', reject)
    req.end(body)
  })
}

export async function checkBank(bank, env, transport = send) {
  const json = { Accept:'application/json', 'Content-Type':'application/json' }
  if (bank.api_environment === 'sandbox') {
    const { SICOOB_SANDBOX_CLIENT_ID:client_id, SICOOB_SANDBOX_TOKEN:token,
      SICOOB_SANDBOX_CONTRATO:numeroContrato, SICOOB_SANDBOX_NOSSO_NUMERO:nossoNumero } = env
    if (!client_id || !token || ![numeroContrato,nossoNumero].every(v=>v && /^\d+$/.test(v)))
      return 'Faltam credenciais ou os números de teste do Sandbox no servidor.'
    const url = new URL('https://sandbox.sicoob.com.br/sicoob/sandbox/cobranca-bancaria/v3/boletos')
    url.search = new URLSearchParams({ numeroContrato, modalidade:'1', nossoNumero }).toString()
    const { status, data } = await transport(url, { method:'GET', headers:{
      ...json, client_id, Authorization:'Bearer '+token
    } })
    return status === 200 && data?.resultado != null && !data.erros?.length
      ? 'Sandbox respondeu à consulta simulada de boleto. Nenhuma cobrança foi criada.'
      : 'Consulta simulada não confirmada. Confira os dados de teste. HTTP '+status
  }
  if (env.SICOOB_ENABLE_PRODUCTION_TEST !== 'true')
    return 'Teste de produção desativado. Aguarde a liberação do Sicoob e a configuração do servidor.'
  if (bank.api_environment !== 'production' || !env.SICOOB_ACCOUNT_ID || env.SICOOB_ACCOUNT_ID !== bank.id)
    return 'Esta conta não está vinculada às credenciais de produção no servidor.'
  const { SICOOB_CLIENT_ID:client_id, SICOOB_PFX_BASE64:pfx, SICOOB_PFX_PASSWORD:passphrase,
    SICOOB_READ_SCOPE:scope } = env
  if (!client_id || !pfx || !passphrase || !scope) return 'Configuração de produção incompleta no servidor.'
  const body = new URLSearchParams({ grant_type:'client_credentials', client_id, scope }).toString()
  const { status, data } = await transport('https://auth.sicoob.com.br/auth/realms/cooperado/protocol/openid-connect/token',
    { method:'POST', agent:false, pfx:Buffer.from(pfx,'base64'), passphrase,
      headers:{ Accept:json.Accept, 'Content-Type':'application/x-www-form-urlencoded' } }, body)
  return status === 200 && typeof data?.access_token === 'string' && data.access_token.length > 0
    ? 'Autenticação de produção confirmada. Emissão e baixas automáticas continuam desativadas.'
    : 'Autenticação não confirmada. HTTP '+status
}

export default async function handler(req,res) {
  res.setHeader('Cache-Control','no-store')
  if (req.method !== 'POST') return res.status(405).end()
  const token = req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1]
  if (!token) return res.status(401).end()
  const { id, environment, revision } = req.body ?? {}
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id) || !Number.isInteger(revision))
    return res.status(400).end()
  try {
    const db = createClient(process.env.VITE_SUPABASE_URL,process.env.VITE_SUPABASE_ANON_KEY,{
      global:{ headers:{Authorization:'Bearer '+token} },auth:{persistSession:false,autoRefreshToken:false}
    })
    const {data:{user}} = await db.auth.getUser(token)
    if (!user) return res.status(401).end()
    const {data:profile} = await db.from('profiles').select('role').eq('id',user.id).single()
    if (profile?.role !== 'admin') return res.status(403).end()
    const {data:bank} = await db.from('finance_bank_accounts').select('id,api_environment,revision')
      .eq('id',id).eq('bank_code','756').eq('is_active',true).single()
    if (!bank || bank.api_environment !== environment || bank.revision !== revision)
      return res.status(409).json({message:'Atualize o cadastro e confira o ambiente antes de testar.'})
    return res.status(200).json({message:await checkBank(bank,process.env)})
  } catch {
    return res.status(502).json({message:'Falha na conexão. Confira o servidor, o certificado e o ambiente.'})
  }
}
