export type DraftItem = { description: string; sku: string; quantity: number; unit_price: number };
export type ItemInput = { description: string; sku: string; quantity: string; unit_price: string };

export function parseNfeItems(inputs: ItemInput[]): { ok: true; items: DraftItem[] } | { ok: false; error: string } {
  if (inputs.length > 200) return { ok: false, error: "O rascunho aceita até 200 itens." };
  const items: DraftItem[] = [];
  for (const item of inputs) {
    const quantity = Number(item.quantity);
    const price = Number(item.unit_price);
    const description = item.description.trim();
    const sku = item.sku.trim();
    if (!description || description.length > 120 || sku.length > 40 || !item.quantity.trim() || !item.unit_price.trim()
      || !Number.isFinite(quantity) || quantity <= 0 || quantity > 999999
      || !Number.isFinite(price) || price < 0 || price > 999999999
      || !/^\d+(?:\.\d{1,3})?$/.test(item.quantity)
      || !/^\d+(?:\.\d{1,2})?$/.test(item.unit_price)) {
      return { ok: false, error: "Confira descrição, quantidade (até 3 casas decimais) e valor unitário (até 2 casas) dos itens." };
    }
    items.push({ description, sku, quantity, unit_price: price });
  }
  return { ok: true, items };
}
