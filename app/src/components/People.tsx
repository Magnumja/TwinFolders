"use client";
import { useMemo } from "react";
import type { ActivityEntry, DeviceView } from "../types";
import { blocksSentence, digest, digestReport, digestSentence, fileWorkText, nameOf, verb, type Former, type PersonDigest } from "../lib/activity";
import { relativeTime } from "../lib/format";
import type { Recover } from "./Activity";
import { useToast } from "./Toasts";
import { Empty, IconCopy, IconPulse } from "./ui";

const HOUR = 3_600_000;
/** Days shown in the lanes; the rest is one click away, in each change. */
const MAX_DAYS = 5;

/** The recover action for a folder; undefined when it is no longer synced here. */
type RecoverIn = (folderId: string) => Recover | undefined;

/** Hours shared by every lane: 7h–21h, stretched when someone worked earlier or later. */
function hours(people: { d: PersonDigest }[]): { start: number; end: number } {
  let start = 7;
  let end = 21;
  for (const p of people)
    for (const day of p.d.days.slice(0, MAX_DAYS))
      for (const b of day.blocks) {
        start = Math.min(start, Math.floor((b.from - day.day) / HOUR));
        end = Math.max(end, Math.ceil((b.to - day.day) / HOUR));
      }
  return { start, end };
}

/**
 * When each person worked, day by day, all on the same hours: a mark further
 * right is later, for everyone. The hours are also written out on each lane.
 */
