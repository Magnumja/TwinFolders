import { receivedPercent } from "./health";
import type { DeviceView, FolderView, Overview, PeerProgress, Role } from "../types";
import { shortId } from "./format";

export const ROLE_LABEL: Record<Role, { title: string; text: string }> = {
  personal: { title: "Uso pessoal", text: "Seus próprios computadores, por exemplo o Mac e o PC de casa." },
  hub: { title: "Central do escritório", text: "Este computador acompanha e organiza os computadores do time." },
  member: { title: "Computador do time", text: "Este computador participa do espaço da central e só fala com ela." },
};

/** "o outro computador" with one peer, "os outros computadores" with more. */
export function others(n: number, role: Role): string {
  if (role === "hub") return n === 1 ? "o computador do time" : "os computadores do time";
  if (role === "member") return "a central";
  return n > 1 ? "os outros computadores" : "o outro computador";
}

export function deviceName(d: DeviceView | undefined, id: string): string {
  return d?.name || shortId(id);
}

/** Folders shared with each paired computer, by device ID. */
export function foldersByDevice(o: Overview): Map<string, FolderView[]> {
  const m = new Map<string, FolderView[]>(o.devices.map((d) => [d.id, []]));
  for (const f of o.folders) for (const p of f.peers) m.get(p.deviceId)?.push(f);
  return m;
}

/** From here on, an offline computer is a warning, not a normal wait (same limit as alerts.rs). */
export const SILENT_DAYS = 3;

/** Whole days without contact; 0 while connected, seen in the last day or never seen. */
export function silentDays(d: DeviceView, now = Date.now()): number {
  if (d.connected || !d.lastSeen) return 0;
  return Math.max(0, Math.floor((now - Date.parse(d.lastSeen)) / 86_400_000)) || 0;
}

/** A computer that is on but receives nothing until someone goes there. */
export function stuckText(p: PeerProgress): { short: string; detail: string } | null {
  if (!p.connected || !p.accepted) return null;
  if (p.paused) return { short: "Pausada lá", detail: "A pasta foi pausada nesse computador. Retome nele." };
  if (!p.stalled) return null;
  return {
    short: p.completion === null ? "Parou de avançar" : `Parou em ${Math.floor(p.completion)}%`,
    detail: "Pode ser disco cheio ou arquivo aberto. Abra o TwinFolders nesse computador para ver o motivo.",
  };
}

/**
 * Why a computer has not confirmed the latest version of a folder, the most
 * serious first: stuck or paused there (someone has to go there), offline (a
 * normal wait), has not accepted the folder yet, unknown (Syncthing gave no
 * answer: never treated as received), or receiving now.
 */
const WHY = ["stalled", "paused", "offline", "notAccepted", "unknown", "sending"] as const;
export type BehindWhy = (typeof WHY)[number];
export interface Behind {
  name: string;
  why: BehindWhy;
}

function behindOf(p: PeerProgress): Behind | null {
  const name = p.name || shortId(p.deviceId);
  if (!p.connected) return { name, why: "offline" };
  if (!p.accepted) return { name, why: "notAccepted" };
  if (p.paused) return { name, why: "paused" };
  if (p.stalled) return { name, why: "stalled" };
  if (p.completion === null) return { name, why: "unknown" };
  return p.completion < 100 ? { name, why: "sending" } : null;
}

/**
 * Who a folder has really reached. Being up to date *here* says nothing
 * about the others: a computer counts as current only while connected and at
 * 100%. Offline ones are "not confirmed", never assumed current.
 */
export function folderReach(f: FolderView): { total: number; behind: Behind[] } {
  const behind = f.peers.map(behindOf).filter((b): b is Behind => b !== null);
  return { total: f.peers.length, behind };
}

/** Computers missing something in any active (non-paused) folder, once each, with the most serious reason. */
export function behindComputers(o: Overview): Behind[] {
  const m = new Map<string, Behind>();
  for (const f of o.folders) {
    if (f.health.kind === "paused") continue;
    for (const p of f.peers) {
      const b = behindOf(p);
      const had = m.get(p.deviceId);
      if (b && (!had || WHY.indexOf(b.why) < WHY.indexOf(had.why))) m.set(p.deviceId, b);
    }
  }
  return [...m.values()];
}

/** "PC-Recepcao", "A e B", "A, B e mais 2". */
export function namesList(names: string[]): string {
  if (names.length <= 2) return names.join(" e ");
  return `${names.slice(0, 2).join(", ")} e mais ${names.length - 2}`;
}

/** The names in `behind` with one reason. */
export function namesWhy(behind: Behind[], why: BehindWhy): string[] {
  return behind.filter((b) => b.why === why).map((b) => b.name);
}

