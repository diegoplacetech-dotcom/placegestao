export type PurchaseProduct = {
  id: string;
  name: string;
  sku: string;
  barcode: string | null;
  unit: string;
  stock: number;
  cost_price: number;
};

export type PurchaseItem = {
  description: string;
  supplier_code: string;
  barcode: string;
  commercial_unit: string;
  quantity: string;
  conversion_factor: string;
  unit_cost: string;
  product_id: string;
  new_product: { name: string; sku: string; category: string; unit: string; sale_price: string; barcode: string } | null;
};

export type PurchaseForm = {
  source: "manual" | "xml";
  access_key: string;
  supplier_name: string;
  supplier_document: string;
  invoice_number: string;
  invoice_series: string;
  issue_date: string;
  items: PurchaseItem[];
};

function child(parent: Element, name: string): Element | undefined {
  return Array.from(parent.children).find((element) => element.localName === name);
}

function text(parent: Element, name: string): string {
  return child(parent, name)?.textContent?.trim() ?? "";
}

export function stockQuantity(quantity: string, factor: string): number | null {
  if (!/^\d{1,6}(?:\.\d{1,4})?$/.test(quantity) || !/^\d{1,6}(?:\.\d{1,6})?$/.test(factor)) return null;
  const [wholeQuantity, decimalQuantity = ""] = quantity.split(".");
  const [wholeFactor, decimalFactor = ""] = factor.split(".");
  const product = BigInt(wholeQuantity + decimalQuantity) * BigInt(wholeFactor + decimalFactor);
  const divisor = 10n ** BigInt(decimalQuantity.length + decimalFactor.length);
  if (product === 0n || product % divisor !== 0n || product / divisor > 1000000n) return null;
  return Number(product / divisor);
}

export function purchaseItemsTotalCents(items: Array<Pick<PurchaseItem, "quantity" | "unit_cost">>): number {
  if (!items.length || items.length > 200) throw new Error("Informe entre 1 e 200 itens.");
  let total = 0n;
  for (const item of items) {
    if (!/^\d{1,6}(?:\.\d{1,4})?$/.test(item.quantity)
      || !/^\d{1,10}(?:\.\d{1,10})?$/.test(item.unit_cost)) {
      throw new Error("Confira a quantidade e o custo dos itens.");
    }
    const [quantity, quantityFraction = ""] = item.quantity.split(".");
    const [cost, costFraction = ""] = item.unit_cost.split(".");
    const quantityScaled = BigInt(quantity + quantityFraction.padEnd(4, "0"));
    if (quantityScaled === 0n) throw new Error("A quantidade deve ser maior que zero.");
    const costScaled = BigInt(cost + costFraction.padEnd(10, "0"));
    total += quantityScaled * costScaled;
  }
  const cents = (total + 500000000000n) / 1000000000000n;
  if (cents > 999999999999n) throw new Error("O valor da compra excede o limite financeiro.");
  return Number(cents);
}

export function suggestProduct(item: Pick<PurchaseItem, "barcode" | "supplier_code">, products: PurchaseProduct[]): string {
  if (item.barcode && /^\d{8}$|^\d{12,14}$/.test(item.barcode)) {
    const matches = products.filter((product) => product.barcode === item.barcode);
    if (matches.length === 1) return matches[0].id;
    if (matches.length > 1) return "";
  }
  if (item.supplier_code) {
    const matches = products.filter((product) => product.sku.toUpperCase() === item.supplier_code.toUpperCase());
    if (matches.length === 1) return matches[0].id;
  }
  return "";
}

export function parsePurchaseXml(xml: string, products: PurchaseProduct[]): PurchaseForm {
  if (xml.length > 2_000_000 || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error("XML muito grande ou com declaração não permitida.");
  const document = new DOMParser().parseFromString(xml, "application/xml");
  if (document.querySelector("parsererror")) throw new Error("O arquivo não é um XML válido.");
  const root = document.documentElement;
  const nfe = root.localName === "nfeProc" ? child(root, "NFe") : undefined;
  const info = nfe && child(nfe, "infNFe");
  const protocol = child(root, "protNFe");
  const protocolInfo = protocol && child(protocol, "infProt");
  if (!info || !protocolInfo || !["100", "150"].includes(text(protocolInfo, "cStat"))) {
    throw new Error("Selecione o XML completo de uma NF-e autorizada, com protocolo de autorização.");
  }
  const accessKey = info.getAttribute("Id")?.replace(/^NFe/, "") ?? "";
  if (!/^[0-9A-Z]{44}$/.test(accessKey) || text(protocolInfo, "chNFe") !== accessKey) {
    throw new Error("A chave da NF-e não corresponde ao protocolo.");
  }
  const issuer = child(info, "emit");
  const identity = child(info, "ide");
  if (!issuer || !identity || text(identity, "mod") !== "55") throw new Error("O arquivo não contém uma NF-e modelo 55 válida.");
  const details = Array.from(info.children).filter((element) => element.localName === "det");
  if (details.length < 1 || details.length > 200) throw new Error("A nota deve conter entre 1 e 200 itens.");
  const items = details.map((detail): PurchaseItem => {
    const product = child(detail, "prod");
    if (!product) throw new Error("A nota contém item sem dados do produto.");
    const barcode = text(product, "cEAN");
    const item: PurchaseItem = {
      description: text(product, "xProd"), supplier_code: text(product, "cProd"),
      barcode: barcode === "SEM GTIN" ? "" : barcode,
      commercial_unit: text(product, "uCom"), quantity: text(product, "qCom"),
      conversion_factor: "1", unit_cost: text(product, "vUnCom"), product_id: "", new_product: null,
    };
    item.product_id = suggestProduct(item, products);
    return item;
  });
  return {
    source: "xml", access_key: accessKey, supplier_name: text(issuer, "xNome"),
    supplier_document: text(issuer, "CNPJ") || text(issuer, "CPF"),
    invoice_number: text(identity, "nNF"), invoice_series: text(identity, "serie"),
    issue_date: (text(identity, "dhEmi") || text(identity, "dEmi")).slice(0, 10), items,
  };
}
