import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { DeviceView, Overview } from "../types";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

const { ComputerDetail } = await import("./ComputerDetail");

const device = { id: "NOTE1AA-BBBBBBB", name: "note-ana", connected: true, paused: false, address: "tcp://100.1.1.1:22000", lastSeen: null, inRate: 0, outRate: 0 } as DeviceView;
const overview = {
  myId: "MAC",
  myName: "mac-ana",
  devices: [device],
  folders: [
    { id: "proj", label: "Projetos", path: "/x/Projetos", health: { kind: "upToDate" }, needBytes: 0, globalBytes: 0, lastSync: null, peers: [{ deviceId: "NOTE1AA-BBBBBBB", name: "note-ana", connected: true, completion: 100 }] },
    { id: "fin", label: "Financeiro", path: "/x/Financeiro", health: { kind: "upToDate" }, needBytes: 0, globalBytes: 0, lastSync: null, peers: [{ deviceId: "OTHER-X", name: "x", connected: true, completion: 100 }] },
  ],
  pendingDevices: [],
  pendingFolders: [],
} as unknown as Overview;

afterEach(() => {
  cleanup();
  invoke.mockReset();
});

describe("ComputerDetail", () => {
  it("lists only this computer's folders, opens one, and shows its recent activity", async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_activity") {
        return [
          { time: "2026-11-29T10:00:00Z", folderId: "proj", folderLabel: "Projetos", path: "ata.docx", action: "modified", kind: "file", by: "NOTE1AA" },
          { time: "2026-11-29T09:00:00Z", folderId: "proj", folderLabel: "Projetos", path: "outro.docx", action: "modified", kind: "file", by: "ZZZZZZZ" },
        ];
      }
      return undefined;
    });
    const ui = render(<ComputerDetail overview={overview} device={device} conn={{ tone: "ok", text: "Online" }} canRemote onClose={() => {}} />);
    // only the folder shared with THIS computer
    expect(await ui.findByText("Projetos")).toBeTruthy();
    expect(ui.queryByText("Financeiro")).toBeNull();
    // opening a document reveals its folder
    fireEvent.click(ui.getByRole("button", { name: "Abrir" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("reveal_folder", { folderId: "proj" }));
    // recent activity is only what this computer did
    expect(await ui.findByText("ata.docx")).toBeTruthy();
    expect(ui.queryByText("outro.docx")).toBeNull();
    // the central may reach into the computer
    expect(ui.getByText("Ver a tela")).toBeTruthy();
  });

  it("hides remote actions on a team computer (it cannot reach into others)", async () => {
    invoke.mockResolvedValue([]);
    const ui = render(<ComputerDetail overview={overview} device={device} conn={{ tone: "ok", text: "Online" }} canRemote={false} onClose={() => {}} />);
    expect(await ui.findByText("Projetos")).toBeTruthy();
    expect(ui.queryByText("Ver a tela")).toBeNull();
    expect(ui.queryByText("Abrir terminal")).toBeNull();
  });
});
