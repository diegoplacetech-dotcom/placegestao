type RequestRow = {
  id: string; product_id: string | null; description: string; supplier: string;
  quantity: number; received_quantity: number; status: string;
};

export function reportLines(rows: RequestRow[], products: { id: string; sku: string; name: string }[], supplier: string | null) {
  const catalog = new Map(products.map((product) => [product.id, product]));
  const lines = new Map<string, { id: string; name: string; sku: string; quantity: number }>();
  for (const row of rows) {
    if (row.status !== "requested" || (supplier !== null && row.supplier.trim() !== supplier)) continue;
    const quantity = row.quantity - row.received_quantity;
    if (quantity <= 0) continue;
    const product = row.product_id ? catalog.get(row.product_id) : undefined;
    const id = row.product_id ?? "legacy-" + row.id;
    const line = lines.get(id) ?? { id, name: product?.name ?? row.description, sku: product?.sku ?? "", quantity: 0 };
    line.quantity += quantity;
    lines.set(id, line);
  }
  return [...lines.values()].sort((a, b) => a.name.localeCompare(b.name, "pt-BR") || a.sku.localeCompare(b.sku));
}

export function supplierMessage(lines: ReturnType<typeof reportLines>) {
  return [
    "Olá! Poderia confirmar a disponibilidade, o preço e o prazo de entrega destas peças?",
    "",
    ...lines.map(({ quantity, name, sku }) => `• ${quantity.toLocaleString("pt-BR")} × ${name}${sku ? " (" + sku + ")" : ""}`),
    "",
    "Obrigado!",
  ].join("\n");
}

export function whatsappNumber(phone: string) {
  const digits = phone.replace(/\D/g, "");
  if (!phone.trim()) return "";
  if (!/^\+?[\d ().-]+$/.test(phone.trim())) return null;
  if (phone.trim().startsWith("+") && !digits.startsWith("55")) return /^[1-9]\d{7,14}$/.test(digits) ? digits : null;
  const local = digits.replace(/^55(?=\d{10,11}$)/, "");
  return /^[1-9]\d{9,10}$/.test(local) ? "55" + local : null;
}
