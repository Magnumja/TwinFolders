"use client";
import { useState, type ReactNode } from "react";
import { invoke } from "../lib/invoke";
import { AnimatePresence, motion } from "motion/react";
import type { Overview, Role, View } from "../types";
import { idGroups, looksLikeId, pairingStage, type PairingStage } from "../lib/pairing";
import { shortId } from "../lib/format";
import { parseInviteTag } from "../lib/invite";
import { motionTokens } from "../lib/motion-tokens";
import { useToast } from "./Toasts";
import { IconCopy, IconPlus, Tabs } from "./ui";
import { JoinInvite } from "./Invite";
import { useRole } from "./Team";

function CopyId({ id, label = "Copiar o ID deste computador" }: { id: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(id);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable: the ID is shown in full right next to it.
    }
  };
  return (
    <button className="btn" onClick={copy}>
      <IconCopy /> {copied ? "ID copiado" : label}
    </button>
  );
}

/** The ID in its 8 blocks, first one highlighted: what people compare. */
export function IdBlocks({ id }: { id: string }) {
  return (
    <span className="id-blocks" aria-label={`ID ${id}`}>
      {idGroups(id).map((g, i) => (
        <span key={i} className={i === 0 ? "first" : undefined}>{g}</span>
      ))}
    </span>
  );
}

const ID_HINT: Record<ReturnType<typeof looksLikeId>, string> = {
  empty: "São 8 blocos de 7 letras e números. Pode colar com ou sem traços.",
  short: "Parece incompleto. Copie o ID inteiro de novo.",
  long: "Tem caracteres a mais. Copie só o ID.",
  invalid: "IDs só têm letras e os números 2 a 7. Confira o que foi colado.",
  ok: "Formato certo.",
};

/** Paste the other computer's ID (and, across networks, its address). */
export function AddDeviceForm({ onDone }: { onDone: () => void }) {
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [farAway, setFarAway] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const shape = looksLikeId(id);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (shape !== "ok" || busy) return;
    setBusy(true);
    setError(null);
    try {
      const canonical = await invoke<string>("add_device", { deviceId: id, name, address: farAway ? address : "" });
      toast("ok", `Pedido enviado para ${name.trim() || shortId(canonical)}. Agora aprove no outro computador.`);
      setId("");
      setName("");
      setAddress("");
      onDone();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="add-device" onSubmit={submit}>
      <label className="field">
        <span className="field-label">ID do outro computador</span>
        <input
          value={id}
          onChange={(e) => {
            setId(e.target.value);
            setError(null);
          }}
          placeholder="XXXXXXX-XXXXXXX-XXXXXXX-…"
          spellCheck={false}
          autoCapitalize="characters"
          autoComplete="off"
          aria-describedby="id-hint"
          className={shape === "ok" ? "valid" : shape === "empty" ? "" : "warn"}
        />
        <span id="id-hint" className={`hint hint-${shape}`}>{ID_HINT[shape]}</span>
      </label>
      <label className="field">
        <span className="field-label">Como chamar esse computador (opcional)</span>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: PC do escritório" maxLength={60} />
      </label>
      <label className="check">
        <input type="checkbox" checked={farAway} onChange={(e) => setFarAway(e.target.checked)} />
        <span>
          Os dois estão em redes diferentes
          <span className="hint block">Na mesma casa ou escritório, deixe desmarcado: eles se encontram sozinhos.</span>
        </span>
      </label>
      <AnimatePresence initial={false}>
        {farAway && (
          <motion.label
            className="field"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: motionTokens.duration.fast }}
          >
            <span className="field-label">Nome do outro computador no Tailscale</span>
            <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Ex.: pc-escritorio ou 100.92.8.12" spellCheck={false} />
            <span className="hint">
              Instale o Tailscale nos dois e entre com a mesma conta. O nome aparece no app do Tailscale, na lista de máquinas.
            </span>
          </motion.label>
        )}
      </AnimatePresence>
      {error && <p className="error">{error}</p>}
      <div className="actions">
        <button className="btn btn-primary" type="submit" disabled={shape !== "ok" || busy}>
          {busy ? "Enviando pedido…" : "Conectar"}
        </button>
      </div>
    </form>
  );
}

export type StepState = "done" | "current" | "next";

export function Step({ n, state, title, children }: { n: number; state: StepState; title: string; children?: ReactNode }) {
  return (
    <li className={`step step-${state}`} aria-current={state === "current" ? "step" : undefined}>
      <span className="step-mark" aria-hidden="true">{state === "done" ? "✓" : n}</span>
      <div className="step-body">
        <strong>{title}</strong>
        {state === "current" && children}
      </div>
    </li>
  );
}

