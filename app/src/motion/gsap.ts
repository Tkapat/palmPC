import gsap from 'gsap';
import type { SharedValue } from 'react-native-reanimated';
import { durations, easings } from '../theme/motion';

export interface TweenOptions {
  /** Milliseconds, using the motion tokens. */
  duration?: number;
  ease?: string;
  delay?: number;
  reduceMotion?: boolean;
  onComplete?: () => void;
}

/**
 * GSAP cannot animate native views, so it tweens a plain proxy object whose `onUpdate` writes the
 * value into a Reanimated shared value. Reanimated then renders it on the UI thread.
 *
 * GSAP runs on the JS thread: use this for short choreography only, never gesture tracking.
 * Returns a cancel function.
 */
export function tween(
  sharedValue: SharedValue<number>,
  to: number,
  options: TweenOptions = {},
): () => void {
  const {
    duration = durations.base,
    ease = easings.enter,
    delay = 0,
    reduceMotion = false,
    onComplete,
  } = options;

  if (reduceMotion) {
    sharedValue.value = to;
    onComplete?.();
    return () => undefined;
  }

  const proxy = { value: sharedValue.value };
  const animation = gsap.to(proxy, {
    value: to,
    duration: duration / 1000,
    delay: delay / 1000,
    ease,
    onUpdate: () => {
      sharedValue.value = proxy.value;
    },
    onComplete,
  });

  return () => animation.kill();
}
