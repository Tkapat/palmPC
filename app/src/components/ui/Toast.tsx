import React, { useEffect } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { create } from 'zustand';
import { layout, radius, spacing, typography } from '../../theme';
import { useTheme } from '../../theme/ThemeProvider';
import { toastIn } from '../../motion/presets';
import { useReduceMotion } from '../../motion/reduceMotion';

interface ToastState {
  message: string | null;
  actionLabel?: string;
  action?: () => void;
  show: (message: string, options?: ToastOptions) => void;
  hide: () => void;
}

export interface ToastOptions {
  actionLabel?: string;
  action?: () => void;
  durationMs?: number;
}

let dismissTimer: ReturnType<typeof setTimeout> | null = null;

function clearTimer() {
  if (dismissTimer) {
    clearTimeout(dismissTimer);
    dismissTimer = null;
  }
}

export const useToastStore = create<ToastState>(set => ({
  message: null,
  show: (message, options = {}) => {
    clearTimer();
    set({
      message,
      actionLabel: options.actionLabel,
      action: options.action,
    });
    dismissTimer = setTimeout(() => {
      useToastStore.getState().hide();
    }, options.durationMs ?? 3200);
  },
  hide: () => {
    clearTimer();
    set({ message: null, actionLabel: undefined, action: undefined });
  },
}));

export function showToast(message: string, options?: ToastOptions) {
  useToastStore.getState().show(message, options);
}

export function ToastHost() {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const reduceMotion = useReduceMotion();
  const message = useToastStore(state => state.message);
  const actionLabel = useToastStore(state => state.actionLabel);
  const action = useToastStore(state => state.action);
  const hide = useToastStore(state => state.hide);
  const progress = useSharedValue(0);

  useEffect(() => {
    if (!message) {
      progress.value = 0;
      return undefined;
    }
    progress.value = 0;
    return toastIn(progress, { reduceMotion });
  }, [message, progress, reduceMotion]);

  const animatedStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ translateY: (1 - progress.value) * 16 }],
  }));

  if (!message) {
    return null;
  }

  return (
    <Animated.View
      pointerEvents="box-none"
      style={[
        styles.wrap,
        { bottom: insets.bottom + layout.tabBarHeight + layout.miniBarHeight + spacing.sm },
        animatedStyle,
      ]}
    >
      <View
        accessibilityLiveRegion="polite"
        style={[styles.toast, { backgroundColor: colors.surface2, borderColor: colors.border }]}
      >
        <Text numberOfLines={2} style={[styles.text, { color: colors.text }]}>
          {message}
        </Text>
        {actionLabel && action ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={actionLabel}
            hitSlop={8}
            onPress={() => {
              action();
              hide();
            }}
            style={styles.action}
          >
            <Text style={[styles.actionText, { color: colors.accentText }]}>{actionLabel}</Text>
          </Pressable>
        ) : null}
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: spacing.lg,
    right: spacing.lg,
    alignItems: 'center',
  },
  toast: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    width: '100%',
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  text: {
    flex: 1,
    fontFamily: typography.family.uiMedium,
    fontSize: typography.size.body,
  },
  action: { paddingHorizontal: spacing.xs, paddingVertical: 2 },
  actionText: {
    fontFamily: typography.family.uiSemibold,
    fontSize: typography.size.body,
  },
});
