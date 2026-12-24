"use client";
import { useLayoutEffect, useRef, useState } from "react";
import { useReducedMotion } from "motion/react";
import type { DeviceView, Overview, Profile } from "../types";
import { formatBytes, formatRate, shortId } from "../lib/format";
import { activeTransfer, beamSeconds, formatEta, osLabel } from "../lib/space";
import { deviceState, useRole } from "./Team";
import { IconLaptop, IconLock, IconMonitor, Progress } from "./ui";

export type LinkState = "flow" | "on" | "off" | "none";

/** Aggregate state of the connection between this computer and its peers. */
export function linkState(devices: DeviceView[]): LinkState {
  if (devices.length === 0) return "none";
  const live = devices.filter((d) => d.connected && !d.paused);
  if (live.length === 0) return "off";
  return live.some((d) => d.inRate >= 1 || d.outRate >= 1) ? "flow" : "on";
}

/* ---------- the cable (signature element) ---------- */

/** One direction of a cable. Packets travel at a speed tied to the real rate. */
function Lane({ dir, rate }: { dir: "up" | "down"; rate: number }) {
  const track = useRef<HTMLSpanElement>(null);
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
  const moving = rate >= 1 && !reduce && len > 0;
  const secs = beamSeconds(rate);
  return (
    <span className={`lane lane-${dir}`} ref={track} style={{ ["--len" as string]: `${len}px`, ["--dur" as string]: `${secs}s` }}>
      {moving && [0, 1, 2].map((i) => <span key={i} className="packet" style={{ animationDelay: `${(-secs * i) / 3}s` }} />)}
    </span>
  );
}

/** One computer at the end of its cable: blue leaves this computer, green comes back. */
function Link({ d }: { d: DeviceView }) {
  const s = deviceState(d);
  const state = linkState([d]);
  return (
    <li className={`map-link map-link-${state}`}>
      <span className="cable" aria-hidden="true">
        <Lane dir="up" rate={d.outRate} />
        <Lane dir="down" rate={d.inRate} />
      </span>
      <span className="map-node map-there">
        <span className="map-icon">{/mac|book|note/i.test(d.name) ? <IconLaptop size={20} /> : <IconMonitor size={20} />}</span>
        <span className="map-text">
          <strong className="two-lines" title={d.name || d.id}>{d.name || shortId(d.id)}</strong>
          {state !== "flow" && <span className="ellipsis">{s.text}</span>}
          {state === "flow" && d.outRate >= 1 && <span className="ellipsis">Enviando {formatRate(d.outRate)}</span>}
          {state === "flow" && d.inRate >= 1 && <span className="ellipsis">Recebendo {formatRate(d.inRate)}</span>}
        </span>
      </span>
    </li>
  );
}

/**
 * This computer and every other one it is linked to, one cable each. It
 * shows the connection only; whether files are current is the folder table's job.
 */
export function LinkMap({ overview, profile, onManage }: { overview: Overview; profile: Profile | null; onManage: () => void }) {
  const role = useRole();
  const os = osLabel(profile?.os ?? "");
  const t = activeTransfer(overview);
  const from = overview.devices.find((d) => d.connected && d.inRate >= 1);
  const eta = t ? formatEta(t.etaSeconds).replace("~", "cerca de ").replace(" restantes", "") : "";
  return (
    <section className="map" aria-label="Ligação entre os computadores">
      <div className="map-grid">
        <div className="map-node map-here">
          <span className="map-icon">{profile?.os === "macos" ? <IconLaptop size={26} /> : <IconMonitor size={26} />}</span>
          <span className="map-text">
            <strong className="two-lines" title={overview.myName}>{overview.myName || "Este computador"}</strong>
            <span>{role === "hub" ? "Central, este computador" : os ? `Este computador, ${os}` : "Este computador"}</span>
          </span>
        </div>
        <ul className="map-links">
          {overview.devices.map((d) => (
            <Link key={d.id} d={d} />
          ))}
        </ul>
      </div>
      <div className="map-foot">
        {t ? (
          <div className="map-transfer">
            <span className="ellipsis">
              Recebendo <strong>{t.folder.label}</strong>{from ? ` de ${from.name || "outro computador"}` : ""}
            </span>
            <Progress percent={t.percent} tone="busy" />
            <span className="map-left">
              faltam {formatBytes(t.folder.needBytes)}{eta && `, ${eta}`}
            </span>
          </div>
        ) : (
          <span className="map-safe"><IconLock /> Conexão direta e criptografada, sem nuvem no meio.</span>
        )}
        <button className="map-manage" onClick={onManage}>Ver computadores</button>
      </div>
    </section>
  );
}
