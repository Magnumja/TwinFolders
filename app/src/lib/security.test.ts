import { describe, expect, it } from "vitest";
import type { SecurityCheck } from "../types";
import { localProtection } from "./security";

const chk = (ok: boolean | null): SecurityCheck => ({ id: "x", ok, title: "", detail: "" });
describe("security helpers", () => {
  it("summarizes this computer's protection", () => {
    expect(localProtection([])).toBe("unknown");
    expect(localProtection([chk(true), chk(true)])).toBe("ok");
    expect(localProtection([chk(true), chk(false)])).toBe("attention");
    expect(localProtection([chk(true), chk(null)])).toBe("unknown");
    expect(localProtection([chk(false), chk(null)])).toBe("attention");
  });
});
