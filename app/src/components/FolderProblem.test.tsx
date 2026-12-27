import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { FolderHealth, FolderView } from "../types";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
const { FolderProblem } = await import("./FolderProblem");

const folder = (health: FolderHealth) => ({ id: "f", label: "Clientes", path: "/x/Clientes", health, needBytes: 0, globalBytes: 1, peers: [], lastSync: null }) as FolderView;
const show = (health: FolderHealth) => <FolderProblem folder={folder(health)} onReveal={() => {}} onChanged={async () => {}} onClose={() => {}} />;

afterEach(() => {
  cleanup();
  invoke.mockReset();
});

it("lists the failed files, retries, and says when it is solved", async () => {
  invoke.mockImplementation(async (cmd: string) => (cmd === "get_folder_errors" ? [{ path: "a.docx", error: "permission denied" }, { path: "b.docx", error: "weird" }] : undefined));
  const ui = render(show({ kind: "error", message: "", files: 2 }));
  await waitFor(() => expect(ui.getByText("a.docx")).toBeTruthy());
  expect(ui.getByText("Sem permissão para gravar")).toBeTruthy();
  expect(ui.getByText("weird")).toBeTruthy(); // unknown reasons stay visible
  fireEvent.click(ui.getByRole("button", { name: "Tentar de novo" }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("retry_folder", { folderId: "f" }));
  ui.rerender(show({ kind: "upToDate" }));
  expect(ui.getByText(/Sem erros agora/)).toBeTruthy();
  expect(ui.queryByRole("button", { name: "Tentar de novo" })).toBeNull();
});

it("explains a stopped folder and keeps the original message", () => {
  const ui = render(show({ kind: "error", message: "folder path missing", files: 0 }));
  expect(ui.getByText("A pasta não foi encontrada")).toBeTruthy();
  expect(ui.getByText(/Mensagem do Syncthing: folder path missing/)).toBeTruthy();
  expect(invoke).not.toHaveBeenCalled();
});
