import React from 'react';
import { StyleSheet, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, {
  Defs,
  LinearGradient,
  RadialGradient,
  Rect,
  Stop,
} from 'react-native-svg';
import { spacing } from '../theme';
import { useTheme } from '../theme/ThemeProvider';

/**
 * Two static tangerine radial gradients behind the list. Gives the glass header
 * and dock something to frost without any animated/per-frame work.
 */
export function AmbientGlow() {
  const { colors, scheme } = useTheme();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const alpha = scheme === 'dark' ? 0.12 : 0.09;

  return (
    <Svg
      pointerEvents="none"
      style={[
        StyleSheet.absoluteFill,
        {
          top: -insets.top,
          left: -spacing.lg,
          width,
          height,
        },
      ]}
      viewBox="0 0 360 780"
      preserveAspectRatio="none"
    >
      <Defs>
        <RadialGradient
          id="palmGlowTop"
          cx="0"
          cy="0"
          r="1"
          gradientUnits="userSpaceOnUse"
          gradientTransform="translate(150 20) scale(250 200)"
        >
          <Stop offset="0" stopColor={colors.accent} stopOpacity={alpha*1.5} />
          <Stop offset="1" stopColor={colors.accent} stopOpacity={alpha*0.0} />
        </RadialGradient>
        <RadialGradient
          id="palmGlowBottom"
          cx="0"
          cy="0"
          r="1"
          gradientUnits="userSpaceOnUse"
          gradientTransform="translate(330 960) scale(320 300)"
        >
          <Stop offset="0" stopColor={colors.accent} stopOpacity={alpha * 0.9} />
          <Stop offset="1" stopColor={colors.accent} stopOpacity={alpha*0.2} />
        </RadialGradient>
        <LinearGradient id="palmBottomFade" x1="1" y1="0" x2="-1" y2="1">
          <Stop offset="0.62" stopColor={colors.bg} stopOpacity={0} />
          <Stop offset="0.9" stopColor={colors.bg} stopOpacity={1} />
        </LinearGradient>
      </Defs>
      <Rect width="100%" height="100%" fill="url(#palmGlowTop)" />
      <Rect width="100%" height="100%" fill="url(#palmGlowBottom)" />
      <Rect width="100%" height="100%" fill="url(#palmBottomFade)" />
    </Svg>
  );
}
