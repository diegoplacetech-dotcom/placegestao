import type { SupabaseClient } from "@supabase/supabase-js";

const imageTypes: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

export function validateProductImage(file: Pick<File, "type" | "size">): string | null {
  if (!Object.prototype.hasOwnProperty.call(imageTypes, file.type)) return "Escolha uma imagem JPEG, PNG ou WebP.";
  if (file.size < 1 || file.size > 5 * 1024 * 1024) return "A imagem deve ter entre 1 byte e 5 MB.";
  return null;
}

export async function saveProductImage(
  supabase: SupabaseClient,
  product: { id: string; image_path: string | null },
  file: File | null,
): Promise<string | null> {
  if (file) {
    const validation = validateProductImage(file);
    if (validation) throw new Error(validation);
  } else if (!product.image_path) {
    return null;
  }

  const bucket = supabase.storage.from("product-images");
  const newPath = file ? `${product.id}/${crypto.randomUUID()}.${imageTypes[file.type]}` : null;
  if (file && newPath) {
    const { error } = await bucket.upload(newPath, file, { contentType: file.type, upsert: false });
    if (error) throw new Error(`Não foi possível enviar a imagem: ${error.message}`);
  }

  let update = supabase.from("products").update({ image_path: newPath }).eq("id", product.id);
  update = product.image_path ? update.eq("image_path", product.image_path) : update.is("image_path", null);
  let result;
  try {
    result = await update.select("id").maybeSingle();
  } catch (issue) {
    throw new Error(`Não foi possível confirmar a alteração da imagem: ${issue instanceof Error ? issue.message : "Erro de conexão."}. Atualize a lista antes de tentar novamente; o arquivo enviado pode permanecer no armazenamento.`);
  }
  const { data, error } = result;
  if (error) {
    throw new Error(`Não foi possível confirmar a alteração da imagem: ${error.message}. Atualize a lista antes de tentar novamente; o arquivo enviado pode permanecer no armazenamento.`);
  }
  if (!data) {
    if (newPath) {
      const { error: cleanupError } = await bucket.remove([newPath]);
      if (cleanupError) throw new Error(`O produto foi alterado por outro usuário. Atualize a lista; não foi possível limpar o arquivo enviado: ${cleanupError.message}`);
    }
    throw new Error("O produto foi alterado ou removido por outro usuário. Atualize a lista antes de tentar novamente.");
  }
  if (product.image_path) {
    const { error: cleanupError } = await bucket.remove([product.image_path]);
    if (cleanupError) return `A imagem foi atualizada, mas não foi possível excluir o arquivo anterior: ${cleanupError.message}`;
  }
  return null;
}
