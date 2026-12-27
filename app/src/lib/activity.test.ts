import { describe, expect, it } from "vitest";
import type { ActivityEntry, DeviceView } from "../types";
import { blocksSentence, collapseRuns, deletionBursts, digest, digestReport, digestSentence, fileWorkText, filterActivity, workBlocks, groupByDay, lastByWho, nameOf, summarize, verb, whoName } from "./activity";

const now = new Date("2026-11-22T15:00:00");
const e = (time: string, path: string, by?: string, action = "modified", folderId = "proj"): ActivityEntry => ({ time, folderId, folderLabel: folderId === "proj" ? "Projetos" : "Financeiro", path, action, kind: "file", by });
const list = [
  e("2026-11-22T14:50:00", "orcamento.xlsx", "NOTE1AA"),
  e("2026-11-22T09:00:00", "ata.docx"),
  e("2026-11-21T18:00:00", "velho.txt", "NOTE2AA", "deleted", "fin"),
  e("2026-10-01T10:00:00", "antigo.pdf", "NOTE1AA"),
];
const devices = [{ id: "NOTE1AA-BBBBBBB", name: "note-ana" }, { id: "NOTE2AA-BBBBBBB", name: "note-bruno" }] as DeviceView[];

describe("activity helpers", () => {
  it("names who changed it and words the action", () => {
    expect(whoName(list[0], devices, "mac-ana")).toBe("note-ana");
    expect(whoName(list[1], devices, "mac-ana")).toBe("mac-ana");
    expect(whoName(e("t", "x", "ZZZZZZZ"), devices, "m")).toBe("ZZZZZZZ");
    expect(verb(list[0])).toBe("alterou");
    expect(verb(list[2])).toBe("apagou");
  });

  it("filters by computer, folder, period and text", () => {
    const base = { who: "all", folder: "all", period: "all" as const, query: "" };
    expect(filterActivity(list, { ...base, period: "today" }, now).map((x) => x.path)).toEqual(["orcamento.xlsx", "ata.docx"]);
    expect(filterActivity(list, { ...base, period: "week" }, now)).toHaveLength(3);
    expect(filterActivity(list, { ...base, who: "local" }, now).map((x) => x.path)).toEqual(["ata.docx"]);
    expect(filterActivity(list, { ...base, who: "NOTE1AA-BBBBBBB" }, now)).toHaveLength(2);
    expect(filterActivity(list, { ...base, folder: "fin" }, now)).toHaveLength(1);
    expect(filterActivity(list, { ...base, query: "ORÇ".replace("Ç", "C") }, now).map((x) => x.path)).toEqual(["orcamento.xlsx"]);
  });

  it("groups by day and finds each computer's latest change", () => {
    const g = groupByDay(list, now);
    expect(g.map((x) => x.label)).toEqual(["Hoje", "Ontem", "1 de outubro"]);
    expect(g[0].items).toHaveLength(2);
    const last = lastByWho(list);
    expect(last.get("NOTE1AA")?.path).toBe("orcamento.xlsx");
    expect(last.get("local")?.path).toBe("ata.docx");
  });
});

describe("summary and mass-deletion alerts", () => {
  it("tallies changes and deletions per computer", () => {
    const s = summarize(list);
    expect(s.get("local")?.changes).toBe(1);
    expect(s.get("NOTE1AA")?.changes).toBe(2);
    expect(s.get("NOTE1AA")?.deletions).toBe(0);
    expect(s.get("NOTE1AA")?.last).toBe("2026-11-22T14:50:00");
    expect(s.get("NOTE2AA")?.deletions).toBe(1);
  });

  it("resolves a who-key to a name", () => {
    expect(nameOf("local", devices, "mac-ana")).toBe("mac-ana");
    expect(nameOf("NOTE2AA", devices, "mac-ana")).toBe("note-bruno");
    expect(nameOf("ZZZZZZZ", devices, "m")).toBe("ZZZZZZZ");
    expect(nameOf("ZZZZZZZ", devices, "m", { ZZZZZZZ: "Bruno" })).toBe("Bruno (desconectado)");
  });

  it("flags a rapid run of deletions by one computer", () => {
    const burst: ActivityEntry[] = [];
    for (let i = 0; i < 12; i++) {
      burst.push(e(`2026-11-22T10:${String(i).padStart(2, "0")}:00`, `f${i}.pdf`, "NOTE2AA", "deleted", "fin"));
    }
    burst.push(e("2026-11-22T11:00:00", "sozinho.pdf", "NOTE1AA", "deleted")); // lone delete: not a burst
    const b = deletionBursts(burst);
    expect(b).toHaveLength(1);
    expect(b[0].whoKey).toBe("NOTE2AA");
    expect(b[0].count).toBe(12);
    expect(b[0].from).toBe("2026-11-22T10:00:00");
    expect(b[0].to).toBe("2026-11-22T10:11:00");
  });

  it("ignores deletions spaced beyond the gap", () => {
    const slow: ActivityEntry[] = [];
    for (let i = 0; i < 12; i++) {
      slow.push(e(`2026-11-22T${String(8 + i).padStart(2, "0")}:00:00`, `f${i}.pdf`, "NOTE2AA", "deleted", "fin"));
    }
    expect(deletionBursts(slow)).toHaveLength(0);
  });
});

