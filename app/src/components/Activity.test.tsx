import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { Overview } from "../types";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

const { ActivityView, SecurityChecklist } = await import("./Activity");

const iso = (minAgo: number) => new Date(Date.now() - minAgo * 60000).toISOString();
const overview = {
  myId: "MACANAA-B", myName: "mac-ana",
  devices: [{ id: "NOTE1AA-BBBBBBB", name: "note-ana", connected: true, paused: false, address: "", lastSeen: null, inRate: 0, outRate: 0 }],
  folders: [{ id: "proj", label: "Projetos" }], pendingDevices: [], pendingFolders: [],
} as unknown as Overview;

afterEach(() => {
  cleanup();
  invoke.mockReset();
});

describe("ActivityView", () => {
  it("shows who changed what and filters by computer", async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_activity") return [
        { time: iso(5), folderId: "proj", folderLabel: "Projetos", path: "orcamento.xlsx", action: "modified", kind: "file", by: "NOTE1AA" },
        { time: iso(30), folderId: "proj", folderLabel: "Projetos", path: "ata.docx", action: "deleted", kind: "file" },
      ];
      return [];
    });
    const ui = render(<ActivityView overview={overview} />);
    fireEvent.click(ui.getByRole("tab", { name: "Cada mudança" }));
    expect(await ui.findByText("orcamento.xlsx")).toBeTruthy();
    expect(ui.getByText("apagou")).toBeTruthy();
    expect(ui.getByText(/1 mudança · há 5 min/)).toBeTruthy();
    fireEvent.click(ui.getByRole("button", { name: /note-ana/ }));
    await waitFor(() => expect(ui.queryByText("ata.docx")).toBeNull()); // exit animation
    expect(ui.getByText("orcamento.xlsx")).toBeTruthy();
  });

  it("keeps the search when the screen is left and opened again", async () => {
    invoke.mockImplementation(async (cmd: string) => (cmd === "get_activity" ? [] : []));
    const first = render(<ActivityView overview={overview} />);
    fireEvent.click(first.getByRole("tab", { name: "Cada mudança" }));
    fireEvent.change(await first.findByLabelText("Buscar arquivo"), { target: { value: "contrato" } });
    first.unmount();
    const again = render(<ActivityView overview={overview} />);
    expect(((await again.findByLabelText("Buscar arquivo")) as HTMLInputElement).value).toBe("contrato");
    fireEvent.change(again.getByLabelText("Buscar arquivo"), { target: { value: "" } }); // leave it clean for the next test
  });

  it("tells, per person, what they worked on and when, then opens every change", async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_activity") return [
        { time: iso(5), folderId: "proj", folderLabel: "Projetos", path: "contrato.docx", action: "modified", kind: "file", by: "NOTE1AA" },
        { time: iso(10), folderId: "proj", folderLabel: "Projetos", path: "contrato.docx", action: "modified", kind: "file", by: "NOTE1AA" },
        { time: iso(15), folderId: "proj", folderLabel: "Projetos", path: "velho.txt", action: "deleted", kind: "file", by: "NOTE1AA" },
      ];
      return [];
    });
    const ui = render(<ActivityView overview={overview} />);
    fireEvent.click(ui.getByRole("tab", { name: "Por pessoa" }));
    const card = await ui.findByRole("article", { name: "note-ana" });
    expect(card.textContent).toContain("Mexeu em 2 arquivos de 1 pasta (3 mudanças, 1 apagado).");
    expect(card.textContent).toContain("Online agora");
    expect(card.textContent).toContain("alterou 2 vezes");
    // when, on hours shared by everyone
    const lanes = ui.getByRole("region", { name: "Quando trabalharam" });
    expect(lanes.textContent).toContain("note-ana");
    expect(ui.getByText(/Sem mudanças nesse período: mac-ana/)).toBeTruthy();
    expect(ui.getByText(/O que nunca aparece: a tela, sites/)).toBeTruthy();
    fireEvent.click(ui.getByRole("button", { name: "Ver cada mudança de note-ana" }));
    expect(await ui.findByText(/2 vezes desde/)).toBeTruthy();
    expect(ui.getByRole("tab", { name: "Cada mudança" }).getAttribute("aria-selected")).toBe("true");
  });

  it("shows the action log on its tab", async () => {
    invoke.mockImplementation(async (cmd: string) => (cmd === "get_audit" ? [{ at: 1795393000, action: "Computador aprovado", detail: "note-ana (NOTE1AA)" }] : []));
    const ui = render(<ActivityView overview={overview} />);
    fireEvent.click(ui.getByRole("tab", { name: "Ações neste computador" }));
    expect(await ui.findByText("Computador aprovado")).toBeTruthy();
  });
});

describe("SecurityChecklist", () => {
  it("marks each check as ok, attention or unknown", async () => {
    invoke.mockResolvedValue([
      { id: "disk", ok: false, title: "Disco criptografado (BitLocker)", detail: "Ligue o BitLocker" },
      { id: "local-only", ok: true, title: "Painel só neste computador", detail: "" },
      { id: "tailscale", ok: null, title: "Rede privada (Tailscale)", detail: "Não instalado" },
    ]);
    const ui = render(<SecurityChecklist />);
    const disk = (await ui.findByText("Disco criptografado (BitLocker)")).closest("li")!;
    expect(disk.className).toBe("check-bad");
    expect(ui.getByText("Painel só neste computador").closest("li")!.className).toBe("check-ok");
    expect(ui.getByText("Rede privada (Tailscale)").closest("li")!.className).toBe("check-unknown");
  });
});
