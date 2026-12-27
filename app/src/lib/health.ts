import { errorLine } from "./problem";
import type { FolderHealth, FolderView, Overview } from "../types";

export type Tone = "ok" | "busy" | "wait" | "error" | "muted";

export interface HealthText {
  label: string;
  tone: Tone;
  detail?: string;
}

const pct = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });

export function describeHealth(h: FolderHealth): HealthText {
  switch (h.kind) {
    case "upToDate":
      return { label: "Sincronizado", tone: "ok" };
    case "syncing":
      return { label: `Sincronizando ${pct.format(h.percent)}%`, tone: "busy" };
    case "waitingForPeer":
      return { label: "Aguardando outro computador", tone: "wait" };
    case "scanning":
      return { label: "Verificando arquivos", tone: "busy" };
    case "paused":
      return { label: "Pausado", tone: "muted" };
    case "error":
      return { label: "Erro", tone: "error", detail: errorLine(h) };
  }
}

/** One-line summary for the header: errors > syncing > waiting > ok. */
export function overallStatus(o: Overview, conflicts = 0): HealthText {
  if (o.folders.length === 0) {
    return { label: "Nenhuma pasta sincronizada ainda", tone: "muted" };
  }
  const kinds = o.folders.map((f) => f.health.kind);
  const errors = kinds.filter((k) => k === "error").length;
  if (errors > 0) {
    return { label: `Atenção: ${errors} ${errors === 1 ? "pasta" : "pastas"} com erro`, tone: "error" };
  }
  if (conflicts > 0) {
    return { label: `${conflicts} ${conflicts === 1 ? "conflito" : "conflitos"} para resolver`, tone: "wait" };
  }
  if (kinds.some((k) => k === "syncing" || k === "scanning")) return { label: "Sincronizando…", tone: "busy" };
  if (kinds.includes("waitingForPeer")) return { label: "Aguardando outro computador", tone: "wait" };
  if (kinds.every((k) => k === "paused")) return { label: "Tudo pausado", tone: "muted" };
  return { label: "Tudo sincronizado", tone: "ok" };
}

/** How much of the folder is already on this computer; never 100% while something is missing. */
export function receivedPercent(f: FolderView): number {
  if (f.needBytes <= 0) return 100;
  return f.globalBytes > 0 ? Math.max(0, Math.min(99, Math.floor((1 - f.needBytes / f.globalBytes) * 100))) : 0;
}
