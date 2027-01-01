import {createClient} from "npm:@supabase/supabase-js@2.121.0";

const id=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const origins=(Deno.env.get("APP_ORIGINS")??"https://placegestao.vercel.app").split(",").map(v=>v.trim());
const options={auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}};

Deno.serve(async req=>{
  const origin=req.headers.get("origin");
  if(origin && (!origins.includes(origin)||origin==="null")) return new Response(null,{status:403});
  const headers={
    "Access-Control-Allow-Origin":origin??origins[0],"Vary":"Origin","Cache-Control":"no-store",
    "Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods":"POST, OPTIONS",
  };
  const reply=(status:number,message:string)=>Response.json({message},{status,headers});
  if(req.method==="OPTIONS") return new Response(null,{headers});
  if(req.method!=="POST") return reply(405,"Método não permitido.");
  const token=req.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  if(!token) return reply(401,"Entre novamente.");
  if(!/^application\/json(?:;|$)/i.test(req.headers.get("content-type")??"")) return reply(415,"Formato inválido.");
  const url=Deno.env.get("SUPABASE_URL"),key=Deno.env.get("SUPABASE_ANON_KEY"),service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if(!url||!key||!service) return reply(503,"Serviço indisponível.");
  const verifier=createClient(url,key,options);
  try {
    const body=req.body?.getReader();
    if(!body) return reply(400,"Dados ausentes.");
    const buffer=new Uint8Array(8192);
    let length=0;
    while(true){
      const part=await body.read();
      if(part.done) break;
      if(length+part.value.length>buffer.length){await body.cancel();return reply(413,"Dados muito grandes.");}
      buffer.set(part.value,length);length+=part.value.length;
    }
    const {sale,challenge,admin,password,reason}=JSON.parse(new TextDecoder().decode(buffer.subarray(0,length)));
    if(![sale,challenge,admin].every(v=>typeof v==="string"&&id.test(v)) ||
      typeof reason!=="string"||!reason.trim()||reason.length>500||
      typeof password!=="string"||!password||password.length>1024) return reply(400,"Confira os dados.");
    const caller=createClient(url,key,options);
    const identity=await caller.auth.getClaims(token);
    const claims=identity.data?.claims;
    if(!claims?.sub||!claims.session_id||claims.role!=="authenticated") return reply(401,"Sessão expirada.");
    const lookup=createClient(url,service,options);
    const target=await lookup.rpc("pdv_approval_target",{p_actor:claims.sub,p_session:claims.session_id,
      p_sale_id:sale,p_challenge:challenge,p_admin:admin});
    if(target.error||!target.data) return reply(403,"Solicitação inválida ou limite de tentativas atingido. Aguarde e reabra o cancelamento.");
    const login=await verifier.auth.signInWithPassword({email:target.data,password});
    if(login.error||login.data.user?.id!==admin) return reply(403,"Não foi possível confirmar a senha do administrador.");
    const levels=await verifier.auth.mfa.getAuthenticatorAssuranceLevel();
    if(levels.error||levels.data.nextLevel==="aal2") return reply(403,"Esta conta exige verificação adicional. O administrador deve cancelar em sua própria sessão.");
    // A transação usa o token do aprovador. Nenhum token administrativo é enviado ao caixa.
    const result=await verifier.rpc("cancel_pdv_sale",{p_sale_id:sale,p_reason:reason.trim(),p_challenge:challenge,p_password_session:null});
    if(result.error||result.data!==sale) return reply(409,"Não foi possível confirmar o cancelamento. Confira os saldos e reabra a venda.");
    return Response.json({sale},{headers});
  } catch {
    return reply(400,"Falha na autorização. Atualize o histórico antes de repetir.");
  } finally {
    await verifier.auth.signOut({scope:"local"}).catch(()=>{});
  }
});
