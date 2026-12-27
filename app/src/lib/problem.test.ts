import { describe, expect, it } from "vitest";
import { errorLine, fileProblem, folderProblem } from "./problem";

describe("folder and file problems", () => {
  // The first two are the exact words of Syncthing 2.1.7 (see core/tests/two_nodes.rs).
  it("explains what a real Syncthing says", () => {
    expect(folderProblem("folder marker missing (this indicates potential data loss, search docs/forum to get information about how to proceed)").title).toBe("A pasta não está completa");
    expect(fileProblem("syncing: delete dir: directory has been deleted on a remote device but contains ignored files (see ignore documentation for (?d) prefix)")?.title).toMatch(/arquivos ignorados aqui/);
    expect(folderProblem("folder path missing").title).toBe("A pasta não foi encontrada");
    expect(fileProblem("open /x/a.docx: permission denied")?.title).toBe("Sem permissão para gravar");
    expect(fileProblem("syncing: pull: connection closed")?.title).toBe("O computador que tem a versão nova está desligado");
    expect(fileProblem("write: no space left on device")?.title).toBe("O disco está cheio");
  });

  it("never invents a reason it does not know", () => {
    expect(fileProblem("something new")).toBeNull();
    expect(folderProblem("something new").fix).toMatch(/mensagem original/);
  });

  it("separates a stopped folder from a few failed files", () => {
    expect(errorLine({ kind: "error", message: "", files: 1 })).toBe("1 arquivo não pôde ser atualizado");
    expect(errorLine({ kind: "error", message: "", files: 3 })).toBe("3 arquivos não puderam ser atualizados");
    expect(errorLine({ kind: "error", message: "folder path missing", files: 0 })).toBe("A pasta não foi encontrada");
  });
});