function WorkLanes({ people }: { people: { key: string; name: string; d: PersonDigest }[] }) {
  const { start, end } = hours(people);
  const days = [...new Map(people.flatMap((p) => p.d.days).map((x) => [x.day, x.label])).entries()].sort((x, y) => y[0] - x[0]);
  const ticks = Array.from({ length: end - start + 1 }, (_, i) => start + i).filter((h) => h % 3 === 0);
  const at = (h: number) => `${((h - start) / (end - start)) * 100}%`;
  return (
    <section aria-label="Quando trabalharam">
      <div className="section-head">
        <h2>Quando trabalharam</h2>
        <p className="sub">Cada marca é um período com mudanças nas pastas.</p>
      </div>
      <div className="panel lanes">
        <div className="lanes-row lanes-scale" aria-hidden="true">
          <span />
          <span className="lanes-ticks">{ticks.map((h) => <span key={h} style={{ left: at(h) }}>{h}h</span>)}</span>
          <span />
        </div>
        {days.slice(0, MAX_DAYS).map(([day, label]) => (
          <div key={day} className="lanes-day">
            <h3>{label}</h3>
            <ul>
              {people.map((p) => {
                const work = p.d.days.find((x) => x.day === day);
                return (
                  <li key={p.key} className="lanes-row">
                    <span className="ellipsis" title={p.name}>{p.name}</span>
                    <span className="lanes-track" aria-hidden="true">
                      {ticks.map((h) => <span key={h} className="lanes-grid" style={{ left: at(h) }} />)}
                      {work?.blocks.map((b) => {
                        const from = (b.from - day) / HOUR;
                        const width = ((b.to - b.from) / HOUR / (end - start)) * 100;
                        return <span key={b.from} className="lanes-block" style={{ left: at(from), width: `max(5px, ${width}%)` }} />;
                      })}
                    </span>
                    <span className="sub">{work ? blocksSentence(work.blocks) : "sem mudanças"}</span>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
        {days.length > MAX_DAYS && <p className="sub lanes-more">E mais {days.length - MAX_DAYS === 1 ? "1 dia" : `${days.length - MAX_DAYS} dias`} nesse período.</p>}
      </div>
    </section>
  );
}

function online(key: string, devices: DeviceView[]): string {
  if (key === "local") return "Este computador";
  const d = devices.find((x) => x.id.startsWith(key));
  if (!d) return "";
  if (d.connected) return "Online agora";
  return d.lastSeen ? `Visto ${relativeTime(d.lastSeen)}` : "Nunca conectado";
}

function PersonWork({ d, name, devices, latest, recoverIn, onAll }: { d: PersonDigest; name: string; devices: DeviceView[]; latest?: ActivityEntry; recoverIn?: RecoverIn; onAll: () => void }) {
  const status = online(d.whoKey, devices);
  return (
    <article className="person-work" aria-label={name}>
      <div className="person-about">
        <h3 className="ellipsis" title={name}>{name}</h3>
        {status && <p className={status === "Online agora" ? "sub person-on" : "sub"}>{status}</p>}
        <p className="person-sentence">{digestSentence(d)}</p>
        {latest && (
          <p className="sub">
            Última mudança {relativeTime(latest.time)}: {verb(latest)} {latest.path} em {latest.folderLabel}.
          </p>
        )}
        <button className="btn" onClick={onAll} aria-label={`Ver cada mudança de ${name}`}>Ver cada mudança</button>
      </div>
      <div>
        <ul className="person-files" aria-label="Em que mais mexeu">
          {d.worked.slice(0, 5).map((f) => (
            <li key={`${f.folderId}/${f.path}`}>
              <span className="grow">
                <span className={f.deleted ? "ellipsis deleted-file" : "ellipsis"} title={`${f.folderLabel}/${f.path}`}>{f.path}</span>
                <span className="sub ellipsis">{f.folderLabel}</span>
                {f.deleted && recoverIn?.(f.folderId) && (
                  <button className="inline-link" onClick={() => recoverIn(f.folderId)?.(f.folderId, f.path)} aria-label={`Recuperar ${f.path}`}>Recuperar</button>
                )}
              </span>
              <span className={f.deleted ? "act deleted" : "act"}>{fileWorkText(f)}</span>
              <span className="sub activity-time" title={new Date(f.last).toLocaleString("pt-BR")}>{relativeTime(f.last)}</span>
            </li>
          ))}
        </ul>
        {d.worked.length > 5 && <p className="sub person-more">E mais {d.worked.length - 5 === 1 ? "1 arquivo" : `${d.worked.length - 5} arquivos`}.</p>}
      </div>
    </article>
  );
}

/**
 * What each computer worked on in the chosen period, as a short story:
 * when they worked, side by side, then a sentence and the files touched most.
 * `list` is already filtered by period and folder, newest first.
 */
export function PeopleDigest({ list, devices, myName, former, recoverIn, scope, onPick }: { list: ActivityEntry[]; devices: DeviceView[]; myName: string; former?: Former; recoverIn?: RecoverIn; scope: string; onPick: (whoKey: string) => void }) {
  const toast = useToast();
  const people = useMemo(() => {
    const keys = ["local", ...devices.map((d) => d.id.slice(0, 7))];
    for (const e of list) if (e.by && !keys.includes(e.by)) keys.push(e.by);
    return keys.map((k) => ({ key: k, d: digest(list, k), latest: list.find((e) => (e.by ?? "local") === k) }));
  }, [list, devices]);
  // The team first (most recent first), this computer last; quiet ones in one line.
  const time = (p: (typeof people)[number]) => (p.d.last ? new Date(p.d.last).getTime() : 0);
  const busy = people.filter((p) => p.d.changes > 0).sort((a, b) => (a.key === "local" ? 1 : b.key === "local" ? -1 : time(b) - time(a)));
  const quiet = people.filter((p) => p.d.changes === 0).map((p) => nameOf(p.key, devices, myName, former));
  const copy = async () => {
    const text = digestReport([...busy, ...people.filter((p) => p.d.changes === 0)].map((p) => ({ name: nameOf(p.key, devices, myName, former), d: p.d })), scope);
    try {
      await navigator.clipboard.writeText(text);
      toast("ok", "Resumo copiado. Cole num e-mail, mensagem ou documento.");
    } catch {
      toast("error", "Não foi possível copiar o resumo.");
    }
  };
  return (
    <div className="people">
      {busy.length === 0 ? (
        <Empty icon={<IconPulse size={28} />} title="Ninguém mexeu em arquivos nesse período" text="Troque o período ou a pasta para ver mais." />
      ) : (
        <>
          <WorkLanes people={busy.map((p) => ({ key: p.key, name: nameOf(p.key, devices, myName, former), d: p.d }))} />
          <section aria-label="Em que trabalharam">
            <div className="section-head">
              <h2>Em que trabalharam</h2>
              <p className="sub">Os arquivos mais mexidos de cada um.</p>
              <button className="btn" onClick={copy}><IconCopy /> Copiar resumo</button>
            </div>
            <div className="panel">
              {busy.map((p) => (
                <PersonWork key={p.key} d={p.d} name={nameOf(p.key, devices, myName, former)} devices={devices} latest={p.latest} recoverIn={recoverIn} onAll={() => onPick(p.key)} />
              ))}
            </div>
          </section>
        </>
      )}
      {quiet.length > 0 && <p className="sub">Sem mudanças nesse período: {quiet.join(", ")}.</p>}
      <p className="sub">Para ver “Bruno” no lugar do nome técnico, abra Computadores e use Dar o nome de quem usa… no menu dele.</p>
    </div>
  );
}
