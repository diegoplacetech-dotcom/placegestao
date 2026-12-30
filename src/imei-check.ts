export type ImeiCheckStatus = "" | "clear" | "blocked" | "unavailable" | "not_checked";

export const imeiCheckLabels: Record<Exclude<ImeiCheckStatus, "">, string> = {
  clear: "Sem impedimento informado pelo site",
  blocked: "Com impedimento informado pelo site",
  unavailable: "Consulta indisponível",
  not_checked: "Não consultado",
};

export function imeiForConsulta(imei: string): string | null {
  const value = imei.trim();
  return /^\d{14,15}$/.test(value) ? value.slice(0, 14) : null;
}

export function imeiCheckError(deviceType: string, imei: string, status: ImeiCheckStatus, acknowledged: boolean): string {
  if (deviceType !== "Celular" || !imei.trim()) return "";
  if (!status) return "Informe o resultado da consulta manual do IMEI ou selecione que não foi consultado.";
  if ((status === "clear" || status === "blocked") && !imeiForConsulta(imei)) {
    return "Para registrar uma consulta, informe um IMEI com 14 ou 15 dígitos.";
  }
  if (status !== "clear" && !acknowledged) {
    return "Confirme que deseja continuar com o resultado informado para o IMEI.";
  }
  return "";
}

export function imeiCheckNotes(deviceType: string, imei: string, status: ImeiCheckStatus, notes: string): string {
  if (deviceType !== "Celular" || !imei.trim() || !status) return notes;
  const record = `Consulta de IMEI: ${imeiCheckLabels[status]}. Resultado informado manualmente pela equipe na abertura da OS; não verificado automaticamente.`;
  return [notes.trim(), record].filter(Boolean).join("\n\n");
}
