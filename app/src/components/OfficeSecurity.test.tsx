import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

const { OfficeSecurity } = await import("./OfficeSecurity");

afterEach(() => {
  cleanup();
  invoke.mockReset();
});

describe("OfficeSecurity", () => {
  it("shows this computer's protection and admits it can't read remote encryption", async () => {
    invoke.mockResolvedValue([
      { id: "disk", ok: true, title: "Disco criptografado", detail: "" },
      { id: "tailscale", ok: false, title: "Rede privada (Tailscale)", detail: "Desligado" },
    ]);
    const ui = render(<OfficeSecurity role="hub" />);
    // one failing local check: counted, and shown with what is wrong
    expect(await ui.findByText(/1 item a corrigir/)).toBeTruthy();
    expect(ui.getByText("Desligado")).toBeTruthy();
    expect(ui.getByRole("list", { name: "Em ordem" }).textContent).toContain("Disco criptografado");
    // remote encryption is not read from here
    expect(ui.getByText(/só pode ser conferida em cada um/)).toBeTruthy();
  });

  it("does not claim protection when nothing could be checked", async () => {
    invoke.mockRejectedValue("sem resposta");
    const ui = render(<OfficeSecurity role="personal" />);
    expect(await ui.findByText("A conferir")).toBeTruthy();
    expect(ui.queryByText("Protegido")).toBeNull();
  });
});
