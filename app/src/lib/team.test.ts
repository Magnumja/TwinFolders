import { describe, expect, it } from "vitest";
import type { DeviceView, FolderView, Overview } from "../types";
import { silentDays, arrivals, arrivalText, behindComputers, folderReach, foldersByDevice, namesList, others, hereCell, peerCell, peerStatus, reachAnswer, reachText, sharedWith, teamLine, validSelection } from "./team";

const dev = (id: string, name: string, connected = true): DeviceView => ({ id, name, connected, paused: false, address: "", lastSeen: null, inRate: 0, outRate: 0 });
const folder = (id: string, peers: string[]): FolderView =>
  ({ id, label: id, path: `/x/${id}`, health: { kind: "upToDate" }, needBytes: 0, globalBytes: 0, lastSync: null, peers: peers.map((p) => ({ deviceId: p, name: "", connected: true, completion: 100, accepted: true, paused: false, stalled: false })) }) as FolderView;

const devices = [dev("A", "note-1"), dev("B", "note-2", false), dev("C", "pc-recepcao")];

describe("team helpers", () => {
  it("words the other side by role and count", () => {
    expect(others(1, "personal")).toBe("o outro computador");
    expect(others(3, "personal")).toBe("os outros computadores");
    expect(others(4, "hub")).toBe("os computadores do time");
    expect(others(1, "member")).toBe("a central");
  });

  it("lists who each folder goes to", () => {
    expect(sharedWith(folder("x", []), devices)).toBe("Só neste computador");
    expect(sharedWith(folder("x", ["A", "B"]), devices)).toBe("Com note-1 e note-2");
    expect(sharedWith(folder("x", ["A", "B", "C", "Z"]), devices)).toBe("Com note-1, note-2 e mais 2");
  });

  it("groups folders by computer, ignoring unknown peers", () => {
    const o = { devices, folders: [folder("p1", ["A", "C"]), folder("p2", ["C", "Z"])] } as unknown as Overview;
    const m = foldersByDevice(o);
    expect(m.get("A")?.map((f) => f.id)).toEqual(["p1"]);
    expect(m.get("B")).toEqual([]);
    expect(m.get("C")?.map((f) => f.id)).toEqual(["p1", "p2"]);
    expect(m.has("Z")).toBe(false);
  });

  it("summarizes how many are online", () => {
    expect(teamLine([])).toBe("Nenhum computador conectado ainda.");
    expect(teamLine(devices)).toBe("2 de 3 conectados agora.");
    expect(teamLine([dev("A", "a")])).toBe("Conectado agora.");
  });

  it("only accepts a non-empty selection of paired computers", () => {
    expect(validSelection([], devices)).toBe(false);
    expect(validSelection(["A", "A"], devices)).toBe(false);
    expect(validSelection(["A", "Z"], devices)).toBe(false);
    expect(validSelection(["A", "C"], devices)).toBe(true);
  });
});

describe("folder reach", () => {
  const peer = (deviceId: string, name: string, connected: boolean, completion: number | null, accepted = true) => ({ deviceId, name, connected, completion, accepted, paused: false, stalled: false });
  const shared = (peers: ReturnType<typeof peer>[], kind: "upToDate" | "paused" = "upToDate") =>
    ({ id: "f", label: "F", path: "/f", health: { kind }, needBytes: 0, globalBytes: 0, lastSync: null, peers }) as FolderView;

  it("never counts an offline computer as current, and names who is missing", () => {
    const f = shared([peer("A", "note-1", true, 100), peer("B", "note-2", true, 70), peer("C", "pc-recepcao", false, 100)]);
    expect(folderReach(f)).toEqual({ total: 3, behind: [{ name: "note-2", why: "sending" }, { name: "pc-recepcao", why: "offline" }] });
    expect(reachText(folderReach(f).behind)).toBe("Enviando para note-2");
    expect(reachText([{ name: "pc-recepcao", why: "offline" }])).toBe("Sem confirmação de pc-recepcao (desligado ou sem rede)");
    expect(reachText([{ name: "a", why: "offline" }, { name: "b", why: "offline" }])).toBe("Sem confirmação de a e b (desligados ou sem rede)");
    expect(folderReach(shared([peer("A", "note-1", true, 100)])).behind).toEqual([]);
  });

  it("keeps an unknown answer unknown and names a folder not accepted yet", () => {
    const unknown = shared([peer("A", "note-1", true, null)]);
    expect(folderReach(unknown).behind).toEqual([{ name: "note-1", why: "unknown" }]);
    expect(reachText(folderReach(unknown).behind)).toBe("Não sabemos se note-1 já recebeu");
    const notAccepted = shared([peer("A", "note-1", true, null, false), peer("C", "pc", false, 100)]);
    // the step someone can take comes before the wait
    expect(reachText(folderReach(notAccepted).behind)).toBe("note-1 ainda não aceitou a pasta · Sem confirmação de pc (desligado ou sem rede)");
    // an unknown answer is still named next to an offline computer
    expect(reachText([{ name: "pc", why: "offline" }, { name: "note-1", why: "unknown" }])).toBe("Sem confirmação de pc (desligado ou sem rede) · Não sabemos se note-1 já recebeu");
  });

  it("lists each lagging computer once and ignores paused folders", () => {
    const o = {
      devices: [],
      folders: [shared([peer("C", "pc", false, 100)]), shared([peer("C", "pc", false, 100)]), shared([peer("B", "x", true, 10)], "paused")],
    } as unknown as Overview;
    expect(behindComputers(o)).toEqual([{ name: "pc", why: "offline" }]);
    expect(namesList(["a", "b", "c", "d"])).toBe("a, b e mais 2");
  });
});

