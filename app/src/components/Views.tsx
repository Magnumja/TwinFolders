"use client";
import { useState, type ReactNode } from "react";
import { AnimatePresence } from "motion/react";
import type { FolderConflicts, Overview, Profile, View } from "../types";
import { formatBytes } from "../lib/format";
import { totalConflicts } from "../lib/conflicts";
import { folderSummary, hero, type NextStep } from "../lib/space";
import { hereFor } from "../lib/platform";
import { landOn } from "../lib/landOn";
import { pairingStage } from "../lib/pairing";
import { teamLine } from "../lib/team";
import type { Actions } from "./actions";
import { AddButton, Hero } from "./Hero";
import { LinkCard } from "./LinkCard";
import { FoldersTable } from "./FoldersTable";
import { SideCallouts, TransferCard } from "./SideColumn";
import { Conflicts } from "./Conflicts";
import { Pending } from "./Pending";
import { ConnectGuide } from "./Guide";
import { RemotePanel } from "./Remote";
import { DeviceGrid, IdChip, TeamStrip, useRole } from "./Team";
import { OfficeSecurity } from "./OfficeSecurity";
import { ConnectDialog } from "./Connect";
import { JoinInvite, JoinWaiting, OpenInvites, useWorkspace } from "./Invite";
import { IconAlert, IconInbox, IconPlus, PressButton } from "./ui";

export type { Actions } from "./actions";

/** A team computer's way in: the central's invite, pasted here. */
function JoinPanel({ onJoined }: { onJoined: () => void }) {
  return (
    <section className="panel" aria-labelledby="join-title">
      <div className="panel-head">
        <div>
          <h2 id="join-title">Cole o convite da central</h2>
          <p className="sub">É o texto que começa com twinfolders-convite:, enviado por quem cuida da central. Este computador entra no time e só se conecta a ela.</p>
        </div>
      </div>
      <div className="invite-body">
        <JoinInvite onJoined={onJoined} />
      </div>
    </section>
  );
}

/* ---------- views ---------- */

export function OverviewView({ overview, profile, conflicts, actions }: { overview: Overview; profile: Profile | null; conflicts: FolderConflicts[]; actions: Actions }) {
  const role = useRole();
  const n = totalConflicts(conflicts);
  // One rule decides the headline AND the step; below only turns the step into a button.
  const here = hereFor(profile?.os);
  const h = hero(overview, n, role, here);
  const team = role === "hub" || overview.devices.length > 1;
  const { ws } = useWorkspace();
  const [inviting, setInviting] = useState(false);
  const errors = overview.folders.filter((f) => f.health.kind === "error").length;
  const firstError = overview.folders.find((f) => f.health.kind === "error");
  const firstPaused = overview.folders.find((f) => f.health.kind === "paused");
  const requests = role === "member" ? 0 : overview.pendingDevices.length;
  const offers = overview.pendingFolders.length;
  const to = (v: View, id: string) => {
    const stale = document.getElementById(id); // the copy on this (leaving) screen, if any
    actions.go(v);
    landOn(id, stale);
  };
  const primary = (label: ReactNode, onClick: () => void) => (
    <PressButton className="btn btn-primary" onClick={onClick}>
      {label}
    </PressButton>
  );
  const STEP: Record<NextStep, () => ReactNode> = {
    "paste-invite": () => primary("Colar convite", () => landOn("convite")),
    invite: () => primary(<><IconPlus /> Convidar computador</>, () => setInviting(true)),
    // One faulty folder: land on its row, where the message says what to fix.
    error: () => primary(<><IconAlert /> Ver {errors === 1 ? "pasta com erro" : "pastas com erro"}</>, () => (errors === 1 ? to("folders", `pasta-${firstError?.id}`) : actions.go("folders"))),
    // Paused: take the person to the folders, on the first one's "Retomar".
    paused: () => primary("Escolher qual retomar", () => to("folders", `retomar-${firstPaused?.id}`)),
    conflict: () => primary(<><IconAlert /> Comparar versões</>, () => to("pending", "conflitos")),
    conflicts: () => primary(<><IconAlert /> Revisar conflitos</>, () => to("pending", "conflitos")),
    request: () => primary(<><IconInbox /> Revisar {requests + offers === 1 ? "pedido" : "pedidos"}</>, () => to("pending", "pedidos")),
    "folder-offer": () => primary(<><IconInbox /> Ver {offers === 1 ? "pasta oferecida" : "pastas oferecidas"}</>, () => to("pending", "pedidos")),
    add: () => <AddButton onClick={actions.add} />,
  };
  const firstJoin = role === "member" && overview.devices.length === 0 && !ws.joining;
  return (
    <div className="view">
      <Hero title={h.title} sub={h.sub} action={h.next ? STEP[h.next]() : undefined} />
      {/* announced only when the situation changes, not on every poll */}
      <p className="sr-only" role="status">{h.title}</p>
      {/* An invited computer joins through the central; the central starts with an invite. */}
      {role === "member" ? (
        firstJoin ? <JoinPanel onJoined={actions.refresh} /> : <JoinWaiting ws={ws} />
      ) : role === "hub" && overview.devices.length === 0 ? null : (
        <ConnectGuide overview={overview} onChanged={actions.refresh} onAddFolder={actions.add} go={actions.go} />
      )}
      {overview.devices.length > 0 && (team ? <TeamStrip devices={overview.devices} onManage={() => actions.go("computers")} /> : <LinkCard overview={overview} profile={profile} conflicts={n} />)}
      {overview.folders.length > 0 && <div className="split">
        <FoldersTable folders={overview.folders} actions={actions} limit={6} compact devices={overview.devices} conflicts={conflicts} here={here} />
        <div className="side">
          <TransferCard overview={overview} />
          <SideCallouts overview={overview} go={actions.go} />
        </div>
      </div>}
      <AnimatePresence>
        {inviting && <ConnectDialog key="connect" overview={overview} onClose={() => setInviting(false)} onChanged={actions.refresh} />}
      </AnimatePresence>
    </div>
  );
}

