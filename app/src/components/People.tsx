"use client";
import { useMemo } from "react";
import type { ActivityEntry, DeviceView } from "../types";
import { blocksSentence, digest, digestReport, digestSentence, fileWorkText, nameOf, verb, type DayWork, type PersonDigest } from "../lib/activity";
import { relativeTime } from "../lib/format";
import { useToast } from "./Toasts";

const hm = (iso: string) => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const HOUR = 3_600_000;

/** One day as a bar from morning to evening, with a mark for each stretch of work. */
function DayBar({ d }: { d: DayWork }) {
  const first = d.blocks[0].from;
  const last = d.blocks[d.blocks.length - 1].to;
  // 7h–21h by default, stretched when someone worked earlier or later.
  const start = Math.min(d.day + 7 * HOUR, d.day + Math.floor((first - d.day) / HOUR) * HOUR);
  const end = Math.max(d.day + 21 * HOUR, d.day + Math.ceil((last - d.day) / HOUR) * HOUR);
  const pct = (t: number) => ((t - start) / (end - start)) * 100;
  const hour = (t: number) => `${new Date(t).getHours() || 24}h`;
  return (
    <div className="daybar" aria-hidden="true">
      <div className="daybar-track">
        {d.blocks.map((b) => (
          <span key={b.from} className="daybar-block" style={{ left: `${pct(b.from)}%`, width: `max(4px, ${pct(b.to) - pct(b.from)}%)` }} />
        ))}
      </div>
      <div className="daybar-scale sub small">
        <span>{hour(start)}</span>
        <span>{hour(end)}</span>
      </div>
    </div>
  );
}

function online(key: string, devices: DeviceView[]): string {
  if (key === "local") return "Este computador";
  const d = devices.find((x) => x.id.startsWith(key));
  if (!d) return "";
  if (d.connected) return "Online agora";
  return d.lastSeen ? `Visto ${relativeTime(d.lastSeen)}` : "Nunca conectado";
}

function PersonCard({ d, name, devices, latest, onAll }: { d: PersonDigest; name: string; devices: DeviceView[]; latest?: ActivityEntry; onAll: () => void }) {
  const status = online(d.whoKey, devices);
  return (
    <article className="card person-card" aria-label={name}>
      <header className="row person-head">
        <span className="person-avatar" aria-hidden="true">{name.trim().charAt(0).toUpperCase() || "?"}</span>
        <div className="grow">
          <h3 className="person-name ellipsis">{name}</h3>
          {status && <span className={status === "Online agora" ? "sub small person-on" : "sub small"}>{status}</span>}
        </div>
        <button className="btn" onClick={onAll} aria-label={`Ver cada mudança de ${name}`}>
          Ver tudo
        </button>
      </header>
      <p className="person-sentence">{digestSentence(d)}</p>
      {latest && (
        <p className="sub small person-latest">
          Última mudança {relativeTime(latest.time)}: {verb(latest)} <strong>{latest.path}</strong> em {latest.folderLabel}.
        </p>
      )}

      <h4 className="side-title">Quando trabalhou</h4>
      <ul className="person-days">
        {d.days.slice(0, 5).map((day) => (
          <li key={day.day}>
            <span className="person-day">{day.label}</span>
            <DayBar d={day} />
            <span className="sub small person-day-text">
              {blocksSentence(day.blocks)} · {day.count} {day.count === 1 ? "mudança" : "mudanças"}
            </span>
          </li>
        ))}
      </ul>
      {d.days.length > 5 && <p className="sub small">E mais {d.days.length - 5 === 1 ? "1 dia" : `${d.days.length - 5} dias`} nesse período.</p>}

      <h4 className="side-title">Em que mais mexeu</h4>
      <ul className="person-files">
        {d.worked.slice(0, 5).map((f) => (
          <li key={`${f.folderId}/${f.path}`}>
            <span className="ellipsis" title={`${f.folderLabel}/${f.path}`}>
              <span className={f.deleted ? "deleted-file" : undefined}>{f.path}</span>
              <span className="sub"> · {f.folderLabel}</span>
            </span>
            <span className={f.deleted ? "act deleted small" : "act small"}>{fileWorkText(f)}</span>
            <span className="sub small activity-time">{hm(f.last)}</span>
          </li>
        ))}
      </ul>
      {d.worked.length > 5 && <p className="sub small">E mais {d.worked.length - 5 === 1 ? "1 arquivo" : `${d.worked.length - 5} arquivos`}. “Ver tudo” mostra cada mudança.</p>}
    </article>
  );
}

/**
 * What each computer worked on in the chosen period, as a short story:
 * a sentence, when they worked (a bar per day) and the files touched most.
 * `list` is already filtered by period and folder, newest first.
 */
export function PeopleDigest({ list, devices, myName, scope, onPick }: { list: ActivityEntry[]; devices: DeviceView[]; myName: string; scope: string; onPick: (whoKey: string) => void }) {
  const toast = useToast();
  const people = useMemo(() => {
    const keys = ["local", ...devices.map((d) => d.id.slice(0, 7))];
    for (const e of list) if (e.by && !keys.includes(e.by)) keys.push(e.by);
    return keys.map((k) => ({ key: k, d: digest(list, k), latest: list.find((e) => (e.by ?? "local") === k) }));
  }, [list, devices]);
  // The team first (most recent first), this computer last; quiet ones in one line.
  const time = (p: (typeof people)[number]) => (p.d.last ? new Date(p.d.last).getTime() : 0);
  const busy = people.filter((p) => p.d.changes > 0).sort((a, b) => (a.key === "local" ? 1 : b.key === "local" ? -1 : time(b) - time(a)));
  const quiet = people.filter((p) => p.d.changes === 0).map((p) => nameOf(p.key, devices, myName));
  const copy = async () => {
    const text = digestReport([...busy, ...people.filter((p) => p.d.changes === 0)].map((p) => ({ name: nameOf(p.key, devices, myName), d: p.d })), scope);
    try {
      await navigator.clipboard.writeText(text);
      toast("ok", "Resumo copiado. Cole num e-mail, mensagem ou documento.");
    } catch {
      toast("error", "Não foi possível copiar o resumo.");
    }
  };
  return (
    <div className="people">
      <div className="people-bar">
        <p className="sub small">Dica: em Computadores, ⋯ → “Dar o nome de quem usa” faz aparecer “Bruno” em vez do nome técnico do computador.</p>
        <button className="btn" onClick={copy} disabled={busy.length === 0}>
          Copiar resumo
        </button>
      </div>
      {busy.map((p) => (
        <PersonCard key={p.key} d={p.d} name={nameOf(p.key, devices, myName)} devices={devices} latest={p.latest} onAll={() => onPick(p.key)} />
      ))}
      {quiet.length > 0 && <p className="sub small people-quiet">Sem mudanças nesse período: {quiet.join(", ")}.</p>}
    </div>
  );
}
