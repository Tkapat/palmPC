import React, { useEffect } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { BrandIcon } from './BrandIcon';
import { GlassView } from './ui/GlassView';
import { strings } from '../i18n/strings';
import { radius, spacing, typography } from '../theme';
import { useTheme } from '../theme/ThemeProvider';
import { useReduceMotion } from '../motion/reduceMotion';
import { useTransfers } from '../state/transfers';
import { formatBytes, formatPercent } from '../utils/format';

function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return '';
  }
  if (seconds < 60) {
    return `${Math.round(seconds)}s`;
  }
  if (seconds < 3600) {
    return `${Math.round(seconds / 60)}m`;
  }
  return `${Math.round(seconds / 3600)}h`;
}

export function TransferMiniBar({ onPress }: { onPress: () => void }) {
  const { colors } = useTheme();
  const reduceMotion = useReduceMotion();
  const batches = useTransfers(value => value.batches);
  const active = batches.filter(batch => batch.state === 'running' || batch.state === 'paused');
  const done = active.reduce((sum, batch) => sum + batch.bytesDone, 0);
  const total = active.reduce((sum, batch) => sum + batch.bytesTotal, 0);
  const speed = active.reduce((sum, batch) => sum + batch.speedBps, 0);
  const eta = active.reduce((sum, batch) => sum + batch.etaSec, 0);
  const filesDone = active.reduce((sum, batch) => sum + batch.filesDone, 0);
  const filesTotal = active.reduce((sum, batch) => sum + batch.filesTotal, 0);
  const paused = active.length > 0 && active.every(batch => batch.state === 'paused');
  const percent = formatPercent(done, total);
  const receiving = active[0]?.direction === 'laptop_to_phone';
  const progress = useSharedValue(percent);

  useEffect(() => {
    progress.value = reduceMotion
      ? percent
      : withTiming(percent, { duration: 240 });
  }, [percent, progress, reduceMotion]);

  const fillStyle = useAnimatedStyle(() => ({ width: `${progress.value}%` }));
  const knobStyle = useAnimatedStyle(() => ({ left: `${progress.value}%` }));

  if (active.length === 0) {
    return null;
  }

  const headline = paused
    ? strings.transfers.paused
    : `${receiving ? 'Receiving' : 'Sending'} ${filesDone} of ${filesTotal} files`;
  const meta = paused
    ? ''
    : [speed > 0 ? `${formatBytes(speed)}/s` : 'Preparing…', eta > 0 ? `${formatEta(eta)} left` : '']
        .filter(Boolean)
        .join(' · ');

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={strings.transfers.miniOpen}
      onPress={onPress}
      style={({ pressed }) => [styles.wrap, { opacity: pressed ? 0.85 : 1 }]}
    >
      <GlassView variant="surface" radius={radius.sheet} style={styles.bar}>
        <View style={styles.top}>
          <BrandIcon name="drag" size={16} color={colors.accent} />
          <Text style={[styles.label, { color: colors.text }]} numberOfLines={1}>
            {headline}
          </Text>
          <Text style={[styles.percent, { color: colors.accent }]}>{percent}%</Text>
        </View>
        <View style={styles.bottom}>
          <View style={[styles.track, { backgroundColor: colors.border }]}>
            <Animated.View
              style={[styles.fill, { backgroundColor: colors.accent }, fillStyle]}
            />
            <Animated.View
              style={[styles.knob, { backgroundColor: colors.accent }, knobStyle]}
            />
          </View>
          <Text style={[styles.meta, { color: colors.textDim }]} numberOfLines={1}>
            {meta}
          </Text>
        </View>
      </GlassView>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: {
    marginHorizontal: spacing.md,
    marginBottom: spacing.xs,
  },
  bar: {
    height: 64,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    justifyContent: 'center',
    gap: 6,
  },
  top: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  label: {
    flex: 1,
    fontFamily: typography.family.uiMedium,
    fontSize: typography.size.caption,
  },
  percent: {
    fontFamily: typography.family.mono,
    fontSize: typography.size.caption,
    fontVariant: ['tabular-nums'],
  },
  bottom: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  track: {
    flex: 1,
    height: 3,
    borderRadius: radius.pill,
  },
  fill: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    borderRadius: radius.pill,
  },
  knob: {
    position: 'absolute',
    top: -2.5,
    width: 8,
    height: 8,
    marginLeft: -4,
    borderRadius: radius.pill,
  },
  meta: {
    fontFamily: typography.family.mono,
    fontSize: typography.size.caption,
    fontVariant: ['tabular-nums'],
  },
});
