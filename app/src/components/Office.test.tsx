// What an office needs day to day, seen from the screen: storing offered
// folders safely, refusing strangers, getting files back, knowing who is stuck.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import type { ConflictEntry, DeviceView, FolderView, LockView, Overview, Role, SavedVersion } from "../types";

let role: Role;
let overview: Overview;
let lock: LockView;
let versions: SavedVersion[];
let taken: boolean;
let activity: unknown[];
const ask = vi.fn(async (_text: string) => true);

const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>): Promise<unknown> => {
  switch (cmd) {
    case "get_overview": return { status: "ok", overview: structuredClone(overview) };
    case "get_profile": return { user: "ana", os: "macos", version: "0.1.1" };
    case "get_workspace": return role === "member" ? { role, hubId: "HUB", hubName: "Mac da Ana" } : { role };
    case "get_lock": return { ...lock };
    case "unlock": return { ...lock, locked: false, unlockedUntil: Math.floor(Date.now() / 1000) + 600 };
    case "accept_folder":
      if (taken && !args?.useExisting) throw "[existe] Já existe uma pasta com arquivos em /docs/Modelos. Escolha outro local.";
      return "/docs/Modelos";
    case "list_versions": return { items: versions, total: versions.length };
    case "restore_version": return null;
    case "get_former_devices": return { SAIU123: "Bruno" };
    case "get_activity": return activity;
    case "list_invites": return { open: [], matches: {} };
    case "get_remote_access": return { problem: null, machines: [] };
    case "get_autostart": return role !== "personal";
    case "set_role":
      role = args?.role as Role;
      return null;
    case "scan_folder": return { entriesScanned: 3, truncated: false, invalidNames: [], invalidNamesTotal: 0, caseCollisions: [], cloud: null, cloudOnlyFiles: 0, symlinks: 0 };
    default: return [];
  }
});
vi.mock("@tauri-apps/api/core", () => ({ invoke: (cmd: string, args?: Record<string, unknown>) => invoke(cmd, args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: (t: string) => ask(t), open: async () => "/docs" }));

const { default: App } = await import("../App");
const { Conflicts } = await import("./Conflicts");
const { HelpView } = await import("./Guide");
const { RoleContext, deviceState } = await import("./Team");

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000 - 60_000).toISOString();
const device = (id: string, name: string, over: Partial<DeviceView> = {}): DeviceView => ({ id, name, connected: true, paused: false, address: "", lastSeen: daysAgo(0), inRate: 0, outRate: 0, ...over });
const folder = (over: Partial<FolderView> = {}): FolderView => ({ id: "f", label: "Contratos", path: "/x", health: { kind: "upToDate" }, needBytes: 0, globalBytes: 1, lastSync: null, peers: [{ deviceId: "HUB", name: "Mac", connected: true, completion: 100, accepted: true, paused: false, stalled: false }], ...over });

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
beforeEach(() => {
  role = "hub";
  lock = { hasPassword: true, locked: false, unlockedUntil: null, byAdmin: false, canProtect: false };
  overview = { myId: "ME", myName: "Mac", devices: [device("HUB", "PC-Bruno")], folders: [folder()], pendingDevices: [], pendingFolders: [] };
  versions = [];
  activity = [];
  taken = false;
  ask.mockClear();
  invoke.mockClear();
});
afterEach(cleanup);
type Ui = ReturnType<typeof render>;
const goTo = async (ui: Ui, view: RegExp) => fireEvent.click(await within(await ui.findByRole("navigation")).findByRole("button", { name: view }));

describe("accepting an offered folder", () => {
  beforeEach(() => {
    role = "member";
    overview.pendingFolders = [{ folderId: "m", offeredBy: "HUB", label: "Modelos", time: "" }];
  });

  it("says a folder of its own is created, and where it was stored", async () => {
    const ui = render(<App />);
    await goTo(ui, /Pendências/);
    expect(await ui.findByText(/Vamos criar a pasta “Modelos” dentro do local que você escolher\. Seus outros arquivos não entram\./)).toBeTruthy();
    fireEvent.click(ui.getByRole("button", { name: "Escolher onde guardar…" }));
    expect(await ui.findByText(/guardada em \/docs\/Modelos/)).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith("accept_folder", { folderId: "m", offeredBy: "HUB", label: "Modelos", path: "/docs", useExisting: false });
  });

  it("uses a folder that already has files only after a warning, and the password when locked", async () => {
    taken = true;
    lock.locked = true;
    const ui = render(<App />);
    await ui.findByRole("button", { name: "Protegido pela central" });
    await goTo(ui, /Pendências/);
    fireEvent.click(await ui.findByRole("button", { name: "Escolher onde guardar…" }));
    expect((await ui.findByRole("alert")).textContent).toMatch(/^Já existe uma pasta.*vai para todos os computadores/);
    expect(document.body.textContent).not.toContain("[existe]");
    fireEvent.click(ui.getByRole("button", { name: "Usar esta pasta mesmo assim" }));
    const field = await ui.findByLabelText("Senha");
    expect(invoke).not.toHaveBeenCalledWith("accept_folder", expect.objectContaining({ useExisting: true }));
    fireEvent.change(field, { target: { value: "segredo" } });
    fireEvent.submit(field.closest("form")!);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("accept_folder", expect.objectContaining({ path: "/docs", useExisting: true })));
  });
});

