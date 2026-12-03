import React, { useEffect, useRef } from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import { radius, spacing } from '../theme';
import { useTheme } from '../theme/ThemeProvider';

export function SkeletonList({ count = 6 }: { count?: number }) {
  const { colors } = useTheme();
  const opacity = useRef(new Animated.Value(0.4)).current;

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 0.9, duration: 700, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 0.4, duration: 700, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [opacity]);

  return (
    <View style={styles.list}>
      {Array.from({ length: count }).map((_, index) => (
        <Animated.View
          key={index}
          style={[
            styles.row,
            { backgroundColor: colors.surface, borderColor: colors.border, opacity },
          ]}
        >
          <View style={[styles.icon, { backgroundColor: colors.surface2 }]} />
          <View style={styles.body}>
            <View style={[styles.line, styles.lineWide, { backgroundColor: colors.surface2 }]} />
            <View style={[styles.line, styles.lineNarrow, { backgroundColor: colors.surface2 }]} />
          </View>
        </Animated.View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: spacing.sm },
  row: {
    minHeight: 56,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.row,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  icon: { width: 40, height: 40, borderRadius: radius.chip },
  body: { flex: 1, gap: spacing.sm },
  line: { height: 12, borderRadius: radius.chip },
  lineWide: { width: '70%' },
  lineNarrow: { width: '40%', height: 8 },
});
