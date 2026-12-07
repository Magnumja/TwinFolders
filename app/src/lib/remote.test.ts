import { describe, expect, it } from "vitest";
import { remoteSteps, type RemoteCheck } from "./remote";

const ready: RemoteCheck = { problem: null, name: "PC-Escritorio", found: true, online: true, os: "windows", user: "ana", screen: true, terminal: false, viewer: true };

describe("acessar de qualquer lugar", () => {
  it("is ready when the PC answers and the viewer is installed", () => {
    const r = remoteSteps(ready);
    expect(r.canScreen).toBe(true);
    expect(r.canTerminal).toBe(false);
    expect(r.answer).toBe("Pronto: dá para ver e usar a tela de PC-Escritorio agora.");
    expect(r.steps.map((s) => s.tone)).toEqual(["ok", "ok", "ok", "ok", "muted"]);
  });

  it("says the first thing that blocks, in order", () => {
    expect(remoteSteps({ ...ready, problem: "o Tailscale não está instalado neste computador." }).answer).toBe("Ainda não dá: este computador está fora da rede privada.");
    expect(remoteSteps({ ...ready, online: false, screen: null, terminal: null }).answer).toBe("Ainda não dá: PC-Escritorio está desligado, dormindo ou sem internet.");
    const closed = remoteSteps({ ...ready, screen: false });
    expect(closed.steps[2].detail).toMatch(/remote-desktop-windows\.ps1/);
    expect(closed.answer).toBe("Ainda não dá: a Área de Trabalho Remota de PC-Escritorio não respondeu.");
    expect(remoteSteps({ ...ready, viewer: false }).answer).toBe("Ainda não dá: falta o Windows App neste Mac.");
    expect(remoteSteps({ ...ready, found: false, online: false, screen: null }).canScreen).toBe(false);
  });

  it("explains screen sharing on a Mac and unsupported systems", () => {
    expect(remoteSteps({ ...ready, os: "macOS", screen: false, viewer: null }).steps[2].detail).toMatch(/Compartilhamento de Tela/);
    const linux = remoteSteps({ ...ready, os: "linux", screen: null, viewer: null });
    expect(linux.canScreen).toBe(false);
    expect(linux.answer).toBe("Ver a tela de PC-Escritorio não está disponível.");
  });
});
