import gsap from 'gsap';
import type { SharedValue } from 'react-native-reanimated';
import { durations, easings, stagger } from '../theme/motion';

/**
 * Motion presets for palmPC 2.0. Every preset writes into Reanimated shared values through
 * GSAP proxy objects (GSAP cannot animate native views directly). Gesture-linked motion must
 * use Reanimated worklets instead — never these presets.
 *
 * Each preset returns a cancel function. When reduce motion is on, the final state is applied
 * immediately so the UI stays correct without animation.
 */

interface PresetOptions {
  reduceMotion?: boolean;
  delay?: number;
  onComplete?: () => void;
}

function cancelable(
  values: SharedValue<number>[],
  to: number | number[],
  duration: number,
  ease: string,
  options: PresetOptions,
): () => void {
  const { reduceMotion = false, delay = 0, onComplete } = options;
  const targets = values.map((value, index) => ({
    value: value.value,
    target: Array.isArray(to) ? (to[index] ?? to[to.length - 1]) : to,
    shared: value,
  }));

  if (reduceMotion) {
    targets.forEach(entry => {
      entry.shared.value = entry.target;
    });
    onComplete?.();
    return () => undefined;
  }

  const timeline = gsap.timeline({ onComplete });
  targets.forEach((entry, index) => {
    timeline.to(
      entry,
      {
        value: entry.target,
        duration: duration / 1000,
        ease,
        onUpdate: () => {
          entry.shared.value = entry.value;
        },
      },
      (delay + index * stagger.step) / 1000,
    );
  });

  return () => timeline.kill();
}

/** Check bubble, chips and toasts spring in. */
export function popIn(value: SharedValue<number>, options: PresetOptions = {}) {
  return cancelable([value], 1, durations.fast, easings.playful, options);
}

/** Folder open: the first rows fade + rise. Values should start at 0. */
export function enterList(values: SharedValue<number>[], options: PresetOptions = {}) {
  const limited = values.slice(0, stagger.maxItems);
  return cancelable(limited, 1, durations.base, easings.enter, options);
}

/** Success checks draw themselves in. */
export function drawCheck(value: SharedValue<number>, options: PresetOptions = {}) {
  return cancelable([value], 1, durations.slow, easings.enter, options);
}

/** Sliding tab Dot. */
export function tabDotSlide(value: SharedValue<number>, to: number, options: PresetOptions = {}) {
  return cancelable([value], to, durations.base, easings.enter, options);
}

/** Toast slide/fade in and out. */
export function toastIn(value: SharedValue<number>, options: PresetOptions = {}) {
  return cancelable([value], 1, durations.fast, easings.enter, options);
}

export function toastOut(value: SharedValue<number>, options: PresetOptions = {}) {
  return cancelable([value], 0, durations.fast, easings.exit, options);
}

/** Small dots radiating for drop success / transfer done. */
export function sparkBurst(values: SharedValue<number>[], options: PresetOptions = {}) {
  return cancelable(values, values.map(() => 1), durations.slow, easings.emphasis, options);
}

/** Breathing highlight used by the BridgeLoader. */
export function pulse(value: SharedValue<number>, options: PresetOptions = {}): () => void {
  const { reduceMotion = false } = options;
  if (reduceMotion) {
    value.value = 0.5;
    return () => undefined;
  }
  const proxy = { value: value.value };
  const animation = gsap.to(proxy, {
    value: 1,
    duration: durations.slow / 1000,
    ease: 'sine.inOut',
    yoyo: true,
    repeat: -1,
    onUpdate: () => {
      value.value = proxy.value;
    },
  });
  return () => animation.kill();
}

/** Continuous bridge hop; callers reverse direction by passing a negative speed. */
export function bridgeHop(value: SharedValue<number>, options: PresetOptions = {}): () => void {
  const { reduceMotion = false } = options;
  if (reduceMotion) {
    value.value = 0;
    return () => undefined;
  }
  const proxy = { value: value.value };
  const animation = gsap.to(proxy, {
    value: 1,
    duration: durations.hero / 1000,
    ease: 'sine.inOut',
    yoyo: true,
    repeat: -1,
    onUpdate: () => {
      value.value = proxy.value;
    },
  });
  return () => animation.kill();
}
