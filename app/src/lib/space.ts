import type { FolderView, Overview, Role } from "../types";
import { behindComputers, namesList, namesWhy, others, type Behind } from "./team";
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

/** One honest sentence about the link: connection and folders, separately. */
export function linkSummary(o: Overview, role: Role = "personal", conflicts = 0): string {
  const other = others(o.devices.length, role);
  if (o.devices.length === 0) return "Nenhum outro computador pareado ainda.";
  const live = o.devices.filter((d) => d.connected && !d.paused);
  if (live.length === 0) {
    return o.devices.some((d) => d.lastSeen) ? `Esperando ${other} ficar online para continuar.` : `Esperando ${other} aprovar o pedido.`;
  }
  const moving = live.some((d) => d.inRate >= 1 || d.outRate >= 1);
  const paused = o.folders.filter((f) => f.health.kind === "paused").length;
  // A file with two versions is not "em dia", even when the folder itself is synced.
  if (conflicts > 0 && folderState(o.folders) !== "error") {
    return conflicts === 1 ? "Conectados. Um arquivo tem duas versões esperando sua escolha." : `Conectados. ${conflicts} arquivos têm duas versões esperando sua escolha.`;
  }
  switch (folderState(o.folders)) {
    case "none":
      return "Conectados. Falta escolher uma pasta para sincronizar.";
    case "error":
      return "Conectados, mas uma pasta parou com erro.";
    case "syncing":
      return moving ? "Conectados. Trocando arquivos agora." : "Conectados. Verificando e atualizando as pastas.";
    case "waiting":
      return "Conectados. Há pastas aguardando atualização.";
    case "paused":
      return "Conectados. As pastas estão pausadas.";
    case "upToDate":
      if (moving) return "Conectados. Trocando arquivos agora.";
      {
        const behind = behindComputers(o);
        if (behind.some((b) => b.why === "sending")) return "Conectados. Em dia aqui; enviando as últimas mudanças.";
        if (behind.length > 0) return `Conectados. Em dia aqui; ${notConfirmed(behind)[0]}`;
      }
      return paused > 0 ? `Conectados. As pastas ativas estão em dia (${paused} pausada${paused > 1 ? "s" : ""}).` : "Conectados e com as pastas em dia.";
  }
}

/** One sentence per reason a computer has not confirmed (none of them "sending"). */
function notConfirmed(behind: Behind[]): string[] {
  const out: string[] = [];
  const notAccepted = namesWhy(behind, "notAccepted");
  if (notAccepted.length > 0) {
    const one = notAccepted.length === 1;
    out.push(`${namesList(notAccepted)} ainda não ${one ? "aceitou" : "aceitaram"} a pasta: abra Pendências ${one ? "lá" : "em cada um"} para aceitá-la.`);
  }
  const offline = namesWhy(behind, "offline");
  if (offline.length > 0) {
    const one = offline.length === 1;
    out.push(`${namesList(offline)} ainda não ${one ? "confirmou" : "confirmaram"} o recebimento: a troca retoma quando ${one ? "ele estiver ligado, acordado e conectado" : "eles estiverem ligados, acordados e conectados"}.`);
  }
  const unknown = namesWhy(behind, "unknown");
  if (unknown.length > 0) {
    const one = unknown.length === 1;
    out.push(`Ainda não dá para saber se ${namesList(unknown)} já ${one ? "recebeu" : "receberam"}: ${one ? "ele não informou" : "eles não informaram"} o que tem.`);
  }
  return out;
}

