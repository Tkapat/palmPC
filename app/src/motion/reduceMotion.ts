import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';
import { useSettings } from '../state/settings';

/**
 * Resolves the user override first, then the system reduce-motion setting.
 * Motion helpers must use this instead of reading AccessibilityInfo directly.
 */
export function useReduceMotion(): boolean {
  const mode = useSettings(state => state.reduceMotion);
  const [system, setSystem] = useState(false);

  useEffect(() => {
    let mounted = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then(value => {
        if (mounted) {
          setSystem(value);
        }
      })
      .catch(() => undefined);

    const subscription = AccessibilityInfo.addEventListener(
      'reduceMotionChanged',
      setSystem,
    );

    return () => {
      mounted = false;
      subscription.remove();
    };
  }, []);

  if (mode === 'on') {
    return true;
  }
  if (mode === 'off') {
    return false;
  }
  return system;
}
