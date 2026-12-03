import { useEffect, useRef } from 'react';
import {
  useAnimatedStyle,
  useSharedValue,
  type SharedValue,
} from 'react-native-reanimated';
import { enterList } from './presets';
import { useReduceMotion } from './reduceMotion';

export interface Entrance {
  /** 0 → 1 progress; start at 0 for a rise/fade, 1 for reduced motion. */
  progress: SharedValue<number>;
  style: ReturnType<typeof useAnimatedStyle>;
}

/**
 * Mount entrance for list rows and cards: fade + 8 dp rise. Honours reduce motion.
 * Call unconditionally at the top level of a component (it is a hook).
 */
export function useEntrance(delay = 0): Entrance {
  const reduceMotion = useReduceMotion();
  const progress = useSharedValue(reduceMotion ? 1 : 0);
  const cancelRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    cancelRef.current();
    cancelRef.current = enterList([progress], { delay, reduceMotion });
    if (reduceMotion) {
      progress.value = 1;
    }
    return () => cancelRef.current();
  }, [delay, progress, reduceMotion]);

  const style = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ translateY: (1 - progress.value) * 8 }],
  }));

  return { progress, style };
}
