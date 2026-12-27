import { describe, expect, it } from "vitest";
import { activeTransfer, beamSeconds, connectionKind, folderState, folderSummary, filterFolders, hero, osLabel, withPlainNames } from "./space";
import type { DeviceView, FolderView, Overview } from "../types";

const dev = (p: Partial<DeviceView>): DeviceView => ({
  id: "WIN1234-X", name: "Windows PC", connected: true, paused: false, address: "", lastSeen: null, inRate: 0, outRate: 0, ...p,
});
const folder = (p: Partial<FolderView>): FolderView => ({
  id: "f", label: "F", path: "/f", health: { kind: "upToDate" }, needBytes: 0, globalBytes: 100, peers: [], lastSync: null, ...p,
});
const ov = (p: Partial<Overview>): Overview => ({
  myId: "MAC1234-Y", myName: "MacBook", devices: [], folders: [], pendingDevices: [], pendingFolders: [], ...p,
});

describe("hero", () => {
  it("speaks to the state of the space", () => {
    expect(hero(ov({}), 0).title).toBe("Vamos conectar seus computadores.");
    expect(hero(ov({ devices: [dev({})] }), 0).title).toBe("Conectados. Falta escolher uma pasta.");
    expect(hero(ov({ devices: [dev({ connected: false })] }), 0).title).toBe("Falta aprovar no outro computador.");
    expect(hero(ov({ devices: [dev({ connected: false, lastSeen: "2026-11-16T10:00:00Z" })] }), 0).title).toBe("Seu espaço espera o outro computador.");
    expect(hero(ov({ devices: [dev({})] }), 2).title).toBe("Dois arquivos precisam de você.");
    expect(hero(ov({ devices: [dev({})] }), 1).title).toBe("Um arquivo precisa de você.");
    expect(hero(ov({ devices: [dev({})] }), 7).title).toBe("7 arquivos precisam de você.");
    expect(hero(ov({ devices: [dev({})], folders: [folder({ health: { kind: "error", message: "x", files: 0 } })] }), 0).title).toBe("“F” precisa de atenção.");
  });
});