/** Headline for the overview, from the real state of the space. */
/** `here` names this computer for local-only evidence ("neste Mac", "neste PC"). */
export function hero(o: Overview, conflicts: number, role: Role = "personal", here = "neste computador"): Hero {
  const other = others(o.devices.length, role);
  // A first request outranks the empty-state invitation, even with zero computers paired.
  if (o.devices.length === 0 && !(role !== "member" && o.pendingDevices.length > 0)) {
    if (role === "member") return { title: "Entre no escritório com o convite.", sub: "Cole o convite que a central enviou. Este computador passa a falar só com ela.", next: "paste-invite" };
    if (role === "hub") return { title: "Convide o primeiro computador do time.", sub: "Gere um convite, escolha as pastas que ele recebe e envie a quem vai usar o computador.", next: "invite" };
    return { title: "Vamos conectar seus computadores.", sub: "Siga os passos abaixo. Leva um minuto e você só faz uma vez." };
  }
  if (o.folders.some((f) => f.health.kind === "error")) {
    return { title: "Algo precisa de atenção.", sub: "Uma ou mais pastas pararam com erro. A mensagem na pasta diz o que corrigir.", next: "error" };
  }
  if (conflicts > 0) {
    const n = conflicts <= 5 ? NUM[conflicts] : String(conflicts);
    return {
      title: conflicts === 1 ? "Um arquivo precisa de você." : `${n} arquivos precisam de você.`,
      sub: "Foram alterados em mais de um computador. As duas versões foram guardadas: escolha qual manter.",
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
      sub: "A troca retoma sozinha quando os computadores estiverem ligados, acordados e conectados.",
    };
  }
  // Connected. Whether things are current is the folders' call, not the link's.
  switch (folderState(o.folders)) {
    case "none":
      return { title: "Conectados. Falta escolher uma pasta.", sub: "Adicione uma pasta para ela ficar igual nos computadores conectados.", next: "add" };
    case "syncing":
      return { title: "Sincronizando suas pastas.", sub: "Pode continuar usando os arquivos; a atualização segue em segundo plano.", next: "add" };
    case "waiting":
      return { title: "Conectados. Há pastas aguardando atualização.", sub: `Algumas pastas continuam quando ${other} ficar online.`, next: "add" };
    case "paused":
      return { title: "Suas pastas estão pausadas.", sub: "Nada muda até você retomar. Escolha qual pasta retomar.", next: "paused" };
    default: {
      // Current here; only claim "everywhere" when every computer confirmed it.
      const behind = behindComputers(o);
      const sending = behind.filter((b) => b.why === "sending");
      if (sending.length > 0) {
        return {
          title: role === "hub" ? "Atualizando os computadores do time." : `Enviando as mudanças para ${namesList(sending.map((b) => b.name))}.`,
          sub: `As pastas já estão em dia ${here}; os outros recebem em seguida.`,
          next: "add",
        };
      }
      if (behind.length > 0) {
        const offline = behind.some((b) => b.why === "offline");
        return {
          title: role === "hub" && offline ? `Em dia ${here}. Parte do time está offline.` : `Em dia ${here}.`,
          // Offline or unknown means "not confirmed", never "received".
          sub: notConfirmed(behind).join(" "),
          next: "add",
        };
      }
      return role === "hub"
        ? { title: "O escritório está em dia.", sub: "As pastas estão atualizadas nos computadores conectados.", next: "add" }
        : { title: "Tudo em dia.", sub: "Suas pastas estão iguais nos computadores conectados.", next: "add" };
    }
  }
}

export interface Totals {
  folders: number;
  bytes: number;
  down: number;
  up: number;
  /** Name of the peer sending the most right now ("" when idle). */
  downFrom: string;
  upTo: string;
}

export function totals(o: Overview): Totals {
  const live = o.devices.filter((d) => d.connected && !d.paused);
  const top = (k: "inRate" | "outRate") => {
    const d = [...live].sort((a, b) => b[k] - a[k])[0];
    return d && d[k] >= 1 ? d.name || d.id.split("-")[0] : "";
  };
  return {
    folders: o.folders.length,
    bytes: o.folders.reduce((n, f) => n + f.globalBytes, 0),
    down: live.reduce((n, d) => n + d.inRate, 0),
    up: live.reduce((n, d) => n + d.outRate, 0),
    downFrom: top("inRate"),
    upTo: top("outRate"),
  };
}

export interface Transfer {
  folder: FolderView;
  percent: number;
  rate: number;
  /** Rough seconds left at the current rate; null when idle. */
  etaSeconds: number | null;
}

/** The syncing folder with the most left to fetch (real data, no file names). */
export function activeTransfer(o: Overview): Transfer | null {
  const syncing = o.folders.filter((f) => f.health.kind === "syncing");
  if (syncing.length === 0) return null;
  const f = [...syncing].sort((a, b) => b.needBytes - a.needBytes)[0];
  const rate = o.devices.filter((d) => d.connected).reduce((n, d) => n + d.inRate, 0);
  return {
    folder: f,
    percent: f.health.kind === "syncing" ? f.health.percent : 0,
    rate,
    etaSeconds: rate >= 1 ? Math.ceil(f.needBytes / rate) : null,
  };
}

export type FolderTab = "all" | "syncing" | "upToDate";

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export function filterFolders(list: FolderView[], tab: FolderTab, query: string): FolderView[] {
  const q = fold(query.trim());
  return list.filter((f) => {
    const k = f.health.kind;
    if (tab === "syncing" && k !== "syncing" && k !== "scanning") return false;
    if (tab === "upToDate" && k !== "upToDate") return false;
    return !q || fold(f.label).includes(q) || fold(f.path).includes(q);
  });
}

export function displayName(user: string): string {
  const parts = user.split(/[._\-\s]+/).filter(Boolean);
  if (parts.length === 0) return "Você";
  return parts.map((p) => p[0].toUpperCase() + p.slice(1)).join(" ");
}

export function initial(user: string): string {
  return user.trim() ? user.trim()[0].toUpperCase() : "?";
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
