import { FormEvent, useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { saveProductImage, validateProductImage } from "./product-image";

type ImageProduct = { id: string; name: string; image_path: string | null };

export function useProductImageUrls(supabase: SupabaseClient | null, products: ImageProduct[], enabled: boolean) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    if (!enabled || !supabase) {
      setUrls({});
      setError("");
      return () => { active = false; };
    }
    const paths = products.flatMap((product) => product.image_path ? [product.image_path] : []);
    if (!paths.length) {
      setUrls({});
      setError("");
      return () => { active = false; };
    }
    async function load() {
      if (!supabase) return;
      try {
        const batches: string[][] = [];
        for (let index = 0; index < paths.length; index += 100) batches.push(paths.slice(index, index + 100));
        const results = await Promise.all(batches.map((batch) => supabase.storage.from("product-images").createSignedUrls(batch, 3600)));
        if (!active) return;
        const next: Record<string, string> = {};
        let failed = false;
        for (const result of results) {
          if (result.error) {
            failed = true;
            continue;
          }
          for (const image of result.data) {
            if (image.path && image.signedUrl && !image.error) next[image.path] = image.signedUrl;
            else failed = true;
          }
        }
        if (Object.keys(next).length !== paths.length) failed = true;
        setUrls(next);
        setError(failed ? "Não foi possível carregar todas as imagens dos produtos. Atualize os dados para tentar novamente." : "");
      } catch (issue) {
        if (active) {
          setUrls({});
          setError(`Não foi possível carregar as imagens: ${issue instanceof Error ? issue.message : "Erro de conexão."}`);
        }
      }
    }
    void load();
    const timer = window.setInterval(() => void load(), 45 * 60 * 1000);
    return () => { active = false; window.clearInterval(timer); };
  }, [supabase, products, enabled]);

  return { urls, error };
}

export function ProductImagePicker({ file, onChange, disabled = false }: { file: File | null; onChange: (file: File | null) => void; disabled?: boolean }) {
  const [preview, setPreview] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!file) {
      setPreview("");
      return;
    }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  return <div className="product-image-picker">
    <label>Imagem do produto <span className="optional">(opcional)</span>
      <input type="file" accept="image/jpeg,image/png,image/webp" disabled={disabled} onChange={(event) => {
        const selected = event.target.files?.[0] ?? null;
        const validation = selected ? validateProductImage(selected) : null;
        event.target.setCustomValidity(validation ?? "");
        setError(validation ?? "");
        onChange(validation ? null : selected);
      }} />
    </label>
    <span className="field-hint">JPEG, PNG ou WebP, até 5 MB.</span>
    {preview && <img className="product-image-preview" src={preview} alt="Prévia da imagem escolhida" />}
    {error && <div className="alert error" role="alert">{error}</div>}
  </div>;
}

export function ProductThumbnail({ name, path, url }: { name: string; path: string | null; url?: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [url]);
  if (!path) return <span className="product-image-placeholder">Sem imagem</span>;
  if (!url || failed) return <span className="product-image-placeholder">Imagem indisponível</span>;
  return <img className="product-thumbnail" src={url} alt={`Imagem de ${name}`} onError={() => setFailed(true)} />;
}

export function ProductImageEditor({ supabase, product, imageUrl, onClose, onUpdated }: {
  supabase: SupabaseClient;
  product: ImageProduct;
  imageUrl?: string;
  onClose: () => void;
  onUpdated: (warning: string | null) => Promise<void>;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || saving) return;
    await change(file);
  }

  async function change(next: File | null) {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      const warning = await saveProductImage(supabase, product, next);
      await onUpdated(warning);
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "Não foi possível alterar a imagem. Atualize a lista antes de tentar novamente.");
    } finally {
      setSaving(false);
    }
  }

  return <div className="modal-backdrop"><form className="modal-card" role="dialog" aria-modal="true" aria-labelledby="product-image-title" onSubmit={(event) => void save(event)}>
    <div className="modal-heading"><div><span className="eyebrow">PRODUTO</span><h2 id="product-image-title">Imagem do produto</h2><p>{product.name}</p></div><button type="button" className="icon-button" disabled={saving} aria-label="Fechar" onClick={onClose}>×</button></div>
    {imageUrl && <img className="product-image-preview" src={imageUrl} alt={`Imagem atual de ${product.name}`} />}
    {product.image_path && !imageUrl && <p className="field-hint">Imagem atual indisponível para visualização.</p>}
    <ProductImagePicker file={file} disabled={saving} onChange={(next) => { setFile(next); setConfirmRemoval(false); }} />
    {error && <div className="alert error" role="alert">{error}</div>}
    {confirmRemoval && <div className="alert error">Remover a imagem atual deste produto?
      <div className="modal-actions"><button type="button" className="button secondary" disabled={saving} onClick={() => setConfirmRemoval(false)}>Cancelar remoção</button><button type="button" className="button primary" disabled={saving} onClick={() => void change(null)}>Confirmar remoção</button></div>
    </div>}
    <div className="modal-actions">
      {product.image_path && !confirmRemoval && <button type="button" className="button secondary" disabled={saving} onClick={() => setConfirmRemoval(true)}>Remover imagem</button>}
      <button type="button" className="button secondary" disabled={saving} onClick={onClose}>Fechar</button>
      <button type="submit" className="button primary" disabled={saving || !file}>{saving ? "Salvando…" : "Salvar imagem"}</button>
    </div>
  </form></div>;
}