describe("refusing a computer", () => {
  it("asks first, saying how to let it in later", async () => {
    overview.pendingDevices = [{ deviceId: "NOVO-1", name: "pc-estranho", address: "", time: "" }];
    const ui = render(<App />);
    await goTo(ui, /Pendências/);
    ask.mockResolvedValueOnce(false);
    fireEvent.click(await ui.findByRole("button", { name: "Recusar pc-estranho" }));
    await waitFor(() => expect(ask).toHaveBeenCalledWith("Recusar pc-estranho? Ele não aparece mais aqui. Para deixá-lo entrar depois, gere um convite novo."));
    expect(invoke).not.toHaveBeenCalledWith("refuse_device", expect.anything());
    fireEvent.click(ui.getByRole("button", { name: "Recusar pc-estranho" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("refuse_device", { deviceId: "NOVO-1", name: "pc-estranho" }));
  });
});

describe("computers that need someone to go there", () => {
  it("are named in the folders and in Computadores", async () => {
    const p = overview.folders[0].peers[0];
    overview.folders = [folder({ health: { kind: "waitingForPeer" }, peers: [{ ...p, completion: 97.4, stalled: true }] })];
    const ui = render(<App />);
    expect(await ui.findByText("Parou em 97%")).toBeTruthy();
    expect(ui.getByRole("heading", { name: /PC-Bruno parou de receber/ })).toBeTruthy();
    await goTo(ui, /Computadores/);
    expect(await ui.findByText("“Contratos”: parou em 97%")).toBeTruthy();
  });

  it("turn into a warning after three days without contact", () => {
    expect(deviceState(device("A", "a", { connected: false, lastSeen: daysAgo(2) }))).toEqual({ tone: "wait", text: "Visto há 2 dias" });
    expect(deviceState(device("A", "a", { connected: false, lastSeen: daysAgo(3) }))).toEqual({ tone: "error", text: "Sem contato há 3 dias" });
  });
});

describe("folders before the first computer", () => {
  it("the central can add one; nobody is asked to be chosen yet", async () => {
    overview = { ...overview, devices: [], folders: [] };
    const ui = render(<App />);
    await ui.findByRole("heading", { name: /Convide o primeiro computador/ });
    await waitFor(() => {
      fireEvent.keyDown(window, { key: "n" });
      expect(ui.getByRole("dialog", { name: "Adicionar pasta" })).toBeTruthy();
    });
    fireEvent.click(ui.getByRole("button", { name: "Escolher…" }));
    expect(await ui.findByText("Nenhum computador ainda: você escolhe quem recebe ao gerar o convite.")).toBeTruthy();
    fireEvent.click(within(ui.getByRole("dialog")).getByRole("button", { name: "Adicionar pasta" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("share_folder", expect.objectContaining({ path: "/docs", peerIds: [] })));
  });

  it("a personal computer still connects another one first", async () => {
    role = "personal";
    overview = { ...overview, devices: [], folders: [] };
    const ui = render(<App />);
    await goTo(ui, /Pastas/);
    expect(await ui.findByRole("button", { name: "Ir para Computadores" })).toBeTruthy();
    expect(ui.queryByRole("button", { name: /Adicionar pasta/ })).toBeNull();
  });
});

describe("recovering a file", () => {
  const v = (path: string, deleted: boolean, versionTime = "2026-12-12T14:02:00"): SavedVersion => ({ path, versionTime, modTime: versionTime, size: 2048, deleted });
  const openMenu = async (ui: Ui) => {
    fireEvent.click(await ui.findByRole("button", { name: "Mais ações para a pasta Contratos" }));
    fireEvent.click(await ui.findByRole("menuitem", { name: "Recuperar arquivo…" }));
    return ui.findByRole("dialog", { name: "Recuperar arquivo de “Contratos”" });
  };

  it("starts with deleted files and puts one back", async () => {
    versions = [v("Silva/atual.docx", false), v("Silva/apagado.docx", true)];
    const ui = render(<App />);
    const dialog = await openMenu(ui);
    expect(await within(dialog).findByText("apagado.docx")).toBeTruthy();
    expect(within(dialog).queryByText("atual.docx")).toBeNull();
    expect(dialog.textContent).toMatch(/Guardado em 12\/12.*14:02/);
    fireEvent.click(within(dialog).getByRole("button", { name: /^Restaurar apagado/ }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("restore_version", { folderId: "f", path: "Silva/apagado.docx", versionTime: "2026-12-12T14:02:00" }));
    expect(ask).not.toHaveBeenCalled();
  });

  it("says the current version is kept before replacing it", async () => {
    versions = [v("atual.docx", false)];
    const ui = render(<App />);
    const dialog = await openMenu(ui);
    fireEvent.click(await within(dialog).findByRole("button", { name: /^Restaurar atual/ }));
    await waitFor(() => expect(ask).toHaveBeenCalledWith(expect.stringContaining("A versão atual não se perde: ela fica guardada no histórico.")));
  });

  it("explains an empty history", async () => {
    const ui = render(<App />);
    await openMenu(ui);
    expect(await ui.findByText("Nada guardado neste computador. Se o arquivo foi apagado aqui, a cópia está nos outros computadores.")).toBeTruthy();
  });

  it("draws 100 rows at most and finds the rest by name, without accents", async () => {
    versions = Array.from({ length: 150 }, (_, i) => v(`Página ${i + 1}.pdf`, true));
    const ui = render(<App />);
    const dialog = await openMenu(ui);
    await within(dialog).findByText("Página 1.pdf");
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(100);
    fireEvent.change(within(dialog).getByLabelText("Buscar arquivo"), { target: { value: "pagina 150" } });
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(1);
  });

  it("opens from a deletion in Atividade, already searching, and names who left", async () => {
    versions = [v("Silva/apagado.docx", true), v("outro.docx", true)];
    activity = [{ time: new Date().toISOString(), folderId: "f", folderLabel: "Contratos", path: "Silva\\apagado.docx", action: "deleted", kind: "file", by: "SAIU123" }];
    const ui = render(<App />);
    await goTo(ui, /Atividade/);
    expect(await ui.findByRole("article", { name: "Bruno (desconectado)" })).toBeTruthy();
    fireEvent.click(ui.getByRole("button", { name: /^Recuperar Silva/ }));
    const dialog = await ui.findByRole("dialog", { name: /Recuperar arquivo/ });
    expect(await within(dialog).findByText("apagado.docx")).toBeTruthy();
    expect(within(dialog).queryByText("outro.docx")).toBeNull();
  });
});

describe("two versions of a file", () => {
  it("names who made the current one, and never an author for the other", async () => {
    const c: ConflictEntry = { conflictPath: "a.sync-conflict-x-HUB.docx", originalPath: "a.docx", deviceShortId: "HUB", when: "2026-12-01 10:15:00", conflictSize: 2048, originalSize: 1024, conflictModified: new Date(2026, 10, 28, 9, 0).getTime() / 1000, originalModified: new Date(2026, 10, 29, 9, 0).getTime() / 1000 };
    const ui = render(<Conflicts all={[{ folderId: "f", label: "Contratos", truncated: false, conflicts: [c] }]} overview={overview} onChange={() => {}} />);
    const current = (await ui.findByText("Versão atual, de PC-Bruno")).parentElement!;
    const other = ui.getByText("A outra versão").parentElement!;
    expect(current.textContent).toContain("Alterada em 29 de novembro");
    expect(other.textContent).toContain("Alterada em 28 de novembro");
    expect(other.textContent).not.toContain("PC-Bruno");
    expect(ui.getByText(/Conflito encontrado em 1 de dezembro/)).toBeTruthy();
  });
});

describe("opening at login", () => {
  it("shows as on after the computer becomes the central", async () => {
    role = "personal";
    const ui = render(<App />);
    fireEvent.click(await ui.findByRole("button", { name: "Preferências" }));
    const toggle = (await ui.findByRole("checkbox", { name: /Abrir ao entrar/ })) as HTMLInputElement;
    await waitFor(() => expect(toggle.disabled).toBe(false));
    expect(toggle.checked).toBe(false);
    fireEvent.click(ui.getByLabelText(/Central do escritório/));
    fireEvent.click(ui.getByRole("button", { name: "Trocar para Central do escritório" }));
    await waitFor(() => expect(toggle.checked).toBe(true));
  });
});

describe("help by role", () => {
  const help = (r: Role) => render(<RoleContext.Provider value={r}><HelpView go={() => {}} /></RoleContext.Provider>);

  it("tells an employee the truth about who sees the files", () => {
    const ui = help("member");
    expect(ui.getByText(/A central do escritório e os computadores com quem ela compartilha a mesma pasta/)).toBeTruthy();
    expect(ui.queryByText(/^Ninguém\./)).toBeNull();
    expect(ui.queryByText(/Cole o ID/)).toBeNull();
    expect(ui.getByText("Por que o TwinFolders pede uma senha?")).toBeTruthy();
  });

  it("tells the central to stay on, and what to do when someone leaves", () => {
    const ui = help("hub");
    expect(ui.getByText("A central precisa ficar ligada?")).toBeTruthy();
    expect(ui.getByText("Um funcionário saiu. O que faço?")).toBeTruthy();
    expect(ui.queryByText(/^Ninguém\./)).toBeNull();
    cleanup();
    expect(help("personal").getByText(/^Ninguém\./)).toBeTruthy();
  });
});
