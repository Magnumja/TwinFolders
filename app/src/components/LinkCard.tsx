"use client";
import { useLayoutEffect, useRef, useState } from "react";
import { useReducedMotion } from "motion/react";
import type { DeviceView, Overview, Profile } from "../types";
import { formatRate, relativeTime, shortId } from "../lib/format";
import { beamSeconds, connectionKind, linkSummary, osLabel, totals } from "../lib/space";
import { useRole } from "./Team";
import { Dot, IconLaptop, IconLock, IconMonitor } from "./ui";

export type LinkState = "flow" | "on" | "off" | "none";

/** Aggregate state of the connection between this computer and its peers. */
export function linkState(devices: DeviceView[]): LinkState {
  if (devices.length === 0) return "none";
  const live = devices.filter((d) => d.connected && !d.paused);
  if (live.length === 0) return "off";
  return live.some((d) => d.inRate >= 1 || d.outRate >= 1) ? "flow" : "on";
}

/* ---------- the connection beam (signature element) ---------- */

/** One direction of the link. Packets travel at a speed tied to the real rate. */
function Lane({ dir, rate, live, label }: { dir: "up" | "down"; rate: number; live: boolean; label: string }) {
  const track = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  const [len, setLen] = useState(0);
  useLayoutEffect(() => {
    const el = track.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setLen(el.clientWidth));
    ro.observe(el);
    setLen(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  const moving = live && rate >= 1 && !reduce && len > 0;
  const secs = beamSeconds(rate);
  return (
    <div className={`lane lane-${dir}${live ? "" : " lane-idle"}`}>
      <span className="lane-label">{label}</span>
      <div className="track" ref={track} style={{ ["--len" as string]: `${len}px`, ["--dur" as string]: `${secs}s` }}>
        {moving &&
          [0, 1, 2].map((i) => <span key={i} className="packet" style={{ animationDelay: `${(-secs * i) / 3}s` }} />)}
      </div>
    </div>
  );
}

function Beam({ overview }: { overview: Overview }) {
  const t = totals(overview);
  const state = linkState(overview.devices);
  const live = state === "flow" || state === "on";
  return (
    <div className={`beam beam-${state}`} role="group" aria-label="Tráfego entre os computadores">
      <Lane dir="up" rate={t.up} live={live} label={t.up >= 1 ? `Enviando ${formatRate(t.up)}` : live ? "Nada saindo" : ""} />
      <Lane dir="down" rate={t.down} live={live} label={t.down >= 1 ? `Recebendo ${formatRate(t.down)}` : live ? "Nada chegando" : ""} />
    </div>
  );
}

function Machine({ name, lines, online, kind, side }: { name: string; lines: string[]; online: { tone: "ok" | "wait" | "muted"; text: string }; kind: "laptop" | "monitor"; side: "here" | "there" | "ghost" }) {
  return (
    <div className={`machine machine-${side}`}>
      <span className="machine-icon">{kind === "laptop" ? <IconLaptop size={24} /> : <IconMonitor size={24} />}</span>
      <span className="machine-text">
        <strong className="ellipsis">{name}</strong>
        {lines.map((l) => (
          <span key={l} className="ellipsis">{l}</span>
        ))}
        <span className={`machine-state state-${online.tone}`}>
          <Dot tone={online.tone} /> {online.text}
        </span>
      </span>
    </div>
  );
}

function peerOnline(d: DeviceView): { tone: "ok" | "wait" | "muted"; text: string } {
  if (d.paused) return { tone: "muted", text: "Pausado" };
  if (d.connected) return { tone: "ok", text: `Online por ${connectionKind(d.address) || "conexão direta"}` };
  if (!d.lastSeen) return { tone: "muted", text: "Aguardando aprovação" };
  return { tone: "wait", text: `Visto ${relativeTime(d.lastSeen)}` };
}

export function LinkCard({ overview, profile, conflicts = 0 }: { overview: Overview; profile: Profile | null; conflicts?: number }) {
  const role = useRole();
  const state = linkState(overview.devices);
  // Connection and folder state, told apart: "connected" never implies "up to date".
  const summary = linkSummary(overview, role, conflicts);
  const os = osLabel(profile?.os ?? "");
  return (
    <section className={`panel link-card link-${state}`}>
      <div className="link-grid">
        <Machine
          name={overview.myName || "Este computador"}
          lines={[os ? `Este computador, ${os}` : "Este computador"]}
          online={{ tone: "ok", text: "Online" }}
          kind={profile?.os === "macos" ? "laptop" : "monitor"}
          side="here"
        />
        <Beam overview={overview} />
        {overview.devices.length === 0 ? (
          <Machine name="Outro computador" lines={["Adicione este lá com o seu ID"]} online={{ tone: "muted", text: "Aguardando" }} kind="monitor" side="ghost" />
        ) : (
          <div className="machines">
            {overview.devices.map((d) => (
              <Machine key={d.id} name={d.name || shortId(d.id)} lines={[]} online={peerOnline(d)} kind="monitor" side="there" />
            ))}
          </div>
        )}
      </div>
      <div className="panel-foot">
        <span className="foot-note">
          <IconLock /> {summary} A conexão é criptografada e não passa por nenhuma nuvem.
        </span>
      </div>
    </section>
  );
}
