export const durations = {
  instant: 80,
  fast: 160,
  base: 240,
  slow: 400,
  hero: 560,
} as const;

export const easings = {
  enter: 'power3.out',
  exit: 'power2.in',
  emphasis: 'expo.out',
  playful: 'back.out(1.7)',
} as const;

export const springs = {
  stiff: { damping: 22, stiffness: 260 },
  soft: { damping: 18, stiffness: 160 },
  snap: { damping: 26, stiffness: 320 },
} as const;

export const stagger = {
  maxItems: 12,
  step: 18,
} as const;

export const limits = {
  maxDuration: 600,
  reducedMotionMax: 120,
} as const;

export type DurationToken = keyof typeof durations;
export type EasingToken = keyof typeof easings;
export type SpringToken = keyof typeof springs;
