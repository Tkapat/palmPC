import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { strings } from '../i18n/strings';
import type { ConnectionState } from '../native/types';
import { radius, spacing, typography } from '../theme';
import { useTheme } from '../theme/ThemeProvider';
import { useConnection } from '../state/connection';

export const connectionLabel: Record<ConnectionState, string> = {
  CONNECTED: strings.connection.connected,
  CONNECTING: strings.connection.connecting,
  DISCOVERING: strings.connection.searching,
  DEGRADED: strings.connection.degraded,
  NO_AGENT: strings.connection.offline,
  NEEDS_REPAIR: strings.connection.needsRepair,
  LOCAL_NETWORK_DENIED: strings.connection.localNetworkDenied,
};

export function ConnectionPill({
  onPress,
  plain = false,
}: {
  onPress?: () => void;
  plain?: boolean;
}) {
  const state = useConnection(value => value.state);
  const { colors } = useTheme();
  const tint =
    state === 'CONNECTED'
      ? colors.success
      : state === 'DEGRADED' || state === 'LOCAL_NETWORK_DENIED'
        ? colors.warning
        : state === 'NEEDS_REPAIR'
          ? colors.danger
          : state === 'CONNECTING' || state === 'DISCOVERING'
            ? colors.accent
            : colors.textDim;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Connection: ${connectionLabel[state]}`}
      onPress={onPress}
      style={({ pressed }) => [
        styles.pill,
        plain && styles.plain,
        !plain && {
          backgroundColor: colors.surface2,
          borderColor: colors.border,
        },
        { opacity: pressed ? 0.75 : 1 },
      ]}
    >
      <View style={[styles.dot, { backgroundColor: tint }]} />
      <Text style={[styles.label, { color: colors.text }]} numberOfLines={1}>
        {connectionLabel[state]}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 2,
    gap: spacing.sm,
  },
  plain: {
    borderWidth: 0,
    paddingHorizontal: 0,
    paddingVertical: 0,
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  label: {
    fontFamily: typography.family.uiMedium,
    fontSize: typography.size.caption,
  },
});