const ORDER: PairingStage[] = ["start", "waitingOther", "noFolders", "done"];

/**
 * Step-by-step connection guide, driven by the real pairing state. Shown
 * until both computers are connected and share at least one folder.
 */
export function ConnectGuide({ overview, onChanged, onAddFolder, go }: { overview: Overview; onChanged: () => void; onAddFolder: () => void; go: (v: View) => void }) {
  const [path, setPath] = useState<"pair" | "invite">("pair");
  const stage = pairingStage(overview);
  if (stage === "done" || stage === "offline") return null;
  // approveHere sits at the same point as waitingOther (step 3).
  const at = ORDER.indexOf(stage === "approveHere" ? "waitingOther" : stage);
  const s = (i: number): StepState => (i < at ? "done" : i === at ? "current" : "next");
  const me = overview.myName || "este computador";
  return (
    <section className="panel guide" aria-label="Conectar os dois computadores">
      <div className="panel-head">
        <div>
          <h2>Conectar os dois computadores</h2>
          <p className="sub">Você faz isso uma vez. Depois, tudo sincroniza sozinho sempre que os dois estiverem ligados.</p>
        </div>
      </div>
      {/* Two ways in, both visible from the start: pairing my own computers, or an office invite. */}
      {stage === "start" && (
        <div className="guide-paths">
          <Tabs
            label="Como você vai começar"
            items={[
              { id: "pair" as const, label: "Conectar meus computadores" },
              { id: "invite" as const, label: "Recebi um convite" },
            ]}
            value={path}
            onChange={setPath}
            layoutId="guide-path"
          />
        </div>
      )}
      {stage === "start" && path === "invite" ? (
        <div className="invite-body">
          <p className="sub">Cole o convite que a central do escritório enviou. Depois de enviar, quem cuida da central confere este computador e aprova a entrada.</p>
          <JoinInvite onJoined={onChanged} />
        </div>
      ) : (
      <ol className="steps-guide">
        <Step n={1} state="done" title="Abra o TwinFolders nos dois computadores" />
        <Step n={2} state={s(0)} title="Cole aqui o ID do outro computador">
          <p className="step-text">
            No outro computador, abra <b>Computadores</b> e clique em <b>Copiar meu ID</b>. Mande para você mesmo (mensagem, e-mail ou AirDrop) e cole abaixo.
          </p>
          <AddDeviceForm onDone={onChanged} />
          <div className="alt">
            <p className="step-text">Prefere fazer pelo outro lado? Copie o ID daqui e cole lá, no mesmo lugar.</p>
            <IdBlocks id={overview.myId} />
            <CopyId id={overview.myId} />
          </div>
        </Step>
        <Step n={3} state={s(1)} title={stage === "approveHere" ? "Aprove o pedido aqui" : "Aprove o pedido no outro computador"}>
          {stage === "approveHere" ? (
            <>
              <p className="step-text">
                {parseInviteTag(overview.pendingDevices[0].name).name || "Um computador"} pediu para se conectar. Confira se o ID começa com{" "}
                <b>{shortId(overview.pendingDevices[0].deviceId)}</b> (no outro computador, em Computadores) e aprove.
              </p>
              <button className="btn btn-primary" onClick={() => go("pending")}>Ver o pedido</button>
            </>
          ) : (
            <>
              <p className="step-text">
                No outro computador aparece <b>“{me} quer se conectar”</b> em Pendências. Confira se o ID começa com <b>{shortId(overview.myId)}</b> e aprove. Esta tela atualiza sozinha.
              </p>
              <details className="trouble">
                <summary>Não apareceu nada no outro?</summary>
                <ul>
                  <li>Os dois precisam estar ligados, com o TwinFolders aberto.</li>
                  <li>Em redes diferentes, use o Tailscale nos dois e informe o nome do outro computador ao conectar.</li>
                  <li>Confira se o ID foi colado inteiro, do computador certo.</li>
                </ul>
              </details>
            </>
          )}
        </Step>
        <Step n={4} state={s(2)} title="Escolha a primeira pasta">
          <p className="step-text">
            Escolha uma pasta deste computador. O outro recebe um pedido em Pendências e decide onde guardar. A partir daí, a pasta fica igual nos dois.
          </p>
          <button className="btn btn-primary" onClick={onAddFolder}><IconPlus /> Adicionar pasta</button>
        </Step>
      </ol>
      )}
    </section>
  );
}

/* ---------- "Como funciona" ---------- */

