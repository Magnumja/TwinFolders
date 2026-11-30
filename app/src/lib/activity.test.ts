import { describe, expect, it } from "vitest";
import type { ActivityEntry, DeviceView } from "../types";
import { deletionBursts, filterActivity, groupByDay, lastByWho, nameOf, summarize, verb, whoName } from "./activity";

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
