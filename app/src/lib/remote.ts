/** main.rs RemoteCheck: what "Acessar" can do right now. */
export interface RemoteCheck {
  problem: string | null;
  name: string;
  found: boolean;
  online: boolean;
  os: string;
  user: string;
  screen: boolean | null;
  terminal: boolean | null;
  viewer: boolean | null;
}

export type StepTone = "ok" | "wait" | "muted";
export interface Step {
  tone: StepTone;
  title: string;
  detail: string;
  /** For a blocking step: the reason, as it reads after "Ainda não dá: ". */
  why?: string;
}

const isWin = (os: string) => os.toLowerCase() === "windows";
const isMac = (os: string) => os.toLowerCase() === "macos";

/**
 * The checklist before connecting, in the order things depend on each other:
 * this computer on the private network, the other one on and reachable, its
 * screen access answering, the viewer app here, and (optional) the terminal.
 */
export function remoteSteps(c: RemoteCheck): { steps: Step[]; canScreen: boolean; canTerminal: boolean; answer: string } {
  const steps: Step[] = [];
  steps.push(
    c.problem
      ? { tone: "wait", title: "Este computador está fora da rede privada", why: "este computador está fora da rede privada", detail: `${c.problem.charAt(0).toUpperCase()}${c.problem.slice(1)}` }
      : { tone: "ok", title: "Este computador está na rede privada", detail: "Tailscale conectado: funciona de casa, de viagem ou de qualquer lugar com internet." },
  );
  const reachable = !c.problem && c.found && c.online;
  steps.push(
    !c.found
      ? { tone: "wait", title: `${c.name} não aparece na rede privada`, why: `${c.name} não aparece na rede privada`, detail: "Instale o Tailscale nele e entre com a mesma conta do escritório." }
      : !c.online
        ? { tone: "wait", title: `${c.name} está desligado, dormindo ou sem internet`, why: `${c.name} está desligado, dormindo ou sem internet`, detail: "Ele precisa estar ligado e conectado. Deixe-o configurado para não dormir (Energia, no Windows) se for acessá-lo de fora." }
        : { tone: "ok", title: `${c.name} está ligado e alcançável agora`, detail: "A conexão vai direto entre os dois computadores, criptografada. Nada fica aberto na internet." },
  );
  const what = isWin(c.os) ? "Área de Trabalho Remota" : isMac(c.os) ? "Compartilhamento de Tela" : null;
  // "a Área de Trabalho Remota" / "o Compartilhamento de Tela"
  if (!what) steps.push({ tone: "muted", title: "Ver a tela não está disponível para este sistema", detail: c.os ? `Sistema: ${c.os}.` : "Não foi possível saber o sistema dele." });
  else if (c.screen === true) steps.push({ tone: "ok", title: `${what} respondeu`, detail: `Você vai entrar com a conta “${c.user}” e a senha dela nesse computador.` });
  else if (c.screen === false)
    steps.push({
      tone: "wait",
      title: `${what} não respondeu`,
      why: `${isWin(c.os) ? "a" : "o"} ${what} de ${c.name} não respondeu`,
      detail: isWin(c.os)
        ? "No PC (Windows Pro, Enterprise ou Education), rode uma vez scripts/remote-desktop-windows.ps1 como administrador. O Windows Home não aceita."
        : "No outro Mac: Ajustes do Sistema → Geral → Compartilhamento → ligue Compartilhamento de Tela.",
    });
  else steps.push({ tone: "muted", title: `${what}: confere quando ele estiver alcançável`, detail: "Isso é testado de verdade assim que ele aparecer ligado." });
  if (c.viewer === true) steps.push({ tone: "ok", title: "Windows App instalado neste Mac", detail: "É o app da Microsoft que mostra a tela do PC." });
  if (c.viewer === false) steps.push({ tone: "wait", title: "Falta o Windows App neste Mac", why: "falta o Windows App neste Mac", detail: "Instale o Windows App (da Microsoft, grátis na App Store) e verifique de novo." });
  const canScreen = reachable && c.screen === true && c.viewer !== false;
  const canTerminal = reachable && c.terminal === true;
  if (c.terminal === true) steps.push({ tone: "ok", title: "Terminal (SSH) pronto", detail: `Entra como “${c.user}”.` });
  else if (c.terminal === false) steps.push({ tone: "muted", title: "Terminal não configurado (opcional)", detail: "Só para quem usa linha de comando: veja Acesso remoto (SSH) nesta tela." });
  const firstProblem = steps.find((s) => s.tone === "wait");
  const answer = canScreen ? `Pronto: dá para ver e usar a tela de ${c.name} agora.` : firstProblem ? `Ainda não dá: ${firstProblem.why ?? firstProblem.title}.` : `Ver a tela de ${c.name} não está disponível.`;
  return { steps, canScreen, canTerminal, answer };
}