/**
 * The reach line under a folder that is up to date here but not everywhere.
 * Sending says it all; otherwise every reason is named, the step someone can
 * take (accepting) first, so an unknown answer never hides behind an offline one.
 */
export function reachText(behind: Behind[]): string {
  const sending = namesWhy(behind, "sending");
  if (sending.length > 0) return `Enviando para ${namesList(sending)}`;
  const parts: string[] = [];
  const notAccepted = namesWhy(behind, "notAccepted");
  if (notAccepted.length > 0) parts.push(`${namesList(notAccepted)} ainda não ${notAccepted.length === 1 ? "aceitou" : "aceitaram"} a pasta`);
  const paused = namesWhy(behind, "paused");
  if (paused.length > 0) parts.push(`Pausada em ${namesList(paused)}`);
  const stalled = namesWhy(behind, "stalled");
  if (stalled.length > 0) parts.push(`Parou de avançar em ${namesList(stalled)}`);
  const offline = namesWhy(behind, "offline");
  if (offline.length > 0) parts.push(`Sem confirmação de ${namesList(offline)} (${offline.length === 1 ? "desligado" : "desligados"} ou sem rede)`);
  const unknown = namesWhy(behind, "unknown");
  if (unknown.length > 0) parts.push(`Não sabemos se ${namesList(unknown)} já ${unknown.length === 1 ? "recebeu" : "receberam"}`);
  return parts.join(" · ");
}

/** Names of the computers a folder goes to, for the folder row. */
export function sharedWith(f: FolderView, devices: DeviceView[]): string {
  const names = f.peers.map((p) => deviceName(devices.find((d) => d.id === p.deviceId), p.deviceId));
  if (names.length === 0) return "Só neste computador";
  if (names.length <= 2) return `Com ${names.join(" e ")}`;
  return `Com ${names.slice(0, 2).join(", ")} e mais ${names.length - 2}`;
}

/** One line about the whole group of computers. */
export function teamLine(devices: DeviceView[]): string {
  const n = devices.length;
  const on = devices.filter((d) => d.connected && !d.paused).length;
  if (n === 0) return "Nenhum computador conectado ainda.";
  if (on === n) return n === 1 ? "Conectado agora." : `Os ${n} estão conectados agora.`;
  if (on === 0) return n === 1 ? "Desligado ou sem rede agora." : `Nenhum dos ${n} está conectado agora.`;
  return `${on} de ${n} conectados agora.`;
}

/** The selection sent when sharing: at least one paired computer, no duplicates. */
export function validSelection(selected: string[], devices: DeviceView[]): boolean {
  return selected.length > 0 && new Set(selected).size === selected.length && selected.every((id) => devices.some((d) => d.id === id));
}

export type PeerTone = "ok" | "busy" | "wait" | "muted";
/** One computer's answer to "does it have the latest version of this folder?" */
export interface PeerStatus {
  name: string;
  tone: PeerTone;
  /** Short state, e.g. "Tem a versão mais recente". */
  title: string;
  /** What it means or what to do. */
  detail: string;
  /** True only when it confirmed the latest version (connected and at 100%). */
  current: boolean;
}

/**
 * Per-computer state of a folder, from the same evidence as folderReach:
 * only a connected computer at 100% is current; offline and unknown are said
 * as such, with the last thing known about them.
 */
export function peerStatus(p: PeerProgress, device: DeviceView | undefined, seen: (iso: string) => string): PeerStatus {
  const name = p.name || deviceName(device, p.deviceId);
  if (!p.connected) {
    const last = device?.lastSeen ? `Visto ${seen(device.lastSeen)}. ` : "";
    const had = p.completion !== null && p.completion < 100 ? `Da última vez, tinha ${Math.floor(p.completion)}%. ` : "";
    return { name, tone: "wait", title: "Sem confirmação (desligado ou sem rede)", detail: `${last}${had}A troca retoma quando ele estiver ligado, acordado e conectado.`, current: false };
  }
  if (!p.accepted) return { name, tone: "wait", title: "Ainda não aceitou a pasta", detail: "Abra Pendências nesse computador para aceitá-la.", current: false };
  const stuck = stuckText(p);
  if (stuck) return { name, tone: "wait", title: stuck.short, detail: stuck.detail, current: false };
  if (p.completion === null) return { name, tone: "muted", title: "Sem informação", detail: "Ele está conectado, mas ainda não informou o que tem. Confira de novo em instantes.", current: false };
  if (p.completion < 100) return { name, tone: "busy", title: `Recebendo: ${Math.floor(p.completion)}%`, detail: "Espere chegar a 100% antes de abrir os arquivos lá.", current: false };
  return { name, tone: "ok", title: "Tem a versão mais recente", detail: "Pode abrir e continuar lá.", current: true };
}

