// The owner's password, seen from the screen: what a team computer may do,
// what it is asked, and what the central is told.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import type { LockView, Overview, Role } from "../types";

let role: Role;
let password: string | null;
let lock: LockView;
let overview: Overview;
const listeners = new Map<string, () => void>();
const BLOCKED = "[bloqueado] Este computador é protegido pela central.";
const later = () => Math.floor(Date.now() / 1000) + 600;

const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>): Promise<unknown> => {
  switch (cmd) {
    case "get_overview": return { status: "ok", overview: structuredClone(overview) };
    case "get_profile": return { user: "bruno", os: "windows", version: "0.1.1" };
    case "get_workspace": return role === "member" ? { role, hubId: "HUB", hubName: "Mac da Ana" } : { role };
    case "get_lock": return { ...lock };
    case "unlock":
      if (args?.password !== password) throw "Senha errada.";
      lock = { ...lock, locked: false, unlockedUntil: later() };
      return { ...lock };
    case "relock":
      lock = { ...lock, locked: true, unlockedUntil: null };
      return { ...lock };
    case "set_owner_password":
      password = args?.password as string | null;
      lock = { ...lock, hasPassword: password !== null };
      return { ...lock };
    case "set_folder_paused":
    case "set_ignores":
    case "set_autostart":
      if (lock.locked && args?.paused !== false) throw BLOCKED;
      return cmd === "set_ignores" ? { lines: [], error: null } : null;
    case "get_ignores": return { lines: ["*.tmp"], error: null };
    case "get_autostart": return true;
    case "create_invite": return "twinfolders-convite:ABC";
    case "read_invite": return { hubId: "HUB", hubName: "Mac da Ana", expires: later(), protected: true };
    case "list_invites": return { open: [], matches: {} };
    case "get_remote_access": return { problem: null, machines: [] };
    default: return [];
  }
});
vi.mock("@tauri-apps/api/core", () => ({ invoke: (cmd: string, args?: Record<string, unknown>) => invoke(cmd, args) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, fn: () => void) => {
    listeners.set(name, fn);
    return () => {};
  },
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: async () => true, open: async () => null }));