describe("connection is not synchronization", () => {
  const on = dev({}); // connected, no traffic
  it("never calls a connected-but-idle link 'up to date' unless the folders are", () => {
    const waiting = ov({ devices: [on], folders: [folder({ health: { kind: "waitingForPeer" } })] });
    expect(hero(waiting, 0).title).toBe("Em dia neste computador.");
    const syncing = ov({ devices: [on], folders: [folder({ health: { kind: "syncing", percent: 40 } as FolderView["health"] })] });
    expect(hero(syncing, 0).title).toBe("Sincronizando suas pastas.");
    const paused = ov({ devices: [on], folders: [folder({ health: { kind: "paused" } })] });
    expect(hero(paused, 0).title).toBe("Suas pastas estão pausadas.");
  });

  it("says 'em dia' only when every active folder is", () => {
    const ok = ov({ devices: [on], folders: [folder({})] });
    expect(hero(ok, 0).title).toBe("Tudo em dia.");
  });

  it("puts a pending decision ahead of a routine 'em dia'", () => {
    const pend = ov({
      devices: [on],
      folders: [folder({})],
      pendingDevices: [{ deviceId: "NEW", name: "Notebook", address: "", time: "" }],
      pendingFolders: [{ folderId: "x", offeredBy: "WIN1234-X", label: "Modelos", time: "" }],
    });
    expect(hero(pend, 0)).toEqual({ title: "Dois pedidos esperam a sua decisão.", sub: "Notebook pediu para entrar e uma pasta foi oferecida. Nada é aceito sem a sua escolha.", next: "request" });
    // conflicts still come first
    expect(hero(pend, 1).title).toBe("Um arquivo precisa de você.");
  });

  it("hub: no global 'em dia' while part of the team has not confirmed", () => {
    const team = [dev({ id: "A-1", name: "Notebook-Bruno" }), dev({ id: "C-1", name: "PC-Recepcao", connected: false, lastSeen: "2026-11-16T10:00:00Z" })];
    const peers = [
      { deviceId: "A-1", name: "Notebook-Bruno", connected: true, completion: 100, accepted: true, paused: false, stalled: false },
      { deviceId: "C-1", name: "PC-Recepcao", connected: false, completion: 100, accepted: true, paused: false, stalled: false },
    ];
    // what the core says with a peer offline: waitingForPeer, never upToDate
    const o = ov({ devices: team, folders: [folder({ health: { kind: "waitingForPeer" }, peers })] });
    const at = (iso: string) => hero(o, 0, "hub", "neste Mac", Date.parse(iso));
    expect(at("2026-11-21T12:00:00Z").sub).toMatch(/^PC-Recepcao está sem contato há 5 dias\. /);
    expect(at("2026-11-16T12:00:00Z")).toEqual({
      title: "Em dia neste Mac. Parte do time está offline.",
      sub: "PC-Recepcao está desligado ou sem rede. A troca retoma quando ele estiver ligado, acordado e conectado.",
      next: "add",
    });
    const sending = ov({ devices: team, folders: [folder({ health: { kind: "syncing", percent: 40 }, peers: [{ ...peers[0], completion: 40 }, peers[1]] })] });
    const h = hero(sending, 0, "hub", "neste Mac", Date.parse("2026-11-21T12:00:00Z"));
    expect(h.title).toBe("Atualizando os computadores do time.");
    expect(h.sub).toContain("PC-Recepcao está sem contato há 5 dias");
    const all = ov({ devices: [team[0]], folders: [folder({ peers: [peers[0]] })] });
    expect(hero(all, 0, "hub").title).toBe("O escritório está em dia.");
  });

  it("an unknown answer is never 'tudo em dia', and a folder not accepted points to Pendências", () => {
    const pc = dev({ id: "W-1", name: "PC-de-Casa" });
    const unknown = ov({ devices: [pc], folders: [folder({ peers: [{ deviceId: "W-1", name: "PC-de-Casa", connected: true, completion: null, accepted: true, paused: false, stalled: false }] })] });
    expect(hero(unknown, 0, "personal", "neste Mac")).toEqual({
      title: "Em dia neste Mac.",
      sub: "Ainda não dá para saber se PC-de-Casa já recebeu: ele não informou o que tem.",
      next: "add",
    });
    const notAccepted = ov({ devices: [pc], folders: [folder({ peers: [{ deviceId: "W-1", name: "PC-de-Casa", connected: true, completion: null, accepted: false, paused: false, stalled: false }] })] });
    expect(hero(notAccepted, 0, "personal", "neste Mac").sub).toBe("PC-de-Casa ainda não aceitou a pasta “F”: abra Pendências lá para aceitar.");
  });

  it("names every computer out of reach, with singular and plural in agreement", () => {
    const now = Date.parse("2026-11-21T12:00:00Z");
    const off = (name: string, lastSeen: string | null) => dev({ id: `${name}-1`, name, connected: false, lastSeen });
    const all = ov({ devices: [off("Ana", "2026-11-16T10:00:00Z"), off("Bia", "2026-11-21T11:00:00Z"), off("Caio", "2026-11-20T10:00:00Z"), off("Davi", null)] });
    expect(hero(all, 0, "hub", "neste Mac", now).sub).toBe(
      "Ana está sem contato há 5 dias e Caio está sem contato há 1 dia. Bia está desligado ou sem rede. Davi ainda não se conectou. A troca retoma quando eles estiverem ligados, acordados e conectados.",
    );
  });

  it("names a computer that is on but stuck, or where the folder is paused", () => {
    const team = [dev({ id: "A-1", name: "Bruno" }), dev({ id: "B-1", name: "Carla" })];
    const p = { connected: true, accepted: true, paused: false, stalled: false, completion: 100 };
    const o = ov({ devices: team, folders: [folder({ label: "Clientes", health: { kind: "waitingForPeer" }, peers: [{ ...p, deviceId: "A-1", name: "Bruno", completion: 97, stalled: true }, { ...p, deviceId: "B-1", name: "Carla", paused: true }] })] });
    const h = hero(o, 0, "hub", "neste Mac");
    expect(h.title).toBe("Em dia neste Mac. Bruno e Carla pararam de receber.");
    expect(h.sub).toContain("“Clientes” parou de avançar em Bruno.");
    expect(h.sub).toContain("“Clientes” está pausada em Carla: retome lá.");
  });

  it("a central with no computers still puts its first request first", () => {
    const first = ov({ pendingDevices: [{ deviceId: "NEW", name: "Notebook", address: "", time: "" }] });
    expect(hero(first, 0, "hub")).toMatchObject({ title: "Um pedido espera a sua decisão.", next: "request" });
    expect(hero(ov({}), 0, "hub")).toMatchObject({ title: "Convide o primeiro computador do time.", next: "invite" });
  });

  it("paused folders lead to choosing which one to resume, not to adding another", () => {
    const paused = ov({ devices: [dev({})], folders: [folder({ health: { kind: "paused" } })] });
    expect(hero(paused, 0)).toMatchObject({ title: "Suas pastas estão pausadas.", next: "paused" });
  });

  it("member: speaks about the central, not about pairing", () => {
    expect(hero(ov({}), 0, "member").title).toBe("Entre no escritório com o convite.");
    expect(hero(ov({ devices: [dev({ connected: false })] }), 0, "member").title).toBe("Esperando a central aprovar este computador.");
    // a computer's join request is not a decision a team computer can take
    const req = ov({ devices: [dev({})], folders: [folder({})], pendingDevices: [{ deviceId: "NEW", name: "x", address: "", time: "" }] });
    expect(hero(req, 0, "member").title).toBe("Tudo em dia.");
    expect(hero(req, 0, "hub").title).toBe("Um pedido espera a sua decisão.");
  });

  it("treats an offline computer as a calm wait, and ranks folder states", () => {
    expect(folderState([])).toBe("none");
    expect(folderState([folder({ health: { kind: "error", message: "x", files: 0 } }), folder({ health: { kind: "syncing", percent: 1 } as FolderView["health"] })])).toBe("error");
  });
});