/** One computer's cell in the folder table: the same evidence as peerStatus, in two words. */
export interface PeerCell {
  kind: "ok" | "busy" | "off" | "wait" | "unknown" | "paused" | "none";
  text: string;
  percent?: number;
}

export function peerCell(f: FolderView, deviceId: string): PeerCell {
  const p = f.peers.find((x) => x.deviceId === deviceId);
  if (!p) return { kind: "none", text: "Não recebe" };
  // Paused here: nothing is exchanged, so the last numbers say nothing about now.
  if (f.health.kind === "paused") return { kind: "paused", text: "Pausada" };
  if (!p.connected) return { kind: "off", text: "Sem confirmação" };
  if (!p.accepted) return { kind: "wait", text: "Falta aceitar" };
  const stuck = stuckText(p);
  if (stuck) return { kind: p.paused ? "paused" : "wait", text: stuck.short };
  if (p.completion === null) return { kind: "unknown", text: "Sem resposta" };
  if (p.completion < 100) return { kind: "busy", text: `Recebendo ${Math.floor(p.completion)}%`, percent: p.completion };
  return { kind: "ok", text: "Em dia" };
}

/** The one-line answer at the top of the folder's reach panel. */
export function reachAnswer(statuses: PeerStatus[]): string {
  if (statuses.length === 0) return "Esta pasta ainda não é compartilhada com outro computador.";
  const current = statuses.filter((s) => s.current).map((s) => s.name);
  const not = statuses.filter((s) => !s.current).map((s) => s.name);
  if (not.length === 0) return statuses.length === 1 ? `Pode continuar em ${current[0]}.` : "Pode continuar em qualquer um deles.";
  if (current.length === 0) return `Ainda não dá para continuar em ${namesList(not)}.`;
  return `Pode continuar em ${namesList(current)}; em ${namesList(not)}, ainda não.`;
}

/** A folder that just finished arriving on some computers. */
export interface Arrival {
  folderId: string;
  label: string;
  names: string[];
}

/**
 * Between two snapshots: computers that now have the latest version of a
 * folder (connected, accepted, 100%) after a known number below 100. Unknown
 * before, or the first snapshot, never counts: only a change seen happening.
 */
export function arrivals(prev: FolderView[], next: FolderView[]): Arrival[] {
  const before = new Map(prev.map((f) => [f.id, new Map(f.peers.map((p) => [p.deviceId, p.completion]))]));
  const out: Arrival[] = [];
  for (const f of next) {
    const was = before.get(f.id);
    if (!was || f.health.kind === "paused") continue;
    const names = f.peers
      .filter((p) => p.connected && p.accepted && p.completion === 100)
      .filter((p) => {
        const c = was.get(p.deviceId);
        return typeof c === "number" && c < 100;
      })
      .map((p) => p.name || shortId(p.deviceId));
    if (names.length) out.push({ folderId: f.id, label: f.label, names });
  }
  return out;
}

/** "“Contratos” chegou em PC-de-Casa: pode continuar lá." */
export function arrivalText(a: Arrival): string {
  return `“${a.label}” chegou em ${namesList(a.names)}: pode continuar ${a.names.length === 1 ? "lá" : "neles"}.`;
}

/**
 * This computer's own side of a folder. `health` describes the whole folder:
 * "waitingForPeer" means this side is complete, and "syncing" also covers a
 * peer that is still receiving, so neither can be shown as this computer's state.
 */
export function hereCell(f: FolderView): { kind: "ok" | "busy" | "paused" | "error"; text: string; percent?: number; sending?: boolean } {
  switch (f.health.kind) {
    case "paused":
      return { kind: "paused", text: "Pausada" };
    case "error":
      return { kind: "error", text: f.health.files > 0 ? "Com falhas" : "Parou com erro" };
    case "scanning":
      return { kind: "busy", text: "Verificando", percent: 30 };
    case "syncing": {
      if (f.needBytes > 0) {
        const percent = receivedPercent(f);
        return { kind: "busy", text: `Recebendo ${percent}%`, percent };
      }
      // Nothing to receive: either a peer is behind, or small local changes (such as deletions) are being applied.
      const sending = f.peers.some((p) => p.connected && !stuckText(p) && p.completion !== null && p.completion < 100);
      return sending ? { kind: "ok", text: "Em dia", sending } : { kind: "busy", text: "Atualizando", percent: 30 };
    }
    default:
      return { kind: "ok", text: "Em dia" };
  }
}
