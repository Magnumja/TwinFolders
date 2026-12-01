// Single source of motion values (motion-foundations). Components import
// from here; no inline durations, easings or spring constants.

export const motionTokens = {
  duration: { instant: 0.08, fast: 0.18, normal: 0.35, slow: 0.6, crawl: 1.0 },
  easing: {
    smooth: [0.22, 1, 0.36, 1] as const,
    sharp: [0.4, 0, 0.2, 1] as const,
    bounce: [0.34, 1.56, 0.64, 1] as const,
    linear: [0, 0, 1, 1] as const,
  },
  distance: { xs: 4, sm: 8, md: 16, lg: 24, xl: 48 },
  // A utility should feel steady: small press, barely-there lift.
  scale: { subtle: 0.98, press: 0.97, pop: 1.02 },
  stagger: { list: 0.06, delay: 0.05 },
} as const;

export const springs = {
  snappy: { type: "spring", stiffness: 300, damping: 30 },
  // Damped to settle without overshoot: calm, not elastic.
  gentle: { type: "spring", stiffness: 170, damping: 26 },
  bouncy: { type: "spring", stiffness: 320, damping: 26 },
  instant: { type: "spring", stiffness: 600, damping: 35 },
  release: { type: "spring", stiffness: 200, damping: 20, restDelta: 0.001 },
  /** Progress bars: settles without overshoot (an overshooting % lies). */
  progress: { type: "spring", stiffness: 140, damping: 26 },
} as const;
