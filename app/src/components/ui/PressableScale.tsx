import React from 'react';
import {
  Pressable,
  type PressableProps,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useReduceMotion } from '../../motion/reduceMotion';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

interface PressableScaleProps extends Omit<PressableProps, 'style' | 'children'> {
  style?: StyleProp<ViewStyle>;
  children?: React.ReactNode;
  /** Scale reached while the finger is down (default 0.96). */
  scaleTo?: number;
}

/**
 * Pressable that gently dips on press and springs back on release. Mirrors the
 * motion spec (#5) without changing the surrounding layout: the transform is
 * applied to the same node, so rows/buttons keep their exact hit area.
 */
export function PressableScale({
  style,
  children,
  scaleTo = 0.96,
  onPressIn,
  onPressOut,
  disabled,
  ...rest
}: PressableScaleProps) {
  const reduceMotion = useReduceMotion();
  const scale = useSharedValue(1);

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  return (
    <AnimatedPressable
      {...rest}
      disabled={disabled}
      onPressIn={event => {
        if (!reduceMotion && !disabled) {
          scale.value = withTiming(scaleTo, { duration: 90 });
        }
        onPressIn?.(event);
      }}
      onPressOut={event => {
        if (!reduceMotion) {
          scale.value = withSpring(1, { damping: 12, stiffness: 320, mass: 0.5 });
        }
        onPressOut?.(event);
      }}
      style={[style, animatedStyle]}
    >
      {children}
    </AnimatedPressable>
  );
}