const { default: App } = await import("../App");
const { JoinInvite } = await import("./Invite");

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
beforeEach(() => {
  role = "member";
  password = "segredo-do-dono";
  lock = { hasPassword: true, locked: true, unlockedUntil: null, byAdmin: false, canProtect: false };
  const peer = { id: "HUB", name: "Mac da Ana", connected: true, paused: false, address: "", lastSeen: "2026-11-30T10:00:00Z", inRate: 0, outRate: 0 };
  overview = {
    myId: "NOTE-A", myName: "Notebook", devices: [peer], pendingDevices: [], pendingFolders: [],
    folders: [{ id: "f", label: "Contratos", path: "/x", health: { kind: "upToDate" }, needBytes: 0, globalBytes: 1, lastSync: null, peers: [{ deviceId: "HUB", name: peer.name, connected: true, completion: 100, accepted: true, paused: false, stalled: false }] }],
  };
  invoke.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const called = (cmd: string) => invoke.mock.calls.filter(([c]) => c === cmd);
type Ui = ReturnType<typeof render>;
async function pick(ui: Ui, item: string) {
  fireEvent.click(await ui.findByRole("button", { name: "Mais ações para a pasta Contratos" }));
  fireEvent.click(await ui.findByRole("menuitem", { name: item }));
}
const passwordDialog = (ui: Ui) => ui.findByRole("dialog", { name: "Protegido pela central" });
async function unlock(ui: Ui, text = "segredo-do-dono") {
  const field = within(await passwordDialog(ui)).getByLabelText("Senha");
  fireEvent.change(field, { target: { value: text } });
  fireEvent.submit(field.closest("form")!);
}

describe("a locked team computer", () => {
  it("asks for the password before pausing, then pauses", async () => {
    const ui = render(<App />);
    await ui.findByRole("button", { name: "Protegido pela central" });
    await pick(ui, "Pausar sincronização");
    const dialog = await passwordDialog(ui);
    expect(dialog.textContent).toContain("Mac da Ana");
    expect(document.activeElement).toBe(within(dialog).getByLabelText("Senha"));
    expect(called("set_folder_paused")).toHaveLength(0);
    await unlock(ui);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("set_folder_paused", { folderId: "f", paused: true }));
  });

  it("does nothing when the person gives up", async () => {
    const ui = render(<App />);
    await ui.findByRole("button", { name: "Protegido pela central" });
    await pick(ui, "Parar de sincronizar");
    fireEvent.click(within(await passwordDialog(ui)).getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(ui.queryByRole("dialog")).toBeNull());
    expect(called("remove_folder")).toHaveLength(0);
  });

  it("resumes a paused folder without asking", async () => {
    overview.folders[0].health = { kind: "paused" };
    const ui = render(<App />);
    await ui.findByRole("button", { name: "Protegido pela central" });
    fireEvent.click(await ui.findByRole("button", { name: "Retomar a pasta Contratos" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("set_folder_paused", { folderId: "f", paused: false }));
    expect(ui.queryByRole("dialog")).toBeNull();
  });

  it("says the password is wrong and stays open", async () => {
    const ui = render(<App />);
    fireEvent.click(await ui.findByRole("button", { name: "Protegido pela central" }));
    await unlock(ui, "chute");
    expect((await ui.findByRole("alert")).textContent).toBe("Senha errada.");
    expect(document.activeElement).toBe(ui.getByLabelText("Senha"));
  });

  it("shows until when it is unlocked, and locks again", async () => {
    const ui = render(<App />);
    fireEvent.click(await ui.findByRole("button", { name: "Protegido pela central" }));
    await unlock(ui);
    expect(await ui.findByText(/^Desbloqueado até \d{2}:\d{2}$/)).toBeTruthy();
    fireEvent.click(ui.getByRole("button", { name: "Bloquear" }));
    expect(await ui.findByRole("button", { name: "Protegido pela central" })).toBeTruthy();
  });

  it("opens the editor only after unlocking, with the focus inside it and the page free afterwards", async () => {
    const ui = render(<App />);
    await ui.findByRole("button", { name: "Protegido pela central" });
    await pick(ui, "Arquivos ignorados");
    await passwordDialog(ui);
    expect(called("get_ignores")).toHaveLength(0);
    await unlock(ui);
    const editor = await ui.findByRole("dialog", { name: /Arquivos ignorados/ });
    await waitFor(() => expect(ui.queryByRole("dialog", { name: "Protegido pela central" })).toBeNull());
    expect(editor.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(ui.queryByRole("dialog")).toBeNull());
    expect(document.body.style.overflow).toBe("");
  });

  it("asks again if the lock closed while a form was open, keeping what was typed", async () => {
    lock = { ...lock, locked: false, unlockedUntil: later() };
    const ui = render(<App />);
    await ui.findByText(/^Desbloqueado até/);
    await pick(ui, "Arquivos ignorados");
    fireEvent.change(await ui.findByDisplayValue("*.tmp"), { target: { value: "*.bak" } });
    lock = { ...lock, locked: true, unlockedUntil: null };
    fireEvent.click(ui.getByRole("button", { name: "Salvar" }));
    await passwordDialog(ui);
    expect(document.body.textContent).not.toContain("[bloqueado]");
    // Escape closes only the dialog on top
    fireEvent.keyDown(window, { key: "Escape" });
    expect(await ui.findByText(/Este computador é protegido pela central\./)).toBeTruthy();
    expect(document.body.textContent).not.toContain("[bloqueado]");
    expect(ui.getByDisplayValue("*.bak")).toBeTruthy();
    await waitFor(() => expect(ui.queryByRole("dialog", { name: "Protegido pela central" })).toBeNull());
    fireEvent.click(ui.getByRole("button", { name: "Salvar" }));
    await unlock(ui);
    await waitFor(() => expect(called("set_ignores")).toHaveLength(3));
    expect(called("set_ignores")[2][1]).toEqual({ folderId: "f", text: "*.bak" });
  });

  it("asks when somebody picks Sair in the tray", async () => {
    const ui = render(<App />);
    await ui.findByRole("button", { name: "Protegido pela central" });
    act(() => listeners.get("lock-needed")!());
    expect((await passwordDialog(ui)).textContent).toContain("escolha Sair do TwinFolders de novo");
  });

  it("asks before turning off opening at login", async () => {
    const ui = render(<App />);
    await ui.findByRole("button", { name: "Protegido pela central" });
    fireEvent.click(ui.getByRole("button", { name: "Preferências" }));
    const toggle = await ui.findByRole("checkbox", { name: /Abrir ao entrar/ });
    await waitFor(() => expect((toggle as HTMLInputElement).checked).toBe(true));
    fireEvent.click(toggle);
    await unlock(ui);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("set_autostart", { on: false }));
  });

  it("keeps the typed password through the panel's refreshes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const ui = render(<App />);
    fireEvent.click(await ui.findByRole("button", { name: "Protegido pela central" }));
    const field = within(await passwordDialog(ui)).getByLabelText("Senha") as HTMLInputElement;
    fireEvent.change(field, { target: { value: "seg" } });
    const before = called("get_overview").length;
    await act(() => vi.advanceTimersByTimeAsync(7000));
    expect(called("get_overview").length).toBeGreaterThan(before);
    expect(field.value).toBe("seg");
    expect(document.activeElement).toBe(field);
  });
});

describe("password in Preferências", () => {
  const open = async (ui: Ui) => fireEvent.click(await ui.findByRole("button", { name: "Preferências" }));

  it("the central creates it by typing it twice", async () => {
    role = "hub";
    password = null;
    lock = { ...lock, hasPassword: false, locked: false };
    const ui = render(<App />);
    await open(ui);
    fireEvent.click(await ui.findByRole("button", { name: "Criar senha" }));
    const set = (label: RegExp, value: string) => fireEvent.change(ui.getByLabelText(label), { target: { value } });
    set(/^Senha \(/, "escritorio1");
    set(/^Repita/, "escritorio2");
    fireEvent.click(ui.getByRole("button", { name: "Criar senha" }));
    expect((await ui.findByRole("alert")).textContent).toContain("diferentes");
    expect(called("set_owner_password")).toHaveLength(0);
    set(/^Repita/, "escritorio1");
    fireEvent.click(ui.getByRole("button", { name: "Criar senha" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("set_owner_password", { current: null, password: "escritorio1" }));
    expect(await ui.findByRole("button", { name: "Remover senha" })).toBeTruthy();
  });

  it("offers no change once the Windows administrator protects the computer", async () => {
    lock = { ...lock, byAdmin: true };
    const ui = render(<App />);
    await open(ui);
    expect(await ui.findByText(/O administrador do Windows também protege/)).toBeTruthy();
    expect(ui.queryByRole("button", { name: "Colar convite novo" })).toBeNull();
  });

  it("does not exist on a personal computer", async () => {
    role = "personal";
    lock = { ...lock, hasPassword: false, locked: false };
    const ui = render(<App />);
    await open(ui);
    await ui.findByText("Segurança deste computador");
    expect(ui.queryByRole("button", { name: "Criar senha" })).toBeNull();
  });
});

describe("a team computer's password comes from the central", () => {
  it("offers a new invite instead of a password form, and says the folders stay", async () => {
    const ui = render(<App />);
    await ui.findByRole("button", { name: "Protegido pela central" });
    fireEvent.click(ui.getByRole("button", { name: "Preferências" }));
    fireEvent.click(await ui.findByRole("button", { name: "Colar convite novo" }));
    expect(ui.queryByRole("button", { name: /Trocar senha|Criar senha/ })).toBeNull();
    await unlock(ui);
    const dialog = await ui.findByRole("dialog", { name: "Colar convite novo" });
    expect(dialog.textContent).toContain("As pastas que já estão neste computador continuam nele.");
    fireEvent.change(within(dialog).getByLabelText("Convite da central"), { target: { value: "twinfolders-convite:ABC" } });
    fireEvent.click(await within(dialog).findByRole("button", { name: "Usar este convite" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("join_with_invite", { text: "twinfolders-convite:ABC" }));
  });

  it("the central is told that leaving the role deletes the password", async () => {
    role = "hub";
    lock = { ...lock, locked: false };
    const ui = render(<App />);
    fireEvent.click(await ui.findByRole("button", { name: "Preferências" }));
    fireEvent.click(await ui.findByLabelText(/Uso pessoal/));
    expect(ui.getByText(/A senha dos computadores do time é apagada daqui/)).toBeTruthy();
  });
});

describe("invites", () => {
  it("warn the central that there is no password, and create it right there", async () => {
    role = "hub";
    password = null;
    lock = { ...lock, hasPassword: false, locked: false };
    overview = { ...overview, devices: [], folders: [] };
    const ui = render(<App />);
    fireEvent.click(await ui.findByRole("button", { name: "Convidar computador" }));
    expect(await ui.findByText("Falta criar a senha dos computadores do time")).toBeTruthy();
    // still allowed without one
    fireEvent.click(ui.getByRole("button", { name: "Gerar convite" }));
    expect(await ui.findByLabelText("Convite")).toBeTruthy();
    fireEvent.click(ui.getByRole("button", { name: "Criar senha agora" }));
    fireEvent.change(ui.getByLabelText(/^Senha \(/), { target: { value: "escritorio1" } });
    fireEvent.change(ui.getByLabelText(/^Repita/), { target: { value: "escritorio1" } });
    fireEvent.click(ui.getByRole("button", { name: "Criar senha" }));
    await waitFor(() => expect(ui.queryByText("Falta criar a senha dos computadores do time")).toBeNull());
    // the invite made before does not carry the password
    await waitFor(() => expect(ui.queryByLabelText("Convite")).toBeNull(), { timeout: 4000 }); // exit animation
  });

  it("tell who joins that the central's password will protect the computer", async () => {
    const ui = render(<JoinInvite onJoined={() => {}} />);
    fireEvent.change(ui.getByPlaceholderText("twinfolders-convite:…"), { target: { value: "twinfolders-convite:ABC" } });
    expect(await ui.findByText(/pedem a senha da central, e ele abre sozinho/)).toBeTruthy();
  });
});
