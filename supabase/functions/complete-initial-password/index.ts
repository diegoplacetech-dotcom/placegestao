import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function response(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return response(405, { error: "Method not allowed." });

  const token = request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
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

  let password = "";
  try {
    const body: unknown = await request.json();
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return response(400, { error: "Invalid request body." });
    }
    const value = (body as Record<string, unknown>).new_password;
    if (typeof value !== "string") return response(400, { error: "A new password is required." });
    password = value;
  } catch {
    return response(400, { error: "Invalid request body." });
  }
  if (password.length < 12 || password.length > 128) {
    return response(400, { error: "New password must contain between 12 and 128 characters." });
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: profile, error: profileError } = await adminClient
    .from("profiles")
    .select("must_change_password")
    .eq("id", user.id)
    .maybeSingle();
  if (profileError) return response(500, { error: "Could not verify the account." });
  if (!profile?.must_change_password) {
    return response(403, { error: "This account does not require an initial password change." });
  }

  const { error: passwordError } = await adminClient.auth.admin.updateUserById(user.id, { password });
  if (passwordError) return response(400, { error: passwordError.message });

  const { error: updateError } = await adminClient
    .from("profiles")
    .update({ must_change_password: false })
    .eq("id", user.id);
  if (updateError) {
    return response(500, { error: "Password changed, but access activation failed. Contact an administrator." });
  }

  return response(200, { password_changed: true });
});