/** Without `roles`, the answer holds for the owner's computers (personal and central). */
const OWNER: Role[] = ["personal", "hub"];
const FAQ: { q: string; a: ReactNode; roles?: Role[] }[] = [
  {
    q: "Quem vê meus arquivos?",
    a: "A central do escritório e os computadores com quem ela compartilha a mesma pasta. Eles também veem quem alterou cada arquivo, e quando. O TwinFolders não mostra a eles mais nada deste computador. Abrir a tela daqui é outro recurso, o acesso remoto, e só funciona se o escritório o preparou.",
    roles: ["member"],
  },
  {
    q: "Preciso deixar alguma coisa aberta?",
    a: "Não. As pastas sincronizam em segundo plano sempre que este computador está ligado e com rede. O TwinFolders fica só como um ícone na barra, para avisar se algo parar.",
    roles: ["member"],
  },
  {
    q: "Apaguei um arquivo sem querer",
    a: "Avise logo quem cuida da central: o que você apaga aqui fica guardado por um tempo nos outros computadores. Se foi outra pessoa que apagou, tente aqui mesmo: em Pastas, no menu ⋯ da pasta, escolha Recuperar arquivo….",
    roles: ["member"],
  },
  {
    q: "Apareceu um aviso. O que faço?",
    a: "O aviso diz qual pasta ou computador tem um problema. Se for uma pasta esperando por você, abra Pendências e escolha onde guardá-la. Nos outros casos, chame quem cuida da central.",
    roles: ["member"],
  },
  {
    q: "Por que o TwinFolders pede uma senha?",
    a: "Porque a central protege este computador. Pausar ou parar uma pasta, mudar as preferências e fechar o TwinFolders pedem a senha de quem cuida dela. Abrir e editar seus arquivos nunca pede.",
    roles: ["member"],
  },
  {
    q: "A central precisa ficar ligada?",
    a: "Sim, ligada e acordada. Os computadores do time só falam com ela: enquanto a central está desligada ou dormindo, a mudança de um não chega aos outros. Tudo segue sozinho quando ela volta.",
    roles: ["hub"],
  },
  {
    q: "Um funcionário saiu. O que faço?",
    a: "Em Computadores, no menu ⋯ do computador dele, escolha Desconectar. Ele para de receber mudanças, mas os arquivos que já estão lá continuam lá: apague-os no próprio computador. Se ele estava no seu Tailscale, tire-o de lá também.",
    roles: ["hub"],
  },
  {
    q: "Como troco o computador de alguém?",
    a: "Gere um convite para o computador novo, com as mesmas pastas, e aprove a entrada em Pendências. Quando as pastas estiverem em dia nele, desconecte o antigo. Se os arquivos já foram copiados para o novo, escolha esse local ao aceitar a pasta e use Usar esta pasta mesmo assim.",
    roles: ["hub"],
  },
  {
    q: "Meu outro computador não aparece",
    a: "Confira se o TwinFolders está aberto nele e se os dois estão na mesma rede (ou no Tailscale, quando longe). Na primeira vez, o pedido ainda precisa ser aprovado em Pendências no outro computador (ou pela central, num escritório). Esta tela muda sozinha quando ele se conectar.",
  },
  {
    q: "Onde colo o convite?",
    a: "No computador que vai entrar no time: na Visão geral, o botão Colar convite leva direto ao campo (ele também está em Computadores). Depois de enviar, quem age é a central: ela confere o computador e aprova a entrada em Pendências.",
  },
  {
    q: "Por que minha pasta está esperando?",
    a: "Veja a situação dela em Pastas. “Aguardando outro computador” só quer dizer que ele está desligado ou sem rede: as mudanças seguem sozinhas quando ele voltar. “Pausada” volta com Retomar, na própria linha. Se aparecer um erro, a mensagem embaixo do nome diz o que corrigir, como a permissão para gravar na pasta.",
  },
  {
    q: "Como escolho entre duas versões?",
    a: "Em Pendências, cada arquivo mostra a versão atual e a outra lado a lado, com tamanho e data. Manter a atual descarta a outra; Usar a outra troca a atual por ela; Manter as duas guarda as duas. A versão descartada fica no histórico de versões da pasta.",
  },
  {
    q: "Os dois computadores precisam estar ligados?",
    a: "Sim. Os arquivos vão direto de um para o outro, sem nuvem no meio. Se um estiver desligado, as mudanças esperam e seguem sozinhas quando ele voltar.",
  },
  {
    q: "E se eu mudar o mesmo arquivo nos dois?",
    a: "O TwinFolders guarda as duas versões e pergunta em Pendências qual manter: a atual, a outra ou as duas.",
    roles: ["personal", "hub", "member"],
  },
  {
    q: "Apagar aqui apaga lá?",
    a: "Sim, a pasta fica igual nos dois. Com o histórico de versões ligado, os outros computadores guardam o arquivo apagado por um tempo: num deles, em Pastas, menu ⋯ da pasta, escolha Recuperar arquivo….",
  },
  {
    q: "Isso é um backup?",
    a: "Não. É um espelho: um erro feito aqui chega lá. Para backup, mantenha uma cópia separada (um HD externo, por exemplo).",
  },
  {
    q: "Quem mais consegue ver meus arquivos?",
    a: "Ninguém. Só computadores que você aprovou se conectam, e a conexão é criptografada de ponta a ponta.",
    roles: ["personal"],
  },
  {
    q: "Quem consegue ver os arquivos?",
    a: "Você e os computadores do time com quem você compartilha cada pasta. Eles também veem quem alterou cada arquivo dela. Só computadores que você aprovou se conectam, e a conexão é criptografada de ponta a ponta.",
    roles: ["hub"],
  },
  {
    q: "Como deixo uma pasta de fora por um tempo?",
    a: "Em Pastas, no menu ⋯ da pasta, escolha Pausar sincronização. Nada muda até você retomar.",
  },
];

