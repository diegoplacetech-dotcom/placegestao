export type FinanceFrequency = "daily" | "weekly" | "biweekly" | "monthly" | "quarterly" | "yearly";

type DateParts = { year: number; month: number; day: number };

function daysInMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function parseDate(value: string): DateParts {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) throw new Error("Informe uma data válida.");
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || year > 9999 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    throw new Error("Informe uma data válida.");
  }
  return { year, month, day };
}

function formatDate({ year, month, day }: DateParts) {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function occurrenceDate(start: string, frequency: FinanceFrequency, index: number): string {
  const date = parseDate(start);
  if (!Number.isSafeInteger(index) || index < 0) throw new Error("Índice de recorrência inválido.");
  if (frequency === "daily" || frequency === "weekly" || frequency === "biweekly") {
    const days = index * (frequency === "daily" ? 1 : frequency === "weekly" ? 7 : 14);
    const result = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
    if (Number.isNaN(result.getTime()) || result.getUTCFullYear() > 9999) throw new Error("Data de recorrência fora do limite.");
    return formatDate({ year: result.getUTCFullYear(), month: result.getUTCMonth() + 1, day: result.getUTCDate() });
  }
  const months = frequency === "monthly" ? 1 : frequency === "quarterly" ? 3 : frequency === "yearly" ? 12 : 0;
  if (!months) throw new Error("Frequência de recorrência inválida.");
  const totalMonths = date.year * 12 + date.month - 1 + index * months;
  const year = Math.floor(totalMonths / 12);
  const month = totalMonths % 12 + 1;
  if (year > 9999) throw new Error("Data de recorrência fora do limite.");
  return formatDate({ year, month, day: Math.min(date.day, daysInMonth(year, month)) });
}

export function occurrenceDates(options: {
  start: string;
  frequency: FinanceFrequency;
  through: string;
  count?: number;
}): string[] {
  const start = formatDate(parseDate(options.start));
  const through = formatDate(parseDate(options.through));
  if (through < start) throw new Error("A data final deve ser igual ou posterior à inicial.");
  if (options.count !== undefined && (!Number.isInteger(options.count) || options.count < 1 || options.count > 600)) {
    throw new Error("Informe entre 1 e 600 ocorrências.");
  }
  const startParts = parseDate(start);
  const dayInterval = options.frequency === "daily" ? 1 : options.frequency === "weekly" ? 7 : options.frequency === "biweekly" ? 14 : 0;
  const monthInterval = options.frequency === "monthly" ? 1 : options.frequency === "quarterly" ? 3 : options.frequency === "yearly" ? 12 : 0;
  if (!dayInterval && !monthInterval) throw new Error("Frequência de recorrência inválida.");
  const maxIndex = dayInterval
    ? Math.floor((Date.UTC(9999, 11, 31) - Date.UTC(startParts.year, startParts.month - 1, startParts.day)) / (86400000 * dayInterval))
    : Math.floor(((9999 - startParts.year) * 12 + 12 - startParts.month) / monthInterval);
  const dates: string[] = [];
  for (let index = 0; index < (options.count ?? 600) && index <= maxIndex; index += 1) {
    const date = occurrenceDate(start, options.frequency, index);
    if (date > through) break;
    dates.push(date);
  }
  if (options.count === undefined && dates.length === 600 && maxIndex >= 600 && occurrenceDate(start, options.frequency, 600) <= through) {
    throw new Error("O período excede 600 ocorrências; escolha uma data final mais próxima.");
  }
  return dates;
}

export function parseMoney(value: string): number {
  if (!/^(?:0|[1-9]\d{0,9})(?:[.,]\d{1,2})?$/.test(value.trim())) {
    throw new Error("Informe um valor monetário válido com até duas casas decimais.");
  }
  const [whole, fraction = ""] = value.trim().replace(",", ".").split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents)) throw new Error("Valor monetário fora do limite.");
  return cents;
}

function balanceCents(value: unknown): number | undefined {
  if ((typeof value !== "number" && typeof value !== "string") || (typeof value === "string" && !value.trim())) return undefined;
  const amount = Number(value);
  const cents = Math.round(amount * 100);
  if (!Number.isFinite(amount) || amount < 0 || !Number.isSafeInteger(cents) || Math.abs(amount * 100 - cents) > 0.00001) return undefined;
  return cents;
}

