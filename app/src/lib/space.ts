import { receivedPercent } from "./health";
import { errorLine } from "./problem";
import type { DeviceView, FolderView, Overview, PeerProgress, Role } from "../types";
import { behindComputers, deviceName, hereCell, namesList, namesWhy, others, silentDays, stuckText } from "./team";
import { parseInviteTag } from "./invite";

/** The one step the overview offers for the current state (decided together with the headline). */
export type NextStep = "invite" | "paste-invite" | "error" | "conflict" | "conflicts" | "request" | "folder-offer" | "paused" | "add";

export interface Hero {
  title: string;
  sub: string;
  next?: NextStep;
}

const NUM = ["", "Um", "Dois", "Três", "Quatro", "Cinco"];

/**
 * What the folders say, most important first. Being connected proves only
 * that the computers can talk; this is what says whether files are current.
 */
export type FolderState = "none" | "error" | "syncing" | "waiting" | "paused" | "upToDate";

export function folderState(folders: FolderView[]): FolderState {
  if (folders.length === 0) return "none";
  const k = folders.map((f) => f.health.kind);
  if (k.includes("error")) return "error";
  if (k.some((x) => x === "syncing" || x === "scanning")) return "syncing";
  if (k.includes("waitingForPeer")) return "waiting";
  if (k.every((x) => x === "paused")) return "paused";
  return "upToDate";
}

/** "a pasta “Contratos”" / "3 pastas": what is still to be accepted elsewhere. */
function waitingAcceptance(folders: FolderView[]): string {
  const f = folders.filter((x) => x.health.kind !== "paused" && x.peers.some((p) => p.connected && !p.accepted));
  return f.length === 1 ? `a pasta “${f[0].label}”` : `${f.length} pastas`;
}