type HelpStep = { title: string; text: string; link?: { to: View; label: string } };
const FIRST_STEPS: Record<Role, { sub: string; steps: HelpStep[] }> = {
  personal: {
    sub: "O TwinFolders mantém as mesmas pastas iguais em dois computadores seus, sem passar por nenhuma nuvem.",
    steps: [
      { title: "Conecte os dois computadores", text: "Cole o ID de um no outro e aprove o pedido. Só uma vez.", link: { to: "computers", label: "Ir para Computadores" } },
      { title: "Escolha as pastas", text: "Adicione uma pasta aqui; o outro computador aceita e escolhe onde guardar.", link: { to: "folders", label: "Ir para Pastas" } },
      { title: "Use normalmente", text: "Edite, crie e apague arquivos como sempre. As mudanças aparecem no outro em segundos." },
    ],
  },
  hub: {
    sub: "O TwinFolders mantém as pastas do escritório iguais nesta central e nos computadores do time, sem passar por nenhuma nuvem.",
    steps: [
      { title: "Escolha as pastas", text: "Adicione aqui as pastas do escritório.", link: { to: "folders", label: "Ir para Pastas" } },
      { title: "Convide os computadores", text: "Gere um convite para cada um, marque as pastas que ele recebe e aprove a entrada.", link: { to: "computers", label: "Ir para Computadores" } },
      { title: "Deixe a central ligada", text: "As mudanças de cada computador passam por ela para chegar aos outros." },
    ],
  },
  member: {
    sub: "O TwinFolders mantém as pastas do escritório iguais neste computador e na central, sem passar por nenhuma nuvem.",
    steps: [
      { title: "Aceite as pastas", text: "A central oferece cada pasta e você escolhe onde guardar.", link: { to: "pending", label: "Ir para Pendências" } },
      { title: "Use normalmente", text: "Edite, crie e apague arquivos como sempre, dentro dessas pastas." },
      { title: "Precisa de algo?", text: "Fale com quem cuida da central: ela decide as pastas e os computadores." },
    ],
  },
};

export function HelpView({ go }: { go: (v: View) => void }) {
  const role = useRole();
  const first = FIRST_STEPS[role];
  return (
    <div className="view help">
      <header className="hero">
        <div className="grow">
          <h1>Como funciona</h1>
          <p className="hero-sub">{first.sub}</p>
        </div>
      </header>

      <section className="help-flow">
        <h2>Em três passos</h2>
        <ol className="flow">
          {first.steps.map((x) => (
            <li key={x.title}>
              <strong>{x.title}</strong>
              <span>{x.text}</span>
              {x.link && <button className="inline-link" onClick={() => go(x.link!.to)}>{x.link.label}</button>}
            </li>
          ))}
        </ol>
      </section>

      <section className="faq">
        <h2>Dúvidas comuns</h2>
        {FAQ.filter((f) => (f.roles ?? OWNER).includes(role)).map((f) => (
          <details key={f.q}>
            <summary>{f.q}</summary>
            <p>{f.a}</p>
          </details>
        ))}
      </section>

      <section className="keys">
        <h2>Atalhos de teclado</h2>
        <dl className="key-list">
          <div><dt><kbd>1</kbd>–<kbd>6</kbd></dt><dd>Trocar de tela</dd></div>
          <div><dt><kbd>N</kbd></dt><dd>Adicionar pasta</dd></div>
          <div><dt><kbd>R</kbd></dt><dd>Atualizar agora</dd></div>
          <div><dt><kbd>Esc</kbd></dt><dd>Fechar janelas e menus</dd></div>
        </dl>
      </section>
    </div>
  );
}
