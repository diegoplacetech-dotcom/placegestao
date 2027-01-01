import type { FinanceFrequency } from "./finance";

export type FinanceDirection = "payable" | "receivable";
export type FinanceEntry = {
  id: string;
  direction: FinanceDirection;
  description: string;
  amount: number;
  original_amount: number;
  settled_amount: number;
  competence: string;
  due_date: string;
  customer_id: string | null;
  supplier_id: string | null;
  category_id: string | null;
  bank_account_id: string | null;
  expense_kind: "fixed" | "variable" | null;
  payment_method: string | null;
  notes: string;
  source_type: string;
  source_id: string | null;
  series_id: string | null;
  occurrence_index: number | null;
  cancelled_at: string | null;
};
export type FinanceNamed = { id: string; name: string; is_active: boolean; tax_id?:string; phone?:string; email?:string; trade_name?:string };
export type FinanceCategory = FinanceNamed & { direction: FinanceDirection };
export type FinanceSettlement = {
  id: string; entry_id: string; amount: number; settled_on: string; payment_method: string;
};
export type FinanceReversal = { settlement_id: string };
export type FinanceAttachment = { id: string; entry_id: string; object_path: string; file_name: string };
export type FinanceAllocation = { entry_id: string; cost_center_id: string; basis_points: number };
export type FinanceReceipt = { id: string; supplier_id?:string; supplier_document?:string; supplier_name: string; invoice_number: string; invoice_series: string };
export type FinanceSeries = {
  id: string; frequency: FinanceFrequency; series_type: "installments" | "recurring";
  start_date: string; end_date: string | null; occurrence_count: number | null; generated_count: number;
};
export type FinanceData = {
  entries: FinanceEntry[];
  customers: FinanceNamed[];
  suppliers: FinanceNamed[];
  categories: FinanceCategory[];
  accounts: FinanceNamed[];
  centers: FinanceNamed[];
  settlements: FinanceSettlement[];
  reversals: FinanceReversal[];
  attachments: FinanceAttachment[];
  allocations: FinanceAllocation[];
  receipts: FinanceReceipt[];
  series: FinanceSeries[];
};
export type FinanceRpc = (name: string, args: Record<string, unknown>, requestId?: boolean) => Promise<boolean>;

export const financeMoney = (value: number) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value);
export const financeToday = () => {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};

const uuidResults = new Set([
  "finance_create_entry", "finance_create_purchase_payable", "finance_create_series", "finance_edit_entry",
  "finance_edit_series", "finance_settle", "finance_reverse", "finance_save_dictionary", "finance_register_attachment",
]);

export function validFinanceResult(name: string, value: unknown): boolean {
  if (uuidResults.has(name)) return typeof value === "string"
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
  if (name === "finance_generate_series") return typeof value === "number" && Number.isInteger(value) && value >= 0;
  return value === null;
}

export function definiteFinanceFailure(code: string): boolean {
  return code === "P0001" || code === "42501" || code.startsWith("22") || code.startsWith("23");
}
