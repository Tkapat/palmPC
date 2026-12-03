import React from 'react';
import {
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { BlurView } from '@react-native-community/blur';
import { glass } from '../../theme/tokens';
import { useTheme } from '../../theme/ThemeProvider';
import { useSettings } from '../../state/settings';

type GlassVariant = 'header' | 'surface';

interface GlassViewProps {
  variant?: GlassVariant;
  radius?: number;
  style?: StyleProp<ViewStyle>;
  children?: React.ReactNode;
  glow?: boolean;
  /** Disable the native backdrop blur for very small / very cheap surfaces. */
  blur?: boolean;
}

/**
 * Frosted surface from the glass redesign. A real native backdrop blur
 * (`@react-native-community/blur`, Android eightbitlab BlurView) sits beneath a
 * tuned translucent tint so content scrolling behind the header/dock/FABs reads
 * as frosted glass. "Reduce transparency" (or an explicit `blur={false}`) drops
 * to the opaque `glass.solid` fallback with identical layout.
 */
export function GlassView({
  variant = 'surface',
  radius = 0,
  style,
  children,
  glow = false,
  blur = true,
}: GlassViewProps) {
  const { scheme } = useTheme();
  const reduce = useSettings(state => state.reduceTransparency);
  const g = glass[scheme];
  const filled = reduce || !blur;
  const fill = filled ? g.solid : g[variant].fill;

  return (
    <View
      style={[
        styles.base,
        {
          borderRadius: radius,
          backgroundColor: fill,
          borderColor: g.border,
          shadowColor: g.shadow,
        },
        glow && { borderColor: g.glow },
        style,
      ]}
    >
      {!filled ? (
        <>
          <BlurView
            style={StyleSheet.absoluteFill}
            blurType={scheme === 'dark' ? 'dark' : 'light'}
            blurRadius={Math.min(24, 20)}
            downsampleFactor={6}
            overlayColor="transparent"
            autoUpdate
            pointerEvents="none"
          />
          <View
            pointerEvents="none"
            style={[StyleSheet.absoluteFill, { backgroundColor: fill }]}
          />
          <View
            pointerEvents="none"
            style={[styles.hairline, { backgroundColor: g.hairlineTop }]}
          />
        </>
      ) : null}
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  base: {
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  hairline: {
    position: 'absolute',
    top: 0,
    left: 12,
    right: 12,
    height: StyleSheet.hairlineWidth,
  },
});
