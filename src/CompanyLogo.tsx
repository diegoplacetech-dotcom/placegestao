import { useEffect, useRef, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";

export async function prepareImage(file: File) {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 5 * 1024 * 1024) {
    throw new Error("Escolha uma imagem PNG, JPG ou WebP de até 5 MB.");
  }
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error("Não foi possível abrir a imagem. Escolha outro arquivo.");
  });
  try {
    const scale = Math.min(1, 1024 / bitmap.width, 1024 / bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Não foi possível preparar o logotipo neste navegador.");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.95, 0.85, 0.7]) {
      const image = canvas.toDataURL("image/webp", quality);
      if (image.startsWith("data:image/webp;base64,") && image.length <= 700000) return image;
    }
    throw new Error("Não foi possível converter a imagem. Tente uma versão menor ou outro navegador.");
  } finally {
    bitmap.close();
  }
}

export function CompanyLogo({ supabase, canEdit }: { supabase: SupabaseClient; canEdit: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setFailed(false);
    void supabase.from("company_logo").select("image").eq("id", 1).abortSignal(controller.signal).single()
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (error || !data) setFailed(true);
        else { setSaved(data.image); setDraft(data.image); }
        setBusy(false);
      });
    return () => controller.abort();
  }, [supabase, retry]);

  async function choose(file: File) {
    setBusy(true);
    setNotice("");
    setError("");
    try { setDraft(await prepareImage(file)); }
    catch (issue) { setError(issue instanceof Error ? issue.message : "Imagem inválida."); }
    finally { setBusy(false); }
  }

  async function save() {
    setBusy(true);
    setError("");
    try {
      const { error } = await supabase.from("company_logo").update({ image: draft }).eq("id", 1).select("id").single();
      if (error) throw error;
      setSaved(draft);
      setNotice(draft ? "Logotipo salvo." : "Logotipo removido.");
    } catch {
      setError("Não foi possível salvar o logotipo. Confira sua conexão e permissão.");
    } finally { setBusy(false); }
  }

  return <section className="company-logo" aria-label="Logotipo da empresa">
    <div className="company-logo-preview">{draft ? <img src={draft} alt="Logotipo da empresa" /> :
      <span>{busy ? "Carregando…" : failed ? "Indisponível" : "Sem logotipo"}</span>}</div>
    <div>
      <h3>Logotipo da empresa</h3>
      {failed ? <p role="alert">Não foi possível carregar o logotipo. <button type="button" className="text-button" onClick={() => setRetry(retry + 1)}>Tentar novamente</button></p> :
        canEdit && <>
          <p>PNG, JPG ou WebP de até 5 MB. O logotipo é compartilhado pela matriz e pelas filiais.</p>
          <input hidden ref={input} type="file" accept="image/png,image/jpeg,image/webp" aria-label="Arquivo do logotipo"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void choose(file);
            }} />
          <div className="purchase-actions">
            <button type="button" className="button secondary" disabled={busy} onClick={() => input.current?.click()}>{draft ? "Trocar imagem" : "Escolher imagem"}</button>
            {draft && <button type="button" className="text-button customer-delete" disabled={busy} onClick={() => {
              setDraft(null); setNotice(""); setError("");
            }}>Remover</button>}
            {draft !== saved && <>
              <button type="button" className="button primary" disabled={busy} onClick={() => void save()}>{draft ? "Salvar logotipo" : "Confirmar remoção"}</button>
              <button type="button" className="text-button" disabled={busy} onClick={() => { setDraft(saved); setError(""); }}>Cancelar</button>
            </>}
          </div>
        </>}
      {error && <p role="alert" className="alert error">{error}</p>}
      {notice && <p role="status" className="alert success">{notice}</p>}
    </div>
  </section>;
}
