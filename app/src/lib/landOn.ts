/**
 * After a click on a summary: wait until the target exists (screens swap with
 * an animation), then bring it into view and move focus there, so nobody has
 * to look again for what the app just pointed at.
 */
export function landOn(id: string, avoid: Element | null = null) {
  const t0 = performance.now();
  const step = () => {
    // During the animated swap the leaving screen may still hold the same id: skip it.
    const el = Array.from(document.querySelectorAll<HTMLElement>(`[id="${id.replace(/"/g, '\\"')}"]`)).find((e) => e !== avoid);
    if (el) {
      el.scrollIntoView?.({ block: "center" });
      el.focus({ preventScroll: true });
    } else if (performance.now() - t0 < 2000) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
