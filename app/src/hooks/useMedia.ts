"use client";
import { useEffect, useState } from "react";

/** Whether a media query matches, kept live. False where matchMedia is missing (tests). */
export function useMedia(query: string): boolean {
  const read = () => typeof window !== "undefined" && !!window.matchMedia?.(query).matches;
  const [on, setOn] = useState(read);
  useEffect(() => {
    const mq = window.matchMedia?.(query);
    if (!mq) return;
    const update = () => setOn(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, [query]);
  return on;
}
