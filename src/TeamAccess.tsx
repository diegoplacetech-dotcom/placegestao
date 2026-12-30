import { FormEvent, useState } from "react";
import { FunctionsHttpError, SupabaseClient } from "@supabase/supabase-js";

export const pendingPasswordRole = "placetech_password_setup";

async function functionError(error: Error): Promise<string> {
  if (error instanceof FunctionsHttpError) {
    try {
      const body: unknown = await error.context.json();
      if (typeof body === "object" && body !== null && "message" in body && typeof body.message === "string") return body.message;
    } catch {
      return "Não foi possível interpretar a resposta do servidor.";
    }
  }
  return "Não foi possível confirmar a operação. Confira a equipe antes de tentar novamente.";
}

export function CreateTeamUser({ supabase, role, onCreated }: {
  supabase: SupabaseClient;
  role: string;
  onCreated: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [userRole, setUserRole] = useState("attendant");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  if (!["admin", "manager"].includes(role)) return null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    if (password !== confirmation) {
      setError("As senhas não coincidem.");
      return;
    }
    if (password.length < 12 || new TextEncoder().encode(password).length > 72) {
      setError("A senha deve ter pelo menos 12 caracteres e até 72 bytes.");
      return;
    }
    setBusy(true);
    const result = await supabase.functions.invoke("team-users", {
      body: { action: "create", name, email, role: userRole, password },
    });
    setBusy(false);
    if (result.error) {
      setError(await functionError(result.error));
      return;
    }
    setName("");
    setEmail("");
    setUserRole("attendant");
    setPassword("");
    setConfirmation("");
    setOpen(false);
    setNotice("Usuário cadastrado. Ele deverá alterar a senha no primeiro acesso.");
    await onCreated();
  }

  return <>
    <button className="button primary" onClick={() => { setOpen(true); setNotice(""); setError(""); }}>Novo usuário</button>
    {notice && <span className="field-hint" role="status">{notice}</span>}
    {open && <div className="modal-backdrop"><form className="modal-card" onSubmit={(event) => void submit(event)}>
      <div className="modal-heading"><div><span className="eyebrow">EQUIPE</span><h2>Novo usuário</h2></div></div>
      <p className="field-hint">Compartilhe a senha temporária por um canal seguro. O usuário deverá alterá-la ao entrar.</p>
      <label>Nome<input value={name} onChange={(event) => setName(event.target.value)} maxLength={120} required /></label>
      <label>E-mail<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} maxLength={254} required autoComplete="off" /></label>
      <label>Função<select value={userRole} onChange={(event) => setUserRole(event.target.value)}>
        <option value="attendant">Atendente</option><option value="technician">Técnico</option><option value="finance">Financeiro</option><option value="sales">Vendas</option><option value="staff">Equipe</option><option value="manager">Gerente</option>{role === "admin" && <option value="admin">Administrador</option>}
      </select></label>
      <label>Senha temporária<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} minLength={12} required autoComplete="new-password" /></label>
      <label>Confirmar senha<input type="password" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} minLength={12} required autoComplete="new-password" /></label>
      {error && <div className="alert error" role="alert">{error}</div>}
      <div className="modal-actions"><button type="button" className="button secondary" disabled={busy} onClick={() => { setOpen(false); setPassword(""); setConfirmation(""); }}>Cancelar</button><button className="button primary" disabled={busy}>{busy ? "Cadastrando…" : "Cadastrar usuário"}</button></div>
    </form></div>}
  </>;
}

export function PasswordSetup({ supabase }: { supabase: SupabaseClient }) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    if (newPassword !== confirmation || currentPassword === newPassword) {
      setError("Confirme uma nova senha diferente da senha temporária.");
      return;
    }
    if (newPassword.length < 12 || new TextEncoder().encode(newPassword).length > 72) {
      setError("A nova senha deve ter pelo menos 12 caracteres e até 72 bytes.");
      return;
    }
    setBusy(true);
    const result = await supabase.functions.invoke("team-users", {
      body: { action: "activate", currentPassword, newPassword },
    });
    if (result.error) {
      setBusy(false);
      setError(await functionError(result.error));
      return;
    }
    setCurrentPassword("");
    setNewPassword("");
    setConfirmation("");
    const { error: signOutError } = await supabase.auth.signOut();
    setBusy(false);
    if (signOutError) setError("Senha alterada, mas não foi possível sair. Feche a sessão e entre com a nova senha.");
  }

  async function signOut() {
    const { error: signOutError } = await supabase.auth.signOut();
    if (signOutError) setError("Não foi possível sair. Tente novamente.");
  }

  return <main className="setup-screen"><form className="setup-card login-form" onSubmit={(event) => void submit(event)}>
    <span className="eyebrow">PRIMEIRO ACESSO</span><h2>Crie sua senha</h2>
    <p>Antes de acessar o sistema, substitua a senha temporária recebida.</p>
    <label>Senha temporária<input type="password" autoComplete="current-password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} required /></label>
    <label>Nova senha<input type="password" autoComplete="new-password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} minLength={12} required /></label>
    <label>Confirmar nova senha<input type="password" autoComplete="new-password" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} minLength={12} required /></label>
    {error && <div className="alert error" role="alert">{error}</div>}
    <button className="button primary" disabled={busy}>{busy ? "Alterando…" : "Alterar senha"}</button>
    <button type="button" className="button secondary" disabled={busy} onClick={() => void signOut()}>Sair</button>
  </form></main>;
}
