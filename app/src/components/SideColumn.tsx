"use client";
import type { ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import type { Overview, View } from "../types";
import { formatBytes, formatRate, relativeTime, shortId } from "../lib/format";
import { activeTransfer, formatEta } from "../lib/space";
import { motionTokens } from "../lib/motion-tokens";
import { landOn } from "../lib/landOn";
import { parseInviteTag } from "../lib/invite";
import { useRole } from "./Team";
import { IconInbox, IconMonitor, Progress } from "./ui";

export function TransferCard({ overview }: { overview: Overview }) {
  const t = activeTransfer(overview);
  const from = overview.devices.find((d) => d.connected && d.inRate >= 1);
  const newest = overview.folders.map((f) => f.lastSync).filter(Boolean).sort().pop() ?? null;
  return (
    <section className="panel transfer">
      {t ? (
        <div className="transfer-body">
          <p className="side-title">Chegando agora</p>
          <strong className="ellipsis">{t.folder.label}</strong>
          <div className="transfer-numbers">
            <span className="big">{Math.round(t.percent)}<small>%</small></span>
            <span className="sub">faltam {formatBytes(t.folder.needBytes)}</span>
          </div>
          <Progress percent={t.percent} tone="busy" />
          <p className="sub">
            {t.rate >= 1 ? `${formatRate(t.rate)} vindo de ${from?.name || "outro computador"}` : "Esperando dados de outro computador"}
            {t.etaSeconds !== null && <>, {formatEta(t.etaSeconds).replace("~", "cerca de ").replace(" restantes", "")}</>}
          </p>
        </div>
      ) : (
        <div className="transfer-idle">
          <p className="side-title">Nada chegando agora</p>
          <p className="sub">{newest ? `A última mudança chegou ${relativeTime(newest)}.` : "Quando um arquivo mudar em outro computador, você vê o progresso aqui."}</p>
        </div>
      )}
    </section>
  );
}

function Callout({ tone, icon, title, text, onClick }: { tone: "wait" | "busy"; icon: ReactNode; title: string; text: string; onClick: () => void }) {
  return (
    <motion.button
      className={`callout callout-${tone}`}
      onClick={onClick}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: motionTokens.duration.fast }}
      layout="position"
    >
      <span className="callout-icon">{icon}</span>
      <span className="grow">
        <strong>{title}</strong>
        <span className="sub block">{text}</span>
      </span>
    </motion.button>
  );
}

export function SideCallouts({ overview, go }: { overview: Overview; go: (v: View) => void }) {
  const name = (id: string) => overview.devices.find((d) => d.id === id)?.name || shortId(id);
  const role = useRole();
  const pf = overview.pendingFolders;
  const pd = role === "member" ? [] : overview.pendingDevices; // only the central approves computers
  // Same words and destination as the overview's main action: the click lands on the item.
  const open = (id: string) => {
    go("pending");
    landOn(id);
  };
  return (
    <AnimatePresence initial={false}>
      {pd.length > 0 && (
        <Callout key="d" tone="busy" icon={<IconMonitor />} title={`${parseInviteTag(pd[0].name).name || shortId(pd[0].deviceId)} quer se conectar`} text={role === "hub" ? "Confira a identidade antes de aprovar." : "Aprove só se for um computador seu."} onClick={() => open("pedidos")} />
      )}
      {pf.length > 0 && (
        <Callout key="f" tone="busy" icon={<IconInbox />} title={`“${pf[0].label || pf[0].folderId}” espera por você`} text={`${name(pf[0].offeredBy)} quer compartilhar esta pasta.${pf.length > 1 ? ` E mais ${pf.length - 1}.` : ""}`} onClick={() => open("pedidos")} />
      )}
    </AnimatePresence>
  );
}