describe("activeTransfer", () => {
  it("picks the syncing folder with the most left to fetch", () => {
    const o = ov({
      devices: [dev({ inRate: 2048 })],
      folders: [
        folder({ id: "a", health: { kind: "syncing", percent: 90 }, needBytes: 10, globalBytes: 100 }),
        folder({ id: "b", health: { kind: "syncing", percent: 40 }, needBytes: 600, globalBytes: 1000 }),
        folder({ id: "c" }),
      ],
    });
    expect(activeTransfer(o)).toMatchObject({ folder: { id: "b" }, percent: 40, rate: 2048, etaSeconds: 1 });
    expect(activeTransfer(ov({ folders: [folder({})] }))).toBeNull();
  });
  it("is not 'receiving' when this computer is only sending", () => {
    expect(activeTransfer(ov({ folders: [folder({ health: { kind: "syncing", percent: 40 } })] }))).toBeNull();
  });
});

describe("filterFolders", () => {
  const list = [
    folder({ id: "1", label: "Design", health: { kind: "syncing", percent: 3 } }),
    folder({ id: "2", label: "Documentos", path: "/Users/m/Documents" }),
    folder({ id: "3", label: "Fotos", health: { kind: "waitingForPeer" } }),
  ];
  it("filters by tab and accent-insensitive search", () => {
    expect(filterFolders(list, "all", "").map((f) => f.id)).toEqual(["1", "2", "3"]);
    expect(filterFolders(list, "syncing", "").map((f) => f.id)).toEqual(["1"]);
    expect(filterFolders(list, "upToDate", "").map((f) => f.id)).toEqual(["2"]);
    expect(filterFolders(list, "all", "docu").map((f) => f.id)).toEqual(["2"]);
    expect(filterFolders(list, "all", "FÓTOS").map((f) => f.id)).toEqual(["3"]);
  });
});

describe("profile helpers", () => {
  it("names the OS", () => {
    expect(osLabel("macos")).toBe("macOS");
    expect(osLabel("windows")).toBe("Windows");
    expect(osLabel("linux")).toBe("Linux");
  });
});

describe("connectionKind", () => {
  it("names the path from the peer address", () => {
    expect(connectionKind("tcp://100.92.8.12:22001")).toBe("Tailscale");
    expect(connectionKind("tcp://100.127.0.1:22001")).toBe("Tailscale");
    expect(connectionKind("tcp://100.128.0.1:22001")).toBe("Internet");
    expect(connectionKind("tcp://192.168.1.20:22001")).toBe("Rede local");
    expect(connectionKind("tcp://10.0.0.5:22001")).toBe("Rede local");
    expect(connectionKind("tcp://172.20.1.1:22001")).toBe("Rede local");
    expect(connectionKind("tcp://127.0.0.1:22001")).toBe("Este computador");
    expect(connectionKind("tcp://[fd7a:115c:a1e0::1]:22001")).toBe("Tailscale");
    expect(connectionKind("tcp://8.8.8.8:22001")).toBe("Internet");
    expect(connectionKind("")).toBe("");
  });
});

describe("folderSummary and beamSeconds", () => {
  it("summarizes folders in a sentence", () => {
    expect(folderSummary(0, "0 B")).toBe("Nenhuma pasta ainda");
    expect(folderSummary(1, "2 GB")).toBe("1 pasta, 2 GB no total");
    expect(folderSummary(4, "24,3 GB")).toBe("4 pastas, 24,3 GB no total");
  });
  it("speeds packets up with the rate, within bounds", () => {
    expect(beamSeconds(0)).toBe(3.2);
    expect(beamSeconds(1e6)).toBeLessThan(beamSeconds(1e3));
    expect(beamSeconds(1e12)).toBe(0.8);
  });
});

describe("withPlainNames", () => {
  it("drops the technical .local suffix and nothing else", () => {
    const o = withPlainNames(ov({ myName: "MacBook-da-Ana.local", devices: [dev({ name: "PC.localidade" })] }));
    expect(o.myName).toBe("MacBook-da-Ana");
    expect(o.devices[0].name).toBe("PC.localidade");
  });
});
