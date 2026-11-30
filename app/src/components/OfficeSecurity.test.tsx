import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type { Overview } from "../types";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

const { OfficeSecurity } = await import("./OfficeSecurity");

const overview = {
  myId: "MAC",
  myName: "mac-ana",
  devices: [
    { id: "NOTE1AA-BBBBBBB", name: "note-ana", connected: true, paused: false, address: "tcp://100.1.1.1:22000", lastSeen: null, inRate: 0, outRate: 0 },
  ],
  folders: [],
  pendingDevices: [],
  pendingFolders: [],
} as unknown as Overview;

afterEach(() => {
  cleanup();
  invoke.mockReset();
});

describe("OfficeSecurity", () => {
  it("shows this computer's protection and admits it can't read remote encryption", async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_security") {
        return [
          { id: "disk", ok: true, title: "", detail: "" },
          { id: "gui", ok: false, title: "", detail: "" },
        ];
      }
      return []; // get_activity
    });
    const ui = render(<OfficeSecurity overview={overview} role="hub" />);
    expect(await ui.findByText("Segurança do escritório")).toBeTruthy();
    // this computer, as the central
    expect(ui.getByText("mac-ana")).toBeTruthy();
    expect(ui.getByText("Central")).toBeTruthy();
    // a team computer
    expect(ui.getByText("note-ana")).toBeTruthy();
    expect(ui.getByText("Equipe")).toBeTruthy();
    // one failing local check → "needs attention"
    expect(await ui.findByText(/1 item a corrigir/)).toBeTruthy();
    // remote encryption is not read from here
    expect(ui.getByText("no próprio computador")).toBeTruthy();
    expect(ui.getByText(/1 de 1 computador online/)).toBeTruthy();
  });
});
