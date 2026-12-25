import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const modules = ["overview", "customers", "services", "stock", "team"] as const;
const dataKeys = ["customer_sensitive", "product_cost"] as const;
const roles = ["admin", "manager", "technician", "sales", "staff"] as const;

function response(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return response(405, { error: "Method not allowed." });

  const authorization = request.headers.get("Authorization");
  const token = authorization?.replace(/^Bearer\s+/i, "");
  if (!token) return response(401, { error: "Authentication is required." });

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return response(500, { error: "Server authentication is not configured." });
  }

  const authClient = createClient(supabaseUrl, anonKey);
  const { data: { user }, error: authError } = await authClient.auth.getUser(token);
  if (authError || !user) return response(401, { error: "Authentication is invalid or expired." });

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: callerProfile, error: callerError } = await adminClient
    .from("profiles")
    .select("role,must_change_password")
    .eq("id", user.id)
    .maybeSingle();
  if (callerError) return response(500, { error: "Could not verify the administrator profile." });
  if (callerProfile?.role !== "admin" || callerProfile.must_change_password) {
    return response(403, { error: "Only an active administrator can create team accounts." });
  }

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return response(400, { error: "Invalid request body." });
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return response(400, { error: "Invalid request body." });
  }

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const fullName = typeof body.full_name === "string" ? body.full_name.trim() : "";
  const password = typeof body.temporary_password === "string" ? body.temporary_password : "";
  const role = typeof body.role === "string" ? body.role : "";
  const modulePermissions = body.module_permissions;
  const dataPermissions = body.data_permissions;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return response(400, { error: "Enter a valid email address." });
  }
  if (fullName.length < 1 || fullName.length > 120) {
    return response(400, { error: "Name must contain between 1 and 120 characters." });
  }
  if (password.length < 12 || password.length > 128) {
    return response(400, { error: "Temporary password must contain between 12 and 128 characters." });
  }
  if (!roles.includes(role as typeof roles[number])) {
    return response(400, { error: "Invalid team role." });
  }
  if (typeof modulePermissions !== "object" || modulePermissions === null || Array.isArray(modulePermissions)) {
    return response(400, { error: "Module access is required." });
  }
  if (typeof dataPermissions !== "object" || dataPermissions === null || Array.isArray(dataPermissions)) {
    return response(400, { error: "Data access settings are required." });
  }
  const moduleMap = modulePermissions as Record<string, unknown>;
  const dataMap = dataPermissions as Record<string, unknown>;
  if (modules.some((module) => !["none", "read", "manage"].includes(String(moduleMap[module])))) {
    return response(400, { error: "Each module must have a valid access level." });
  }
  if (dataKeys.some((key) => typeof dataMap[key] !== "boolean")) {
    return response(400, { error: "Sensitive data access must be explicitly set." });
  }

  const { data: created, error: createError } = await adminClient.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: fullName },
  });
  if (createError || !created.user) {
    return response(400, { error: createError?.message ?? "Could not create the account." });
  }

  const userId = created.user.id;
  const { error: profileError } = await adminClient
    .from("profiles")
    .update({ full_name: fullName, role, must_change_password: true })
    .eq("id", userId);
  if (profileError) {
    await adminClient.auth.admin.deleteUser(userId);
    return response(500, { error: "Could not configure the new account. No user was retained." });
  }

  const { error: modulesError } = await adminClient.from("user_module_permissions").upsert(
    modules.map((module_key) => ({
      user_id: userId,
      module_key,
      access_level: moduleMap[module_key] as string,
    })),
    { onConflict: "user_id,module_key" },
  );
  const { error: dataError } = await adminClient.from("user_data_permissions").upsert(
    dataKeys.map((data_key) => ({
      user_id: userId,
      data_key,
      can_view: dataMap[data_key] as boolean,
    })),
    { onConflict: "user_id,data_key" },
  );
  if (modulesError || dataError) {
    await adminClient.auth.admin.deleteUser(userId);
    return response(500, { error: "Could not save account permissions. No user was retained." });
  }

  return response(201, { user_id: userId, email, must_change_password: true });
});