describe("folder reach, per computer", () => {
  const seen = () => "há 2 horas";
  const pc = { id: "W", name: "PC-de-Casa", connected: false, paused: false, address: "", lastSeen: "2026-12-01T10:00:00Z", inRate: 0, outRate: 0 };
  const p = (connected: boolean, completion: number | null, accepted = true) => ({ deviceId: "W", name: "PC-de-Casa", connected, completion, accepted, paused: false, stalled: false });

  it("only calls a connected computer at 100% current, and says what is known about the others", () => {
    expect(peerStatus(p(true, 100), pc, seen)).toMatchObject({ title: "Tem a versão mais recente", current: true, tone: "ok" });
    expect(peerStatus(p(true, 62.7), pc, seen)).toMatchObject({ title: "Recebendo: 62%", current: false });
    expect(peerStatus(p(false, 80), pc, seen)).toMatchObject({ title: "Sem confirmação (desligado ou sem rede)", current: false });
    expect(peerStatus(p(false, 80), pc, seen).detail).toBe("Visto há 2 horas. Da última vez, tinha 80%. A troca retoma quando ele estiver ligado, acordado e conectado.");
    // offline at 100% is still not confirmed
    expect(peerStatus(p(false, 100), pc, seen).current).toBe(false);
    expect(peerStatus(p(true, null, false), pc, seen).title).toBe("Ainda não aceitou a pasta");
    expect(peerStatus(p(true, null), pc, seen).title).toBe("Sem informação");
  });

  it("answers 'can I continue there?' in one line", () => {
    const ok = peerStatus(p(true, 100), pc, seen);
    const off = { ...peerStatus(p(false, 100), pc, seen), name: "Notebook" };
    expect(reachAnswer([])).toBe("Esta pasta ainda não é compartilhada com outro computador.");
    expect(reachAnswer([ok])).toBe("Pode continuar em PC-de-Casa.");
    expect(reachAnswer([off])).toBe("Ainda não dá para continuar em Notebook.");
    expect(reachAnswer([ok, off])).toBe("Pode continuar em PC-de-Casa; em Notebook, ainda não.");
  });
});

describe("arrivals", () => {
  const f = (peers: FolderView["peers"], health: FolderView["health"] = { kind: "upToDate" }): FolderView => ({ id: "c", label: "Contratos", path: "/c", health, needBytes: 0, globalBytes: 1, lastSync: null, peers });
  const p = (name: string, completion: number | null, connected = true, accepted = true) => ({ deviceId: `${name.toUpperCase()}-AAAAAAA`, name, connected, completion, accepted, paused: false, stalled: false });

  it("says a folder arrived when a computer goes from a number below 100 to 100", () => {
    const a = arrivals([f([p("PC", 62)])], [f([p("PC", 100)])]);
    expect(a).toEqual([{ folderId: "c", label: "Contratos", names: ["PC"] }]);
    expect(arrivalText(a[0])).toBe("“Contratos” chegou em PC: pode continuar lá.");
    expect(arrivalText({ ...a[0], names: ["PC", "Notebook"] })).toBe("“Contratos” chegou em PC e Notebook: pode continuar neles.");
  });

  it("stays quiet without a change it saw happen", () => {
    expect(arrivals([], [f([p("PC", 100)])])).toEqual([]); // first snapshot
    expect(arrivals([f([p("PC", 100)])], [f([p("PC", 100)])])).toEqual([]); // already there
    expect(arrivals([f([p("PC", null)])], [f([p("PC", 100)])])).toEqual([]); // unknown before
    expect(arrivals([f([p("PC", 80, false)])], [f([p("PC", 100, false)])])).toEqual([]); // offline: last known, not confirmed
    expect(arrivals([f([p("PC", 80)])], [f([p("PC", 100)], { kind: "paused" })])).toEqual([]);
  });

  it("counts a computer that comes back and catches up", () => {
    expect(arrivals([f([p("PC", 80, false)])], [f([p("PC", 100)])])[0].names).toEqual(["PC"]);
  });
});

