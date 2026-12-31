import { useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";

export function usePhotoPolicy(supabase: SupabaseClient, enabled = true) {
  const [optional, setOptional] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    setOptional(null);
    setError("");
    if (!enabled) return;
    void supabase.from("work_order_settings").select("allow_missing_photos").eq("id", 1).single()
      .then(({ data, error }) => {
        if (!active) return;
        if (error || !data) setError("Não foi possível consultar a regra de fotos.");
        else setOptional(data.allow_missing_photos);
      });
    return () => { active = false; };
  }, [supabase, enabled, revision]);
  return { optional, setOptional, error, retry: () => setRevision((v) => v + 1) };
}

export function WorkOrderSettings({supabase, canEdit}: {supabase: SupabaseClient; canEdit: boolean}) {
  const {optional, setOptional, error, retry} = usePhotoPolicy(supabase);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  async function change(value: boolean) {
    if (saving || !canEdit) return;
    setSaving(true);
    setMessage("");
    try {
      const result = await supabase.from("work_order_settings").update({allow_missing_photos:value})
        .eq("id",1).select("allow_missing_photos").single();
      if (result.error || !result.data) throw result.error;
      setOptional(result.data.allow_missing_photos);
      setMessage("Regra salva para toda a equipe.");
    } catch {
      setMessage("Não foi possível confirmar a alteração. Confira a regra antes de tentar novamente.");
      retry();
    } finally { setSaving(false); }
  }
  return <section className="panel data-panel">
    <div className="panel-heading"><div><h2>Ordens de serviço</h2><p>Fotos na abertura da OS</p></div></div>
    <div className="company-settings-content">
      {error ? <p role="alert">{error} <button type="button" className="text-button" onClick={retry}>Tentar novamente</button></p> :
        optional === null ? <p>Consultando regra…</p> : <>
          <label className="purchase-review"><input type="checkbox" checked={optional} disabled={!canEdit || saving}
            onChange={(e) => void change(e.target.checked)} />Permitir avançar sem fotos do dispositivo</label>
          <p>{optional ? "As fotos são opcionais. A equipe pode abrir a OS sem fotos ou anexar apenas as disponíveis." :
            "A equipe precisa anexar uma foto de cada uma das seis faces do dispositivo para avançar."}</p>
          {!canEdit && <p>Somente administradores e gerentes podem alterar esta regra.</p>}
        </>}
      <span role="status">{saving ? "Salvando…" : message}</span>
    </div>
  </section>;
}
