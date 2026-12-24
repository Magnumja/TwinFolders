// Development-only sample data, so the real UI can be looked at in a plain
// browser (no Tauri backend). main.tsx loads this module only when
// import.meta.env.DEV is true AND the URL has ?demo=, so production builds
// never include it. Names and files are fictional.
//
//   ?demo=personal|hub|member  &state=ok|syncing|waiting|paused|offline|error|conflict|pending|empty|joining|first (no computers yet)|first-request (no computers, one request arriving)|unknown (no answer about a folder)|not-accepted (folder not accepted yet)|setup (Syncthing missing)|down (Syncthing not answering)|arriving (a folder finishes arriving after ~6 s)
import { mockIPC } from "@tauri-apps/api/mocks";
import type { ActivityEntry, FolderConflicts, FolderView, Overview, Role } from "../types";

const id = (p: string) => `${p}-AAAAAAA-BBBBBBB-CCCCCCC-DDDDDDD-EEEEEEE-FFFFFFF-GGGGGGG`;

export function installDemo(search: string) {
  const q = new URLSearchParams(search);
  const role = (["personal", "hub", "member"].includes(q.get("demo") ?? "") ? q.get("demo") : "personal") as Role;
  const state = q.get("state") ?? "ok";
  const now = Date.now();
  const ago = (min: number) => new Date(now - min * 60_000).toISOString();

  const peers =
    role === "hub"
      ? [
          { p: "NOTEBRU", name: "Notebook-Bruno" },
          { p: "NOTECAR", name: "Notebook-Carla" },
          { p: "DESKREC", name: "PC-Recepcao" },
        ]
      : role === "member"
        ? [{ p: "MACCENT", name: "MacBook da Central" }]
        : [{ p: "WINCASA", name: "PC-de-Casa" }];
  // &long=1: very long computer and folder names, to check truncation.
  if (q.has("long")) peers.forEach((p) => (p.name = `${p.name} do escritório da avenida principal, sala 12`));
  const offline = state === "offline" || state === "joining";
  const devices = (state === "first" || state === "first-request" ? [] : peers).map((x, i) => ({
    id: id(x.p),
    name: x.name,
    connected: !offline && !(role === "hub" && i === 2),
    paused: false,
    address: `tcp://100.101.2.${10 + i}:22000`,
    lastSeen: state === "joining" ? null : ago(offline ? 95 : i === 2 ? 240 : 1),
    inRate: state === "syncing" && i === 0 ? 420_000 : 0,
    outRate: state === "syncing" && i === 0 ? 38_000 : 0,
  }));

  const kinds: Record<string, string[]> = {
    ok: ["upToDate", "upToDate", "upToDate"],
    unknown: ["upToDate", "upToDate", "upToDate"],
    "not-accepted": ["upToDate", "upToDate", "upToDate"],
    syncing: ["syncing", "upToDate", "scanning"],
    waiting: ["waitingForPeer", "upToDate", "upToDate"],
    paused: ["paused", "paused", "paused"],
    error: ["error", "upToDate", "upToDate"],
    offline: ["waitingForPeer", "waitingForPeer", "upToDate"],
    empty: [],
    joining: [],
    first: [],
    "first-request": [],
  };
  // &state=unknown: one computer gave no answer; &state=not-accepted: one has not accepted the second folder.
  const unknownPeer = (folder: number, peer: number) => state === "unknown" && folder === 0 && peer === 0;
  const notAccepted = (folder: number, peer: number) => state === "not-accepted" && folder === 1 && peer === 0;
  const labels = q.has("long") ? ["Clientes com processos em andamento no tribunal regional", "Contratos 2026", "Financeiro"] : ["Clientes", "Contratos 2026", "Financeiro"];
  const health = (k: string): FolderView["health"] =>
    k === "syncing" ? { kind: "syncing", percent: 62.4 } : k === "error" ? { kind: "error", message: "Sem permissão para gravar na pasta Contratos 2026." } : ({ kind: k } as FolderView["health"]);
  const folders: FolderView[] = (kinds[state] ?? kinds.ok).map((k, i) => ({
    id: `f${i}`,
    label: labels[i],
    path: `/Users/ana/Escritorio/${labels[i]}`,
    health: health(k),
    needBytes: k === "syncing" ? 48_000_000 : 0,
    globalBytes: [2.4e9, 8.6e8, 1.2e8][i],
    peers: devices.slice(0, role === "hub" ? 3 : 1).map((d, j) => ({ deviceId: d.id, name: d.name, connected: d.connected, completion: unknownPeer(i, j) || notAccepted(i, j) ? null : k === "syncing" ? 62 : d.connected ? 100 : 80, accepted: !notAccepted(i, j) })),
    lastSync: ago(3 + i * 20),
  }));

  const overview: Overview = {
    myId: id(role === "member" ? "NOTEBRU" : "MACANA0"),
    myName: role === "member" ? "Notebook-Bruno" : "MacBook da Ana",
    devices,
    folders,
    pendingDevices: state === "pending" || state === "first-request" ? [{ deviceId: id("NOTEDIE"), name: "Notebook-Diego", address: "tcp://100.101.2.40:22000", time: ago(2) }] : [],
    pendingFolders: state === "pending" && devices[0] ? [{ folderId: "x1", offeredBy: devices[0].id, label: "Modelos de documento", time: ago(5) }] : [],
  };

  let conflicts: FolderConflicts[] =
    state === "conflict"
      ? [
          {
            folderId: "f1",
            label: "Contratos 2026",
            truncated: false,
            conflicts: [
              { conflictPath: "Contrato Silva.sync-conflict-20261201-101500-WINCASA.docx", originalPath: "Contrato Silva.docx", deviceShortId: peers[0].p, when: ago(30), conflictSize: 48_213, originalSize: 47_002 },
            ],
          },
        ]
      : [];

  const activity: ActivityEntry[] = [
    { time: ago(4), folderId: "f1", folderLabel: "Contratos 2026", path: "Contrato Silva.docx", action: "modified", kind: "file", by: peers[0].p },
    { time: ago(18), folderId: "f0", folderLabel: "Clientes", path: "Silva/Procuração.pdf", action: "modified", kind: "file" },
    { time: ago(55), folderId: "f2", folderLabel: "Financeiro", path: "Recibos/novembro.xlsx", action: "modified", kind: "file", by: peers[peers.length - 1].p },
    { time: ago(130), folderId: "f0", folderLabel: "Clientes", path: "Rascunhos/antigo.docx", action: "deleted", kind: "file", by: peers[0].p },
  ];
  // Central: a made-up working day for two team computers (today and yesterday, never in the future).
  if (role === "hub") {
    const at = (daysBack: number, hhmm: string) => {
      const d = new Date(now - daysBack * 86_400_000);
      const [h, mi] = hhmm.split(":").map(Number);
      d.setHours(h, mi, 0, 0);
      return d.getTime();
    };
    const C = { folderId: "f1", folderLabel: "Contratos 2026" };
    const K = { folderId: "f0", folderLabel: "Clientes" };
    const day: [number, string, string, typeof C, string, string?][] = [
      [0, "NOTEBRU", "09:05", K, "Silva/Procuração.pdf"],
      [0, "NOTEBRU", "09:20", C, "Contrato Silva.docx"],
      [0, "NOTEBRU", "09:34", C, "Contrato Silva.docx"],
      [0, "NOTEBRU", "09:51", C, "Contrato Silva.docx"],
      [0, "NOTEBRU", "10:12", K, "Silva/Petição inicial.docx"],
      [0, "NOTEBRU", "10:40", K, "Silva/Petição inicial.docx"],
      [0, "NOTEBRU", "11:02", K, "Rascunhos/rascunho velho.docx", "deleted"],
      [0, "NOTEBRU", "14:10", K, "Silva/Petição inicial.docx"],
      [0, "NOTEBRU", "14:45", C, "Contrato Silva.docx"],
      [0, "NOTEBRU", "15:30", K, "Souza/Notificação extrajudicial.docx"],
      [0, "NOTECAR", "08:40", K, "Souza/Documentos/RG.pdf"],
      [0, "NOTECAR", "08:42", K, "Souza/Documentos/Comprovante de residência.pdf"],
      [0, "NOTECAR", "13:15", C, "Contrato Prestação Souza.docx"],
      [0, "NOTECAR", "13:50", C, "Contrato Prestação Souza.docx"],
      [1, "NOTEBRU", "10:00", C, "Contrato Silva.docx"],
      [1, "NOTEBRU", "16:20", K, "Silva/Procuração.pdf"],
      [1, "NOTECAR", "09:30", K, "Souza/Notificação extrajudicial.docx"],
      [1, "NOTECAR", "17:55", K, "Souza/Notificação extrajudicial.docx"],
    ];
    const extra = day
      .map(([b, by, hhmm, f, path, action]) => ({ t: at(b, hhmm), by, f, path, action }))
      .filter((x) => x.t <= now)
      .map((x) => ({ time: new Date(x.t).toISOString(), ...x.f, path: x.path, action: x.action ?? "modified", kind: "file", by: x.by }));
    activity.splice(0, activity.length, ...[...activity, ...extra].sort((a, b) => b.time.localeCompare(a.time)));
  }

  mockIPC(
    (cmd, args) => {
      switch (cmd) {
        case "get_overview": {
          if (state === "setup") return { status: "notInstalled", message: "" };
          if (state === "down") return { status: "notRunning", message: "O serviço não respondeu." };
          // "arriving": the first peer is still receiving Contratos for a few seconds, then has it.
          if (state !== "arriving") return { status: "ok", overview };
          const done = Date.now() - now > 6000;
          const f1 = folders[1];
          const folders2 = folders.map((f) => (f !== f1 ? f : { ...f, peers: f.peers.map((p, j) => (j === 0 ? { ...p, completion: done ? 100 : 62 } : p)) }));
          return { status: "ok", overview: { ...overview, folders: folders2 } };
        }
        case "get_profile":
          return { user: "ana", os: role === "member" ? "windows" : "macos", version: "0.1.0" };
        case "get_workspace":
          return role === "member" && devices[0] ? { role, hubId: devices[0].id, hubName: "MacBook da Central", ...(state === "joining" ? { joining: { code: "K7Q2-M9XD", originalName: "Notebook-Bruno" } } : {}) } : { role };
        case "list_conflicts":
          return conflicts;
        case "resolve_conflict": {
          conflicts = [];
          const res = (args as { resolution?: string } | undefined)?.resolution;
          return { archived: res === "keepBoth" ? [] : ["Contrato Silva~20261201-101500.docx"], renamedTo: res === "keepBoth" ? ["Contrato Silva (conflito 2026-12-01 10-15).docx"] : [] };
        }
        case "get_activity":
          return activity;
        case "get_audit":
          return [{ at: Math.floor(now / 1000) - 3600, action: "Computador aprovado", detail: "Notebook-Carla" }];
        case "get_security":
          return [
            { id: "disk", ok: true, title: "Disco criptografado (FileVault)", detail: "Se o computador for perdido, os arquivos não podem ser lidos sem a sua senha." },
            { id: "local-only", ok: true, title: "Painel do Syncthing só neste computador", detail: "Só aceita conexões deste próprio computador." },
            { id: "gui-protected", ok: true, title: "Painel protegido por senha e HTTPS", detail: "Pede senha e usa conexão criptografada." },
            { id: "tailscale", ok: false, title: "Rede privada (Tailscale)", detail: "Desligado: fora da mesma rede, os computadores não se encontram." },
          ];
        case "list_invites":
          return state === "pending" && role === "hub"
            ? { open: [{ code: "K7Q2-M9XD", expires: Math.floor(now / 1000) + 86_400, folders: ["f0", "f1"] }], matches: { [id("NOTEDIE")]: "K7Q2-M9XD" } }
            : { open: [], matches: {} };
        case "get_remote_access":
          return { problem: null, machines: devices.map((d) => ({ deviceId: d.id, name: d.name, host: d.name.toLowerCase(), online: d.connected, os: "windows", user: "" })) };
        case "rename_device": {
          const a = args as { deviceId?: string; name?: string } | undefined;
          const d = devices.find((x) => x.id === a?.deviceId);
          if (!d || !a?.name?.trim()) throw "escreva um nome";
          d.name = a.name.trim();
          return d.name;
        }
        case "check_remote": {
          // Hub demo: Notebook-Bruno ready, Notebook-Carla without Remote Desktop, PC-Recepcao off.
          const d = devices.find((x) => x.id === (args as { deviceId?: string } | undefined)?.deviceId);
          if (!d) throw "computador não encontrado";
          const i = devices.indexOf(d);
          return new Promise((ok) =>
            setTimeout(
              () => ok({ problem: null, name: d.name, found: true, online: d.connected, os: role === "member" ? "macOS" : "windows", user: "ana", screen: d.connected ? i !== 1 : null, terminal: d.connected ? i === 0 : null, viewer: true }),
              600,
            ),
          );
        }
        case "get_setup":
          return { os: "macos", syncthing: "/opt/homebrew/bin/syncthing", packageManager: "brew", installCommand: null, tailscaleProblem: null };
        case "plugin:autostart|is_enabled":
          return false;
        default:
          return null;
      }
    },
    { shouldMockEvents: true },
  );
}
