// Regression tests for first-access and decision paths, written against what
// the person sees and can do (not against helper return values).
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { DeviceView, FolderConflicts, FolderView, Overview, Role, Workspace } from "../types";

const invoke = vi.fn(async (cmd: string, _args?: Record<string, unknown>) => {
  if (cmd === "list_invites") return { open: [], matches: {} };
  if (cmd === "get_remote_access") return { problem: null, machines: [] };
  if (cmd === "resolve_conflict") return { archived: [], renamedTo: ["Contrato Silva (outra versão 2026-11-30).docx"] };
  if (cmd === "reveal_file") return null;
  if (cmd === "rename_device") return "Bruno (estagiário)";
  if (cmd === "check_remote") return { problem: null, name: "PC-de-Casa", found: true, online: true, os: "windows", user: "ana", screen: true, terminal: false, viewer: true };
  return [];
});
vi.mock("@tauri-apps/api/core", () => ({ invoke: (cmd: string, args?: Record<string, unknown>) => invoke(cmd, args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: async () => true, open: async () => null }));

const { OverviewView, ComputersView } = await import("./Views");
const { RoleContext } = await import("./Team");
const { ToastProvider } = await import("./Toasts");
const { WorkspaceContext } = await import("./Invite");

beforeAll(() => {
  // The link card measures its lanes; jsdom has no ResizeObserver.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
afterEach(cleanup);

const actions = () => ({ refresh: vi.fn(async () => {}), refreshConflicts: vi.fn(async () => {}), add: vi.fn(), problem: vi.fn(), ignores: vi.fn(), versions: vi.fn(), recover: vi.fn(), share: vi.fn(), go: vi.fn() });
const ov = (p: Partial<Overview> = {}): Overview => ({ myId: "MACANA0-AAAAAAA", myName: "MacBook", devices: [], folders: [], pendingDevices: [], pendingFolders: [], ...p });
const peer: DeviceView = { id: "WINCASA-AAAAAAA", name: "PC-de-Casa", connected: true, paused: false, address: "tcp://100.1.1.1:22000", lastSeen: "2026-11-30T10:00:00Z", inRate: 0, outRate: 0 };
const folder: FolderView = { id: "f", label: "Contratos", path: "/x/Contratos", health: { kind: "upToDate" }, needBytes: 0, globalBytes: 10, lastSync: null, peers: [{ deviceId: peer.id, name: peer.name, connected: true, completion: 100, accepted: true, paused: false, stalled: false }] };

function inRole(role: Role, ws: Workspace, ui: React.ReactNode) {
  return render(
    <WorkspaceContext.Provider value={{ ws, reload: () => {} }}>
      <RoleContext.Provider value={role}>{ui}</RoleContext.Provider>
    </WorkspaceContext.Provider>,
  );
}

describe("first access", () => {
  it("a central with no computers can start its first invite (overview and Computadores)", async () => {
    const a = actions();
    const home = inRole("hub", { role: "hub" }, <OverviewView overview={ov()} profile={null} conflicts={[]} actions={a} />);
    expect(home.getByRole("heading", { name: "Convide o primeiro computador do time." })).toBeTruthy();
    fireEvent.click(home.getByRole("button", { name: "Convidar computador" }));
    expect(await home.findByRole("dialog", { name: "Convidar computador" })).toBeTruthy();
    expect(home.getByRole("button", { name: "Gerar convite" })).toBeTruthy();
    cleanup();

    const computers = inRole("hub", { role: "hub" }, <ComputersView overview={ov()} actions={a} />);
    fireEvent.click(computers.getByRole("button", { name: "Convidar computador" }));
    expect(await computers.findByRole("button", { name: "Gerar convite" })).toBeTruthy();
    // the ID route stays available as the dialog's other tab, not as the first step
    expect(computers.getByRole("tab", { name: "Pelo ID" })).toBeTruthy();
  });

  it("a first team computer gets to the invite field from 'Colar convite'", async () => {
    const ui = inRole("member", { role: "member" }, <OverviewView overview={ov()} profile={null} conflicts={[]} actions={actions()} />);
    fireEvent.click(ui.getByRole("button", { name: "Colar convite" }));
    await waitFor(() => expect(document.activeElement?.id).toBe("convite"));
    cleanup();
    // and in Computadores, where the same field must exist on first access too
    const c = inRole("member", { role: "member" }, <ComputersView overview={ov()} actions={actions()} />);
    expect(c.container.querySelector("#convite")).toBeTruthy();
  });
});

describe("headline and action agree", () => {
  it("a single conflict offers 'Comparar versões' and goes to it", () => {
    const a = actions();
    const one: FolderConflicts[] = [{ folderId: "f", label: "Contratos", truncated: false, conflicts: [{ conflictPath: "a.sync-conflict.docx", originalPath: "a.docx", deviceShortId: "WINCASA", when: "2026-11-30 10:00:00", conflictModified: 1795939200, originalModified: null, conflictSize: 2, originalSize: 1 }] }];
    const ui = inRole("personal", { role: "personal" }, <OverviewView overview={ov({ devices: [peer], folders: [folder] })} profile={null} conflicts={one} actions={a} />);
    expect(ui.getByRole("heading", { name: "Um arquivo precisa de você." })).toBeTruthy();
    expect(ui.queryByRole("button", { name: /Adicionar pasta/ })).toBeNull();
    // one place to act, and the folder row names the file instead of a flat "Em dia"
    expect(ui.getAllByRole("button", { name: /Comparar versões/ })).toHaveLength(1);
    expect(ui.getByText("Duas versões de a.docx")).toBeTruthy();
    fireEvent.click(ui.getByRole("button", { name: "Comparar versões" }));
    expect(a.go).toHaveBeenCalledWith("pending");
  });

  it("a folder with failed files leads straight to the explanation", () => {
    const a = actions();
    const bad: FolderView = { ...folder, health: { kind: "error", message: "", files: 2 } };
    const ui = inRole("personal", { role: "personal" }, <OverviewView overview={ov({ devices: [peer], folders: [bad] })} profile={null} conflicts={[]} actions={a} />);
    expect(ui.getByRole("heading", { name: "“Contratos” precisa de atenção." })).toBeTruthy();
    fireEvent.click(ui.getByRole("button", { name: "Ver o que houve" }));
    expect(a.problem).toHaveBeenCalledWith(bad);
  });

  it("'Retomar todas' resumes every folder, and names the ones that failed", async () => {
    const paused = ["f", "g"].map((id) => ({ ...folder, id, label: id.toUpperCase(), health: { kind: "paused" as const } }));
    const ui = inRole("personal", { role: "personal" }, <ToastProvider><OverviewView overview={ov({ devices: [peer], folders: paused })} profile={null} conflicts={[]} actions={actions()} /></ToastProvider>);
    invoke.mockClear();
    invoke.mockRejectedValueOnce("sem resposta");
    fireEvent.click(ui.getByRole("button", { name: "Retomar todas" }));
    expect(await ui.findByText("Não foi possível retomar “F”. Tente de novo.")).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith("set_folder_paused", { folderId: "g", paused: false });
  });

  it("the first folder is offered once, by the guide", () => {
    const ui = inRole("personal", { role: "personal" }, <OverviewView overview={ov({ devices: [peer] })} profile={null} conflicts={[]} actions={actions()} />);
    expect(ui.getAllByRole("button", { name: /Adicionar pasta/ })).toHaveLength(1);
  });

  it("a team computer waiting for approval is not invited to redo anything", () => {
    const hub = { ...peer, name: "MacBook da Central", connected: false, lastSeen: null };
    const ui = inRole("member", { role: "member", hubName: "MacBook da Central", joining: { code: "K7Q2-M9XD", originalName: "Notebook" } }, <OverviewView overview={ov({ devices: [hub] })} profile={null} conflicts={[]} actions={actions()} />);
    expect(ui.getByRole("heading", { name: "Esperando a central aprovar este computador." })).toBeTruthy();
    expect(ui.queryByRole("button", { name: "Colar convite" })).toBeNull();
    expect(ui.container.querySelector("#convite")).toBeNull();
  });
});

describe("conflict choices", () => {
  it("say what happens to each version before the click", async () => {
    const { Conflicts } = await import("./Conflicts");
    const all: FolderConflicts[] = [{ folderId: "f", label: "Contratos", truncated: false, conflicts: [{ conflictPath: "Contrato Silva.sync-conflict-x.docx", originalPath: "Contrato Silva.docx", deviceShortId: "WINCASA", when: "2026-11-30 10:00:00", conflictModified: 1795939200, originalModified: null, conflictSize: 2048, originalSize: 1024 }] }];
    const ui = render(<Conflicts all={all} overview={ov({ devices: [peer] })} onChange={() => {}} />);
    const keepBoth = await ui.findByRole("button", { name: "Manter as duas" });
    expect(keepBoth.getAttribute("aria-describedby")).toBeTruthy();
    expect(ui.getByText(/A outra versão \(2 KB\) vai para o histórico de versões da pasta\./)).toBeTruthy();
    expect(ui.getByText(/A versão atual \(1 KB\) vai para o histórico de versões da pasta\./)).toBeTruthy();
    expect(ui.getByText(/fica ao lado de “Contrato Silva\.docx”, com “\(outra versão …\)” no nome\. Nada vai para o histórico\./)).toBeTruthy();
  });
});

describe("after keeping both versions", () => {
  it("offers to show the copy in the file manager, inside its folder", async () => {
    const { Conflicts } = await import("./Conflicts");
    const { ToastProvider } = await import("./Toasts");
    const all: FolderConflicts[] = [{ folderId: "f", label: "Contratos", truncated: false, conflicts: [{ conflictPath: "Contrato Silva.sync-conflict-x.docx", originalPath: "Contrato Silva.docx", deviceShortId: "WINCASA", when: "2026-11-30 10:00:00", conflictModified: 1795939200, originalModified: null, conflictSize: 2048, originalSize: 1024 }] }];
    const ui = render(
      <ToastProvider>
        <Conflicts all={all} overview={ov({ devices: [peer] })} onChange={() => {}} />
      </ToastProvider>,
    );
    fireEvent.click(await ui.findByRole("button", { name: "Manter as duas" }));
    const show = await ui.findByRole("button", { name: /^Mostrar no (Finder|Explorer)$/ });
    expect(ui.getByText(/está ao lado de "Contrato Silva\.docx"/)).toBeTruthy();
    fireEvent.click(show);
    expect(invoke).toHaveBeenCalledWith("reveal_file", { folderId: "f", path: "Contrato Silva (outra versão 2026-11-30).docx" });
    await waitFor(() => expect(ui.queryByRole("button", { name: /^Mostrar no/ })).toBeNull());
  });
});

describe("acessar de qualquer lugar", () => {
  it("checks the PC first, then opens its screen", async () => {
    const ui = inRole("hub", { role: "hub" }, <ComputersView overview={ov({ devices: [peer] })} actions={actions()} />);
    fireEvent.click(ui.getByRole("button", { name: "Acessar PC-de-Casa de qualquer lugar" }));
    const dialog = await ui.findByRole("dialog", { name: "Acessar PC-de-Casa" });
    await waitFor(() => expect(dialog.textContent).toContain("Pronto: dá para ver e usar a tela de PC-de-Casa agora."));
    expect(dialog.textContent).toContain("Área de Trabalho Remota respondeu");
    fireEvent.click(ui.getByRole("button", { name: "Ver e usar a tela" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("open_screen", { deviceId: peer.id }));
  });

  it("is not offered on a team computer", () => {
    const ui = inRole("member", { role: "member", hubName: "Central" }, <ComputersView overview={ov({ devices: [peer] })} actions={actions()} />);
    expect(ui.queryByRole("button", { name: /^Acessar/ })).toBeNull();
  });
});

describe("dar o nome de quem usa", () => {
  it("renames a team computer from its card menu", async () => {
    const a = actions();
    const ui = inRole("hub", { role: "hub" }, <ComputersView overview={ov({ devices: [peer] })} actions={a} />);
    fireEvent.click(ui.getByRole("button", { name: "Ações para PC-de-Casa" }));
    fireEvent.click(await ui.findByRole("menuitem", { name: "Dar o nome de quem usa…" }));
    const input = await ui.findByLabelText("Nome");
    fireEvent.change(input, { target: { value: "Bruno (estagiário)" } });
    fireEvent.click(ui.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("rename_device", { deviceId: peer.id, name: "Bruno (estagiário)" }));
  });
});

describe("já chegou?", () => {
  it("the reach line opens every computer's state, with the answer first", async () => {
    const off = { ...peer, connected: false, lastSeen: "2026-11-30T08:00:00Z" };
    const f: FolderView = { ...folder, label: "Contratos", peers: [{ deviceId: off.id, name: off.name, connected: false, completion: 100, accepted: true, paused: false, stalled: false }] };
    const ui = inRole("personal", { role: "personal" }, <OverviewView overview={ov({ devices: [off], folders: [f] })} profile={{ user: "ana", os: "macos", version: "0" }} conflicts={[]} actions={actions()} />);
    fireEvent.click(ui.getByRole("button", { name: /Ver “Contratos” em cada computador/ }));
    const dialog = await ui.findByRole("dialog", { name: "“Contratos” em cada computador" });
    expect(dialog.textContent).toContain("Ainda não dá para continuar em PC-de-Casa.");
    expect(dialog.textContent).toContain("Sem confirmação (desligado ou sem rede)");
    expect(dialog.textContent).toContain("Em dia");
  });
});

