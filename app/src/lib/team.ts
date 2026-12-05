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

/**
 * Why a computer has not confirmed the latest version of a folder:
 * receiving now, offline (a normal wait), has not accepted the folder yet, or
 * unknown (Syncthing gave no answer: never treated as received).
 */
export type BehindWhy = "sending" | "offline" | "notAccepted" | "unknown";
export interface Behind {
  name: string;
  why: BehindWhy;
}

function behindOf(p: PeerProgress): Behind | null {
  const name = p.name || shortId(p.deviceId);
  if (!p.connected) return { name, why: "offline" };
  if (!p.accepted) return { name, why: "notAccepted" };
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

/** Computers missing something in any active (non-paused) folder, once each. */
export function behindComputers(o: Overview): Behind[] {
  const m = new Map<string, Behind>();
  for (const f of o.folders) {
    if (f.health.kind === "paused") continue;
    for (const p of f.peers) {
      const b = behindOf(p);
      if (b) m.set(p.deviceId, b);
    }
  }
  return [...m.values()];
}

/** "PC-Recepcao", "A e B", "A, B e mais 2". */
export function namesList(names: string[]): string {
  if (names.length <= 2) return names.join(" e ");
  return `${names.slice(0, 2).join(", ")} e mais ${names.length - 2}`;
}

/** The reach line under a folder that is up to date here but not everywhere. */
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