/** "A", "A e B", "A, B e C": here every name matters. */
const allNames = (names: string[]) => (names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} e ${names[names.length - 1]}`);

/** Who is out of reach, since when if over a day, and what brings them back. */
function offlineText(off: DeviceView[], now: number): string {
  const name = (d: DeviceView) => deviceName(d, d.id);
  const days = (d: DeviceView) => silentDays(d, now);
  const long = off.filter((d) => days(d) >= 1).sort((a, b) => days(b) - days(a));
  const short = off.filter((d) => d.lastSeen && days(d) < 1).map(name);
  const never = off.filter((d) => !d.lastSeen).map(name);
  const parts: string[] = [];
  if (long.length > 0) parts.push(allNames(long.map((d) => `${name(d)} está sem contato há ${days(d) === 1 ? "1 dia" : `${days(d)} dias`}`)));
  if (short.length > 0) parts.push(`${allNames(short)} ${short.length === 1 ? "está desligado" : "estão desligados"} ou sem rede`);
  if (never.length > 0) parts.push(`${allNames(never)} ainda não se ${never.length === 1 ? "conectou" : "conectaram"}`);
  return `${parts.join(". ")}. A troca retoma quando ${off.length === 1 ? "ele estiver ligado, acordado e conectado" : "eles estiverem ligados, acordados e conectados"}.`;
}

/** Folders and computers where some copy is in this state. */
function where(o: Overview, is: (p: PeerProgress) => boolean) {
  const folders = o.folders.filter((f) => f.health.kind !== "paused" && f.peers.some(is));
  const ids = new Set(folders.flatMap((f) => f.peers.filter(is).map((p) => p.deviceId)));
  const names = [...ids].map((id) => deviceName(o.devices.find((d) => d.id === id), id));
  return { names, labels: folders.length <= 2 ? allNames(folders.map((f) => `“${f.label}”`)) : `${folders.length} pastas`, one: folders.length === 1 };
}

const isPaused = (p: PeerProgress) => !!stuckText(p) && p.paused;
const isStalled = (p: PeerProgress) => !!stuckText(p) && !p.paused;

/** One sentence per reason a computer has not confirmed (none of them "sending"). */
function notConfirmed(o: Overview, now: number): string[] {
  const { folders } = o;
  const behind = behindComputers(o);
  const out: string[] = [];
  const stalled = where(o, isStalled);
  if (stalled.names.length > 0) {
    out.push(`${stalled.labels} ${stalled.one ? "parou" : "pararam"} de avançar em ${allNames(stalled.names)}. Pode ser disco cheio ou arquivo aberto: abra o TwinFolders lá para ver o motivo.`);
  }
  const paused = where(o, isPaused);
  if (paused.names.length > 0) out.push(`${paused.labels} ${paused.one ? "está pausada" : "estão pausadas"} em ${allNames(paused.names)}: retome lá.`);
  const notAccepted = namesWhy(behind, "notAccepted");
  if (notAccepted.length > 0) {
    const one = notAccepted.length === 1;
    out.push(`${namesList(notAccepted)} ainda não ${one ? "aceitou" : "aceitaram"} ${waitingAcceptance(folders)}: abra Pendências ${one ? "lá" : "em cada um"} para aceitar.`);
  }
  // Offline means "not confirmed", never "received".
  const off = o.devices.filter((d) => !d.connected && folders.some((f) => f.health.kind !== "paused" && f.peers.some((p) => p.deviceId === d.id)));
  if (off.length > 0) out.push(offlineText(off, now));
  const unknown = namesWhy(behind, "unknown");
  if (unknown.length > 0) {
    const one = unknown.length === 1;
    out.push(`Ainda não dá para saber se ${namesList(unknown)} já ${one ? "recebeu" : "receberam"}: ${one ? "ele não informou" : "eles não informaram"} o que tem.`);
  }
  return out;
}

/** Headline for the overview, from the real state of the space. */
/** `here` names this computer for local-only evidence ("neste Mac", "neste PC"). */
export function hero(o: Overview, conflicts: number, role: Role = "personal", here = "neste computador", now = Date.now()): Hero {
  const other = others(o.devices.length, role);
  // A first request outranks the empty-state invitation, even with zero computers paired.
  if (o.devices.length === 0 && !(role !== "member" && o.pendingDevices.length > 0)) {
    if (role === "member") return { title: "Entre no escritório com o convite.", sub: "Cole o convite que a central enviou. Este computador passa a falar só com ela.", next: "paste-invite" };
    if (role === "hub") return { title: "Convide o primeiro computador do time.", sub: "Gere um convite, escolha as pastas que ele recebe e envie a quem vai usar o computador.", next: "invite" };
    return { title: "Vamos conectar seus computadores.", sub: "Siga os passos abaixo. Leva um minuto e você só faz uma vez." };
  }
  const broken = o.folders.filter((f) => f.health.kind === "error");
  if (broken.length > 0) {
    const h = broken[0].health;
    if (broken.length === 1 && h.kind === "error") {
      return {
        title: `“${broken[0].label}” precisa de atenção.`,
        sub: `${errorLine(h)}. ${h.files > 0 ? "O resto da pasta continua sincronizando." : "Ela parou de sincronizar até isso ser corrigido."}`,
        next: "error",
      };
    }
    return { title: `${broken.length} pastas precisam de atenção.`, sub: `${namesList(broken.map((f) => `“${f.label}”`))}. Abra cada uma para ver o que houve.`, next: "error" };
  }
  if (conflicts > 0) {
    const n = conflicts <= 5 ? NUM[conflicts] : String(conflicts);
    return {
      title: conflicts === 1 ? "Um arquivo precisa de você." : `${n} arquivos precisam de você.`,
      sub: `${conflicts === 1 ? "Ele foi alterado" : "Eles foram alterados"} em mais de um computador. As duas versões foram guardadas: escolha qual manter.`,
      next: conflicts === 1 ? "conflict" : "conflicts",
    };
  }
  // A decision waiting on the person outranks every routine status.
  const devReq = role === "member" ? 0 : o.pendingDevices.length; // only the central approves computers
  const pend = devReq + o.pendingFolders.length;
  if (pend > 0) {
    const parts: string[] = [];
    // Name the computer when there is one: that is who the person is about to approve.
    if (devReq) parts.push(devReq === 1 ? `${parseInviteTag(o.pendingDevices[0].name).name || "um computador"} pediu para entrar` : `${devReq} computadores pediram para entrar`);
    if (o.pendingFolders.length) parts.push(o.pendingFolders.length === 1 ? "uma pasta foi oferecida" : `${o.pendingFolders.length} pastas foram oferecidas`);
    const what = parts.join(" e ");
    return {
      title: pend === 1 ? "Um pedido espera a sua decisão." : `${pend <= 5 ? NUM[pend] : pend} pedidos esperam a sua decisão.`,
      sub: `${what.charAt(0).toUpperCase()}${what.slice(1)}. Nada é aceito sem a sua escolha.`,
      next: devReq ? "request" : "folder-offer",
    };
  }
  if (!o.devices.some((d) => d.connected || d.lastSeen)) {
    // The next move belongs to someone else: say who, offer nothing to redo.
    if (role === "member") {
      return { title: "Esperando a central aprovar este computador.", sub: "O pedido já foi enviado. Se demorar, avise quem cuida da central do escritório." };
    }
    return {
      title: o.devices.length > 1 ? "Falta aprovar nos outros computadores." : "Falta aprovar no outro computador.",
      sub: "Abra o TwinFolders lá e aprove o pedido em Pendências. Esta tela muda sozinha quando eles se conectarem.",
    };
  }
  if (!o.devices.some((d) => d.connected && !d.paused)) {
    return {
      title: `Seu espaço espera ${other}.`,
      sub: offlineText(o.devices.filter((d) => !d.connected || d.paused), now),
    };
  }
  // Connected. Whether things are current is the folders' call, not the link's.
  const state = folderState(o.folders);
  if (state === "none") return { title: "Conectados. Falta escolher uma pasta.", sub: "Adicione uma pasta para ela ficar igual nos computadores conectados.", next: "add" };
  if (state === "paused") return { title: "Suas pastas estão pausadas.", sub: "Nada é enviado nem recebido até você retomar.", next: "paused" };
  // Whatever else is going on, a computer that is not getting the files is named.
  const issues = notConfirmed(o, now);
  const say = (...first: string[]) => [...first, ...issues].join(" ");
  const sending = namesWhy(behindComputers(o), "sending");
  // The core calls a folder "syncing" also when only the others are receiving.
  const busyHere = o.folders.some((f) => f.health.kind === "scanning" || (f.health.kind === "syncing" && !hereCell(f).sending));
  if (busyHere || (state === "syncing" && sending.length === 0)) {
    return { title: "Sincronizando suas pastas.", sub: say("Pode continuar usando os arquivos; a atualização segue em segundo plano."), next: "add" };
  }
  if (sending.length > 0) {
    return {
      title: role === "hub" ? "Atualizando os computadores do time." : `Enviando as mudanças para ${namesList(sending)}.`,
      sub: say(`As pastas já estão em dia ${here}; os outros recebem em seguida.`),
      next: "add",
    };
  }
  // Current here; only claim "everywhere" when every computer confirmed it.
  if (issues.length > 0 || state === "waiting") {
    const stuck = where(o, (p) => !!stuckText(p)).names;
    const offline = namesWhy(behindComputers(o), "offline").length > 0;
    const rest = stuck.length > 0 ? ` ${namesList(stuck)} ${stuck.length === 1 ? "parou" : "pararam"} de receber.` : role === "hub" && offline ? " Parte do time está offline." : "";
    return { title: `Em dia ${here}.${rest}`, sub: say() || "Falta a confirmação dos outros computadores.", next: "add" };
  }
  return role === "hub"
    ? { title: "O escritório está em dia.", sub: "As pastas estão atualizadas nos computadores conectados.", next: "add" }
    : { title: "Tudo em dia.", sub: "Suas pastas estão iguais nos computadores conectados.", next: "add" };
}

export interface Transfer {
  folder: FolderView;
  percent: number;
  rate: number;
  /** Rough seconds left at the current rate; null when idle. */
  etaSeconds: number | null;
}

/** The folder with the most left to receive here; null when this computer is only sending. */
export function activeTransfer(o: Overview): Transfer | null {
  const syncing = o.folders.filter((f) => f.health.kind === "syncing" && f.needBytes > 0);
  if (syncing.length === 0) return null;
  const f = [...syncing].sort((a, b) => b.needBytes - a.needBytes)[0];
  const rate = o.devices.filter((d) => d.connected).reduce((n, d) => n + d.inRate, 0);
  return {
    folder: f,
    percent: receivedPercent(f),
    rate,
    etaSeconds: rate >= 1 ? Math.ceil(f.needBytes / rate) : null,
  };
}

export type FolderTab = "all" | "syncing" | "upToDate";

/** For searching: no accents, no case. */
export const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export function filterFolders(list: FolderView[], tab: FolderTab, query: string): FolderView[] {
  const q = fold(query.trim());
  return list.filter((f) => {
    const k = f.health.kind;
    if (tab === "syncing" && k !== "syncing" && k !== "scanning") return false;
    if (tab === "upToDate" && k !== "upToDate") return false;
    return !q || fold(f.label).includes(q) || fold(f.path).includes(q);
  });
}

export function osLabel(os: string): string {
  return os === "macos" ? "macOS" : os === "windows" ? "Windows" : os ? os[0].toUpperCase() + os.slice(1) : "";
}

export function formatEta(s: number | null): string {
  if (s === null) return "";
  if (s < 60) return `~${s} s restantes`;
  if (s < 3600) return `~${Math.round(s / 60)} min restantes`;
  return `~${Math.round(s / 3600)} h restantes`;
}

/** Human name for how a peer is reached, from its connection address. */
export function connectionKind(address: string): string {
  const host = address.replace(/^[a-z]+:\/\//, "").replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
  if (!host) return "";
  if (host.toLowerCase().startsWith("fd7a:115c:a1e0")) return "Tailscale"; // Tailscale IPv6 ULA
  const p = host.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n))) return "Internet";
  const [a, b] = p;
  if (a === 127) return "Este computador";
  if (a === 100 && b >= 64 && b <= 127) return "Tailscale"; // CGNAT range used by Tailscale
  if (a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254)) return "Rede local";
  return "Internet";
}

/** "4 pastas, 24,3 GB no total" — context for the folder table. */
export function folderSummary(count: number, bytes: string): string {
  if (count === 0) return "Nenhuma pasta ainda";
  return `${count} ${count === 1 ? "pasta" : "pastas"}, ${bytes} no total`;
}

/** Packet travel time on the connection beam: faster when more flows. */
export function beamSeconds(rate: number): number {
  const r = Math.max(rate, 1);
  return Math.round(Math.min(3.2, Math.max(0.8, 3.6 - Math.log10(r) * 0.4)) * 100) / 100;
}

/** macOS reports the computer as "Nome.local"; the suffix means nothing to people. */
const plainName = (name: string) => name.replace(/\.local$/i, "");

export function withPlainNames(o: Overview): Overview {
  return {
    ...o,
    myName: plainName(o.myName),
    devices: o.devices.map((d) => ({ ...d, name: plainName(d.name) })),
    folders: o.folders.map((f) => ({ ...f, peers: f.peers.map((p) => ({ ...p, name: plainName(p.name) })) })),
  };
}