describe("peerCell", () => {
  const cell = (over: Partial<FolderView["peers"][number]>, health: FolderView["health"] = { kind: "upToDate" }) =>
    peerCell({ id: "f", label: "F", path: "", health, needBytes: 0, globalBytes: 0, lastSync: null, peers: [{ deviceId: "A", name: "a", connected: true, completion: 100, accepted: true, paused: false, stalled: false, ...over }] }, "A");

  it("says 'em dia' only for a connected computer at 100%", () => {
    expect(cell({})).toMatchObject({ kind: "ok", text: "Em dia" });
    expect(cell({ connected: false })).toMatchObject({ kind: "off", text: "Sem confirmação" });
    expect(cell({ completion: null })).toMatchObject({ kind: "unknown" });
    expect(cell({ accepted: false, paused: false, stalled: false })).toMatchObject({ kind: "wait", text: "Falta aceitar" });
    expect(cell({ completion: 99.9 })).toMatchObject({ kind: "busy", text: "Recebendo 99%" });
  });

  it("says when the folder is paused there, or stuck", () => {
    expect(cell({ paused: true }, { kind: "waitingForPeer" })).toMatchObject({ kind: "paused", text: "Pausada lá" });
    expect(cell({ stalled: true, completion: 97.8 }, { kind: "waitingForPeer" })).toMatchObject({ kind: "wait", text: "Parou em 97%" });
    const stuck = peerStatus({ deviceId: "A", name: "a", connected: true, completion: 97.8, accepted: true, paused: false, stalled: true }, undefined, () => "");
    expect(stuck).toMatchObject({ title: "Parou em 97%", current: false });
    expect(stuck.detail).toMatch(/disco cheio ou arquivo aberto/);
  });

  it("counts days without contact only for a computer already seen", () => {
    const now = Date.parse("2026-12-10T12:00:00Z");
    const d = (connected: boolean, lastSeen: string | null) => silentDays({ ...dev("A", "a", connected), lastSeen }, now);
    expect(d(false, "2026-12-05T10:00:00Z")).toBe(5);
    expect(d(true, "2026-12-05T10:00:00Z")).toBe(0);
    expect(d(false, null)).toBe(0);
  });

  it("claims nothing for a paused folder or a computer that does not get it", () => {
    expect(cell({}, { kind: "paused" })).toMatchObject({ kind: "paused" });
    expect(peerCell({ id: "f", label: "F", path: "", health: { kind: "upToDate" }, needBytes: 0, globalBytes: 0, lastSync: null, peers: [] }, "A")).toMatchObject({ kind: "none", text: "Não recebe" });
  });
});

describe("hereCell", () => {
  const f = (over: Partial<FolderView>): FolderView => ({ id: "f", label: "F", path: "", health: { kind: "upToDate" }, needBytes: 0, globalBytes: 1000, lastSync: null, peers: [{ deviceId: "A", name: "a", connected: true, completion: 40, accepted: true, paused: false, stalled: false }], ...over });

  it("is 'em dia' here while the other computer is offline", () => {
    expect(hereCell(f({ health: { kind: "waitingForPeer" } }))).toMatchObject({ kind: "ok", text: "Em dia" });
  });
  it("does not say it is receiving when it is only sending", () => {
    expect(hereCell(f({ health: { kind: "syncing", percent: 40 } }))).toMatchObject({ kind: "ok", text: "Em dia", sending: true });
  });
  it("uses this computer's own progress, never 100% while something is missing", () => {
    expect(hereCell(f({ health: { kind: "syncing", percent: 40 }, needBytes: 250 }))).toMatchObject({ kind: "busy", text: "Recebendo 75%" });
    expect(hereCell(f({ health: { kind: "syncing", percent: 40 }, needBytes: 1 }))).toMatchObject({ text: "Recebendo 99%" });
  });
  it("claims nothing complete when no peer explains the activity", () => {
    expect(hereCell(f({ health: { kind: "syncing", percent: 99 }, peers: [] }))).toMatchObject({ kind: "busy" });
  });
});
