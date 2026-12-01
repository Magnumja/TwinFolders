import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { useState } from "react";
import { Tabs } from "./ui";

afterEach(cleanup);

function Harness() {
  const [v, setV] = useState<"a" | "b" | "c">("a");
  return (
    <Tabs
      label="Filtro"
      items={[
        { id: "a", label: "Todas" },
        { id: "b", label: "Ativas", count: 2 },
        { id: "c", label: "Pausadas" },
      ]}
      value={v}
      onChange={setV}
      layoutId="t"
    />
  );
}

describe("Tabs", () => {
  it("keeps only the selected tab in the Tab order and moves with the keyboard", () => {
    const ui = render(<Harness />);
    const [a, b, c] = ui.getAllByRole("tab");
    expect(ui.getByRole("tablist", { name: "Filtro" })).toBeTruthy();
    expect(a.tabIndex).toBe(0);
    expect(b.tabIndex).toBe(-1);

    a.focus();
    fireEvent.keyDown(a, { key: "ArrowRight" });
    expect(b.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(b);
    expect(b.tabIndex).toBe(0);

    fireEvent.keyDown(b, { key: "End" });
    expect(c.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(c, { key: "ArrowRight" }); // wraps to the first
    expect(a.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(a, { key: "ArrowLeft" }); // wraps to the last
    expect(c.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(c, { key: "Home" });
    expect(a.getAttribute("aria-selected")).toBe("true");
  });
});
