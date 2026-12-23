// Single source of motion values. Mirrors the CSS custom properties in styles.css.

export const ease = {
  /** Reveals, entrances, draws. */
  expo: [0.19, 1, 0.22, 1],
  /** Theme swaps, glass. */
  quint: [0.22, 1, 0.36, 1],
  /** Digit roll, label morphs. */
  cubic: [0.33, 1, 0.68, 1],
  /** Feed rows. */
  feed: [0.25, 0.1, 0.25, 1],
} as const

export const dur = {
  micro: 0.12,
  fast: 0.15,
  base: 0.2,
  theme: 0.4,
  feed: 0.45,
  reveal: 0.937,
  enter: 0.7,
  draw: 1.4,
} as const

export const spring = {
  /** Nav pill, tab pills, mega menu height. */
  ui: { type: 'spring', visualDuration: 0.2, bounce: 0 },
  /** Header glass. */
  glass: { type: 'spring', visualDuration: 0.45, bounce: 0 },
  /** Outcome panels. */
  panel: { type: 'spring', duration: 0.35, bounce: 0 },
  /** Card deal-out. */
  deal: { type: 'spring', visualDuration: 0.5, bounce: 0 },
  accordionHeight: { type: 'spring', stiffness: 280, damping: 18, mass: 0.2 },
  accordionFade: {
    type: 'spring',
    stiffness: 200,
    damping: 18,
    mass: 0.5,
    delay: 0.1,
  },
} as const

export const stagger = {
  word: 0.05,
  wordStart: 0.3,
  item: 0.05,
  itemStart: 0.1,
  card: 0.12,
  deal: 0.06,
  sheet: 0.04,
} as const

/** Demo loop timings in milliseconds. */
export const loop = {
  guard: 5200,
  guardCheck: 1400,
  policy: 3200,
  cli: 2400,
  agent: 4600,
  poisonPhases: [1300, 2600, 3700],
  poisonHold: 7600,
  copyReset: 1600,
} as const
