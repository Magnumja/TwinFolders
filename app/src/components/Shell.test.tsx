import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type { Overview, Workspace } from "../types";
import type { Role } from "../types";

vi.mock("@tauri-apps/plugin-autostart", () => ({ enable: vi.fn(), disable: vi.fn(), isEnabled: async () => false }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

const { Sidebar } = await import("./Shell");
const { RoleContext } = await import("./Team");
const { WorkspaceContext } = await import("./Invite");

const overview = { myId: "X", myName: "note-ana", devices: [], folders: [], pendingDevices: [], pendingFolders: [] } as unknown as Overview;

afterEach(cleanup);

function renderWith(role: Role, ws: Workspace) {
  return render(
    <WorkspaceContext.Provider value={{ ws, reload: () => {} }}>
      <RoleContext.Provider value={role}>
        <Sidebar overview={overview} profile={null} view="overview" conflicts={0} onSelect={() => {}} onPreferences={() => {}} />
      </RoleContext.Provider>
    </WorkspaceContext.Provider>,
  );
}

describe("Sidebar privacy note", () => {
  it("tells an employee's computer that the central sees the folders' activity", () => {
    const ui = renderWith("member", { role: "member", hubName: "Mac da Ana" });
    expect(ui.getByText("Computador do escritório")).toBeTruthy();
    expect(ui.getByText(/central \(Mac da Ana\) vê a atividade das pastas sincronizadas/)).toBeTruthy();
  });

  it("shows the plain privacy note when it is not an office computer", () => {
    const ui = renderWith("personal", { role: "personal" });
    expect(ui.getByText("Só entre seus computadores.")).toBeTruthy();
  });
});

describe("Sidebar status without an overview", () => {
  it("never says 'not paired' when the pairing is unknown", () => {
    const ui = render(<Sidebar overview={null} profile={null} view="overview" conflicts={0} onSelect={() => {}} onPreferences={() => {}} status="notRunning" />);
    expect(ui.getByText("Fora do ar")).toBeTruthy();
    expect(ui.queryByText("Ainda não pareado")).toBeNull();
  });
});