describe("por pessoa", () => {
  const at = (hhmm: string, path: string, by?: string, action = "modified", day = "2026-11-22") => e(`${day}T${hhmm}:00`, path, by, action);
  const work = [
    at("17:40", "contrato.docx", "NOTE2AA"),
    at("17:20", "contrato.docx", "NOTE2AA"),
    at("14:00", "peticao.docx", "NOTE2AA"),
    at("11:30", "contrato.docx", "NOTE2AA"),
    at("09:12", "rascunho.txt", "NOTE2AA", "deleted"),
    at("10:00", "outro.txt", "NOTE1AA"),
    at("16:00", "ontem.docx", "NOTE2AA", "modified", "2026-11-21"),
  ];

  it("summarizes one computer in plain words", () => {
    const d = digest(work, "NOTE2AA", now);
    expect(d.changes).toBe(6);
    expect(digestSentence(d)).toBe("Mexeu em 4 arquivos de 1 pasta (6 mudanças, 1 apagado).");
    expect(d.worked[0]).toMatchObject({ path: "contrato.docx", count: 3, deleted: false });
    expect(fileWorkText(d.worked[0])).toBe("alterou 3 vezes");
    expect(fileWorkText(d.worked.find((f) => f.path === "rascunho.txt")!)).toBe("apagou");
    expect(d.days.map((x) => x.label)).toEqual(["Hoje", "Ontem"]);
    // 09:12 · 11:30 · 14:00 · 17:20–17:40 (gaps over 1 h split blocks)
    expect(d.days[0].blocks.map((b) => b.count)).toEqual([1, 1, 1, 2]);
    expect(blocksSentence(d.days[0].blocks.slice(2))).toBe("às 14:00 e das 17:20 às 17:40");
    expect(blocksSentence(d.days[0].blocks)).toBe("entre 09:12 e 17:40, em 4 períodos");
    expect(workBlocks([0, 50 * 60_000, 3 * 3_600_000]).map((b) => b.count)).toEqual([2, 1]);
    expect(digestSentence(digest(work, "local", now))).toMatch(/^Não mexeu/);
  });

  it("joins repeated saves of a file into one row", () => {
    const runs = collapseRuns([at("14:40", "a.docx", "X"), at("14:30", "a.docx", "X"), at("14:20", "a.docx", "X"), at("14:10", "b.docx", "X"), at("13:00", "a.docx", "X")]);
    expect(runs.map((r) => [r.entry.path, r.count])).toEqual([["a.docx", 3], ["b.docx", 1], ["a.docx", 1]]);
    expect(runs[0].from).toBe("2026-11-22T14:20:00");
    // a different computer or action never merges
    expect(collapseRuns([at("14:40", "a.docx", "X"), at("14:39", "a.docx", "Y"), at("14:38", "a.docx", "Y", "deleted")])).toHaveLength(3);
  });
});

describe("resumo para copiar", () => {
  it("writes one block per person, quiet ones in one line", () => {
    const list = [e("2026-11-22T14:00:00", "contrato.docx", "NOTE2AA"), e("2026-11-22T14:20:00", "contrato.docx", "NOTE2AA")];
    const text = digestReport(
      [
        { name: "Bruno (estagiário)", d: digest(list, "NOTE2AA", now) },
        { name: "mac-ana", d: digest(list, "local", now) },
      ],
      "hoje, todas as pastas",
    );
    expect(text).toContain("Atividade nas pastas sincronizadas: hoje, todas as pastas");
    expect(text).toContain("Bruno (estagiário): Mexeu em 1 arquivo de 1 pasta (2 mudanças).");
    expect(text).toContain("  Hoje: das 14:00 às 14:20 (2 mudanças)");
    expect(text).toContain("  Em que mais mexeu: contrato.docx (alterou 2 vezes)");
    expect(text).toContain("Sem mudanças: mac-ana.");
  });
});
