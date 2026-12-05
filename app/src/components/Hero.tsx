"use client";
import type { ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { motionTokens } from "../lib/motion-tokens";
import { useSafeMotion } from "../hooks/useSafeMotion";
import { IconPlus, PressButton } from "./ui";

/** The headline of a screen: title, one line, and at most one main action. */
export function Hero({ title, sub, action }: { title: string; sub: string; action?: ReactNode }) {
  const m = useSafeMotion(motionTokens.distance.xs);
  return (
    <header className="hero">
      <div className="grow">
        <AnimatePresence mode="wait" initial={false}>
          <motion.h1 key={title} initial={m.initial} animate={m.animate} exit={m.exit} transition={{ duration: motionTokens.duration.fast }}>
            {title}
          </motion.h1>
        </AnimatePresence>
        <p className="hero-sub">{sub}</p>
      </div>
      {action}
    </header>
  );
}

export function AddButton({ onClick }: { onClick: () => void }) {
  return (
    <PressButton className="btn btn-primary" onClick={onClick} title="Adicionar pasta (N)">
      <IconPlus /> Adicionar pasta
    </PressButton>
  );
}
