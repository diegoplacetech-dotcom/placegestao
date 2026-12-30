import { createClient } from "npm:@supabase/supabase-js@2.49.1";

const pendingRole = "placetech_password_setup";
const roles = ["admin", "manager", "technician", "sales", "staff", "attendant", "finance"];
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function respond(status: number, message: string) {
  return new Response(JSON.stringify({ message }), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function validPassword(value: unknown): value is string {
  return typeof value === "string" && value.length >= 12 && new TextEncoder().encode(value).length <= 72;
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (request.method !== "POST") return respond(405, "Método não permitido.");

  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anonKey || !serviceKey) return respond(500, "O cadastro de usuários não está configurado.");

  const authorization = request.headers.get("authorization") ?? "";
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return respond(401, "Entre novamente para continuar.");

  const service = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: identity, error: identityError } = await service.auth.getUser(token);
  if (identityError || !identity.user) return respond(401, "Sessão inválida. Entre novamente.");

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return respond(400, "Solicitação inválida.");
  }
  if (typeof payload !== "object" || payload === null) return respond(400, "Solicitação inválida.");
  const body = payload as Record<string, unknown>;

  if (body.action === "activate") {
    if (identity.user.role !== pendingRole || !identity.user.email) {
      return respond(403, "Esta conta não está aguardando troca de senha.");
    }
    const { data: setup, error: setupError } = await service.from("team_user_setups").select("user_id").eq("user_id", identity.user.id).maybeSingle();
    if (setupError) return respond(500, "Não foi possível verificar a configuração da conta.");
    if (!setup) return respond(403, "O cadastro ainda não foi concluído. Consulte um administrador.");
    if (typeof body.currentPassword !== "string" || !validPassword(body.newPassword) || body.currentPassword === body.newPassword) {
      return respond(400, "Informe a senha temporária e uma senha diferente, com pelo menos 12 caracteres e até 72 bytes.");
    }
    const verifier = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { error: passwordError } = await verifier.auth.signInWithPassword({
      email: identity.user.email,
      password: body.currentPassword,
    });
    if (passwordError) return respond(400, "A senha temporária não foi confirmada.");
    const { error: updateError } = await service.auth.admin.updateUserById(identity.user.id, {
      password: body.newPassword,
      role: "authenticated",
    });
    if (updateError) return respond(400, "Não foi possível alterar a senha. Confira os requisitos e tente novamente.");
    return respond(200, "Senha alterada. Entre novamente com a nova senha.");
  }

  if (body.action !== "create") return respond(400, "Ação inválida.");
  if (identity.user.role !== "authenticated") return respond(403, "Conclua a troca de senha antes de cadastrar usuários.");
  const { data: actor, error: actorError } = await service.from("profiles").select("role").eq("id", identity.user.id).maybeSingle();
  if (actorError) return respond(500, "Não foi possível verificar sua permissão.");
  if (!actor || !["admin", "manager"].includes(actor.role)) return respond(403, "Seu perfil não pode cadastrar usuários.");

  const name = typeof body.name === "string" ? body.name.trim() : "";
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const role = typeof body.role === "string" ? body.role : "";
  if (!name || name.length > 120 || !email || email.length > 254 || !roles.includes(role) || !validPassword(body.password)) {
    return respond(400, "Confira nome, e-mail, função e senha temporária.");
  }
  if (role === "admin" && actor.role !== "admin") return respond(403, "Somente administradores podem criar administradores.");
  const { data: safe, error: guardError } = await service.rpc("team_pending_role_is_safe");
  if (guardError || safe !== true) return respond(500, "A proteção da senha temporária não está configurada com segurança.");

  const { data: created, error: createError } = await service.auth.admin.createUser({
    email,
    password: body.password,
    email_confirm: true,
    role: pendingRole,
    user_metadata: { full_name: name },
  });
  if (createError || !created.user) return respond(400, "Não foi possível criar o usuário. Confira os dados e se o e-mail já está cadastrado.");
  const { error: profileError } = await service.rpc("team_finish_user_creation", {
    p_actor: identity.user.id,
    p_user: created.user.id,
    p_role: role,
  });
  if (profileError) {
    const { error: cleanupError } = await service.auth.admin.deleteUser(created.user.id);
    if (cleanupError) return respond(500, "O perfil não foi configurado e a conta não pôde ser removida. Confira o usuário no Supabase antes de tentar novamente.");
    return respond(500, "O perfil não foi configurado; a conta criada foi removida.");
  }
  return respond(200, "Usuário cadastrado. Ele deverá alterar a senha no primeiro acesso.");
});