export function FoldersView({ overview, actions }: { overview: Overview; actions: Actions }) {
  const role = useRole();
  const summary = folderSummary(overview.folders.length, formatBytes(overview.folders.reduce((n, f) => n + f.globalBytes, 0)));
  // Only point at "Compartilhar com…" where the role can actually share.
  const sub =
    role === "member"
      ? `${summary}. Cada uma fica igual nos computadores que a compartilham com você.`
      : overview.devices.length > 1 || role === "hub"
        ? `${summary}. Cada uma fica igual nos computadores com quem é compartilhada (⋯ → Compartilhar com…).`
        : `${summary}. Tudo aqui fica igual nos dois computadores.`;
  return (
    <div className="view">
      <Hero title="Suas pastas" sub={sub} action={overview.devices.length > 0 ? <AddButton onClick={actions.add} /> : undefined} />
      <FoldersTable folders={overview.folders} actions={actions} title="Todas as pastas" devices={overview.devices} bare />
    </div>
  );
}

export function ComputersView({ overview, actions }: { overview: Overview; profile?: Profile | null; actions: Actions }) {
  const role = useRole();
  const { ws } = useWorkspace();
  const [connecting, setConnecting] = useState(false);
  const [invitesKey, setInvitesKey] = useState(0);
  const stage = pairingStage(overview);
  const guided = stage !== "done" && stage !== "offline";
  const line = overview.devices.length > 0 ? ` ${teamLine(overview.devices)}` : "";
  const sub =
    role === "hub"
      ? `Os computadores do time ligados a esta central.${line}`
      : role === "member"
        ? `Este computador fala só com a central do escritório.${line}`
        : `Os aparelhos que fazem parte do seu espaço.${line}`;
  // One place for this computer's ID and one way in (the dialog). Team
  // members don't bring in computers; first-time pairing keeps its guide.
  const headerActions = (
    <div className="hero-actions">
      <IdChip id={overview.myId} />
      {(role === "hub" || (role !== "member" && !guided)) && (
        <PressButton className="btn btn-primary" onClick={() => setConnecting(true)}>
          <IconPlus /> {role === "hub" ? "Convidar computador" : "Conectar computador"}
        </PressButton>
      )}
    </div>
  );
  const changed = () => {
    setInvitesKey((k) => k + 1);
    actions.refresh();
  };
  return (
    <div className="view">
      <Hero title={role === "hub" ? "Computadores do time" : "Seus computadores"} sub={sub} action={headerActions} />
      <JoinWaiting ws={ws} />
      {overview.devices.length > 0 && <DeviceGrid overview={overview} onChanged={actions.refresh} />}
      {role !== "member" && (overview.devices.length > 0 || role === "hub") && <OfficeSecurity overview={overview} role={role === "hub" ? "hub" : "personal"} />}
      {guided && role === "personal" && <ConnectGuide overview={overview} onChanged={actions.refresh} onAddFolder={actions.add} go={actions.go} />}
      {role !== "hub" && overview.devices.length === 0 && (role === "member" || !guided) && !ws.joining && <JoinPanel onJoined={actions.refresh} />}
      {role === "member" && overview.devices.length > 0 && !ws.joining && (
        <p className="sub view-note">Novos computadores são incluídos pela central. Para trocar de central, mude o papel deste computador em Preferências.</p>
      )}
      {role === "hub" && <OpenInvites overview={overview} refreshKey={invitesKey} />}
      {overview.devices.length > 0 && <RemotePanel />}
      <AnimatePresence>
        {connecting && <ConnectDialog key="connect" overview={overview} onClose={() => setConnecting(false)} onChanged={changed} />}
      </AnimatePresence>
    </div>
  );
}

export function PendingView({ overview, conflicts, actions }: { overview: Overview; conflicts: FolderConflicts[]; actions: Actions }) {
  const n = totalConflicts(conflicts);
  const nothing = n === 0 && overview.pendingDevices.length === 0 && overview.pendingFolders.length === 0;
  return (
    <div className="view">
      <Hero
        title={nothing ? "Nada esperando por você." : "O que precisa de você"}
        sub={nothing ? "Quando um computador pedir para entrar, uma pasta for oferecida ou um arquivo tiver duas versões, aparece aqui e numa notificação." : "Pedidos de computadores, pastas oferecidas e arquivos com duas versões. Nada é aceito sem a sua escolha."}
      />
      <Pending overview={overview} onChange={actions.refresh} />
      <Conflicts all={conflicts} overview={overview} onChange={actions.refreshConflicts} />
    </div>
  );
}