export function mergeWorkOrderBalances<T extends { id: string; amount: number }>(payments: T[], rows: unknown): Array<T & { settled_amount: number }> {
  if (!Array.isArray(rows) || rows.length !== payments.length) throw new Error("Os saldos das parcelas da OS estão incompletos.");
  const balances = new Map<string, number>();
  const items: unknown[] = rows;
  for (const row of items) {
    if (typeof row !== "object" || row === null || !("payment_id" in row) || typeof row.payment_id !== "string"
      || !("settled_amount" in row) || balances.has(row.payment_id)) {
      throw new Error("Os saldos das parcelas da OS são inválidos.");
    }
    const settled = balanceCents(row.settled_amount);
    if (settled === undefined) throw new Error("Os saldos das parcelas da OS são inválidos.");
    balances.set(row.payment_id, settled);
  }
  return payments.map((payment) => {
    const settled = balances.get(payment.id);
    const amount = balanceCents(payment.amount);
    if (amount === undefined || amount === 0 || settled === undefined || settled > amount) {
      throw new Error("Os saldos das parcelas da OS estão inconsistentes.");
    }
    return { ...payment, settled_amount: settled / 100 };
  });
}

export function mergeReceivableBalances<T extends { id: string }>(receivables: T[], rows: unknown): Array<T & { financial_amount: number; settled_amount: number }> {
  if (!Array.isArray(rows) || rows.length !== receivables.length) throw new Error("Os saldos das parcelas de venda estão incompletos.");
  const balances = new Map<string, { financial_amount: number; settled_amount: number }>();
  const items: unknown[] = rows;
  for (const row of items) {
    if (typeof row !== "object" || row === null || !("receivable_id" in row) || typeof row.receivable_id !== "string"
      || !("amount" in row) || !("settled_amount" in row) || balances.has(row.receivable_id)) {
      throw new Error("Os saldos das parcelas de venda são inválidos.");
    }
    const amount = balanceCents(row.amount);
    const settled = balanceCents(row.settled_amount);
    if (amount === undefined || amount === 0 || settled === undefined || settled > amount) {
      throw new Error("Os saldos das parcelas de venda são inválidos.");
    }
    balances.set(row.receivable_id, { financial_amount: amount / 100, settled_amount: settled / 100 });
  }
  return receivables.map((receivable) => {
    const balance = balances.get(receivable.id);
    if (!balance) throw new Error("Os saldos das parcelas de venda estão inconsistentes.");
    return { ...receivable, ...balance };
  });
}

export function installmentBalance(totalCents: number, parts: readonly { amount: string }[]) {
  const amounts = parts.map(({ amount }, index) => {
    let cents: number;
    try {
      cents = parseMoney(amount);
    } catch {
      throw new Error(`Parcela ${index + 1}: informe um valor válido com até duas casas decimais.`);
    }
    if (!cents) throw new Error(`Parcela ${index + 1}: o valor deve ser maior que zero.`);
    return cents;
  });
  const sum = amounts.reduce((acc, cents) => acc + cents, 0);
  return { amounts, sum, remaining: totalCents - sum };
}

export function splitInstallments(totalCents: number, count: number): number[] {
  if (!Number.isSafeInteger(totalCents) || totalCents < 1
    || !Number.isInteger(count) || count < 1 || count > 600 || totalCents < count) {
    throw new Error("Informe um total e uma quantidade de parcelas válidos.");
  }
  const base = Math.floor(totalCents / count);
  const remainder = totalCents % count;
  return Array.from({ length: count }, (_, index) => base + (index < remainder ? 1 : 0));
}

export function allocateCostCenters(totalCents: number, centers: Array<{ id: string; basisPoints: number }>) {
  if (!Number.isSafeInteger(totalCents) || totalCents <= 0 || !centers.length
    || centers.some((center) => !center.id || !Number.isInteger(center.basisPoints) || center.basisPoints <= 0)
    || new Set(centers.map((center) => center.id)).size !== centers.length
    || centers.reduce((sum, center) => sum + center.basisPoints, 0) !== 10000) {
    throw new Error("Informe centros de custo distintos com rateio total de 100%.");
  }
  const parts = centers.map((center, index) => {
    const weighted = BigInt(totalCents) * BigInt(center.basisPoints);
    return { id: center.id, cents: Number(weighted / 10000n), remainder: weighted % 10000n, index };
  });
  const remaining = totalCents - parts.reduce((sum, part) => sum + part.cents, 0);
  const ranked = [...parts].sort((a, b) => a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1);
  for (let index = 0; index < remaining; index += 1) ranked[index].cents += 1;
  return parts.map(({ id, cents }) => ({ id, cents }));
}

export function financeStatus(options: {
  amountCents: number;
  settledCents: number;
  dueDate: string;
  today: string;
  cancelled: boolean;
}): "cancelled" | "paid" | "partial" | "overdue" | "due_today" | "pending" {
  if (!Number.isSafeInteger(options.amountCents) || options.amountCents <= 0
    || !Number.isSafeInteger(options.settledCents) || options.settledCents < 0 || options.settledCents > options.amountCents) {
    throw new Error("Valores financeiros inválidos.");
  }
  const due = formatDate(parseDate(options.dueDate));
  const today = formatDate(parseDate(options.today));
  if (options.cancelled) return "cancelled";
  if (options.settledCents === options.amountCents) return "paid";
  if (options.settledCents > 0) return "partial";
  if (due < today) return "overdue";
  if (due === today) return "due_today";
  return "pending";
}
