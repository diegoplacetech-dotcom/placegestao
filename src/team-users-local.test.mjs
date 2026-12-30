import test from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";

const url = process.env.LOCAL_API_URL;
const anonKey = process.env.LOCAL_ANON_KEY;
const serviceKey = process.env.LOCAL_SERVICE_ROLE_KEY;
const available = Boolean(url && anonKey && serviceKey);

test("team user creation, first password change, and manager restrictions", { skip: !available }, async () => {
  const endpoint = new URL(url);
  assert.ok(["localhost", "127.0.0.1", "::1"].includes(endpoint.hostname), "Tests require a local Supabase endpoint");
  const service = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const users = [];
  const password = "Local-temporary-123!";
  const newPassword = "Local-new-password-456!";
  const suffix = Date.now();
  const client = () => createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });

  async function createExisting(role) {
    const email = `${role}-${suffix}@example.test`;
    const { data, error } = await service.auth.admin.createUser({ email, password, email_confirm: true });
    assert.ifError(error);
    users.push(data.user.id);
    const profile = await service.from("profiles").update({ role }).eq("id", data.user.id).select("id").single();
    assert.ifError(profile.error);
    const signedIn = client();
    assert.ifError((await signedIn.auth.signInWithPassword({ email, password })).error);
    return { signedIn, email, id: data.user.id };
  }

  async function invoke(signedIn, body) {
    return signedIn.functions.invoke("team-users", { body });
  }

  try {
    const signup = await client().auth.signUp({ email: `signup-${suffix}@example.test`, password });
    assert.ok(signup.error, "Public signups must be disabled");
    const admin = await createExisting("admin");
    const manager = await createExisting("manager");
    const staff = await createExisting("staff");
    const createdEmail = `new-${suffix}@example.test`;
    const createBody = { action: "create", name: "Pessoa teste", email: createdEmail, password, role: "finance" };

    assert.equal((await invoke(staff.signedIn, createBody)).error.context.status, 403);
    assert.equal((await invoke(manager.signedIn, { ...createBody, role: "admin" })).error.context.status, 403);
    const deniedPromotion = await manager.signedIn.from("profiles").update({ role: "admin" }).eq("id", staff.id).select("id").single();
    assert.ok(deniedPromotion.error);
    const deniedAdminEdit = await manager.signedIn.from("profiles").update({ role: "staff" }).eq("id", admin.id).select("id").single();
    assert.ok(deniedAdminEdit.error);
    assert.ifError((await invoke(manager.signedIn, createBody)).error);
    assert.equal((await invoke(manager.signedIn, createBody)).error.context.status, 400);

    const pending = client();
    const login = await pending.auth.signInWithPassword({ email: createdEmail, password });
    assert.ifError(login.error);
    users.push(login.data.user.id);
    assert.equal(login.data.user.role, "placetech_password_setup");
    assert.ok((await pending.from("customers").select("id").limit(1)).error);
    assert.ok((await pending.rpc("work_order_dashboard")).error);
    assert.ok((await pending.storage.from("finance-attachments").list()).error);
    assert.equal((await invoke(pending, { action: "create", ...createBody })).error.context.status, 403);

    await fetch(`${url}/auth/v1/user`, {
      method: "PUT",
      headers: { apikey: anonKey, Authorization: `Bearer ${login.data.session.access_token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ role: "authenticated" }),
    });
    assert.equal((await service.auth.admin.getUserById(login.data.user.id)).data.user.role, "placetech_password_setup");

    const incompleteEmail = `incomplete-${suffix}@example.test`;
    const incomplete = await service.auth.admin.createUser({ email: incompleteEmail, password, email_confirm: true, role: "placetech_password_setup" });
    assert.ifError(incomplete.error);
    users.push(incomplete.data.user.id);
    const incompleteClient = client();
    assert.ifError((await incompleteClient.auth.signInWithPassword({ email: incompleteEmail, password })).error);
    assert.equal((await invoke(incompleteClient, { action: "activate", currentPassword: password, newPassword })).error.context.status, 403);

    assert.equal((await invoke(pending, { action: "activate", currentPassword: "wrong-password", newPassword })).error.context.status, 400);
    assert.equal((await invoke(pending, { action: "activate", currentPassword: password, newPassword: password })).error.context.status, 400);
    assert.ifError((await invoke(pending, { action: "activate", currentPassword: password, newPassword })).error);
    assert.ok((await pending.from("customers").select("id").limit(1)).error);
    const active = client();
    assert.ifError((await active.auth.signInWithPassword({ email: createdEmail, password: newPassword })).error);
    assert.ifError((await active.from("customers").select("id").limit(1)).error);
    const profile = await active.from("profiles").select("role").eq("id", login.data.user.id).single();
    assert.ifError(profile.error);
    assert.equal(profile.data.role, "finance");
    const adminPromotion = await admin.signedIn.from("profiles").update({ role: "admin" }).eq("id", staff.id).select("id").single();
    assert.ifError(adminPromotion.error);
  } finally {
    for (const id of users.reverse()) {
      const { error } = await service.auth.admin.deleteUser(id);
      assert.ifError(error);
    }
  }
});
