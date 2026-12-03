import React, { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useReduceMotion } from '../motion/reduceMotion';
import { layout, radius, spacing, typography } from '../theme';
import { useTheme } from '../theme/ThemeProvider';
import { Button } from './ui/Button';

interface HoldToConfirmButtonProps {
  label: string;
  onConfirm: () => void;
  durationMs?: number;
  disabled?: boolean;
}

/**
 * Danger action that must be pressed and held. With reduce motion or a screen reader active
 * it degrades to a normal tap-confirm so the action is never gesture-only.
 */
export function HoldToConfirmButton({
  label,
  onConfirm,
  durationMs = 1000,
  disabled = false,
}: HoldToConfirmButtonProps) {
  const { colors } = useTheme();
  const reduceMotion = useReduceMotion();
  const [screenReader, setScreenReader] = useState(false);
  const [holding, setHolding] = useState(false);
  const progress = useRef(new Animated.Value(0)).current;
  const fired = useRef(false);

  useEffect(() => {
    let mounted = true;
    AccessibilityInfo.isScreenReaderEnabled()
      .then(value => {
        if (mounted) {
          setScreenReader(value);
        }
      })
      .catch(() => undefined);
    return () => {
      mounted = false;
      progress.stopAnimation();
    };
  }, [progress]);

  const simple = reduceMotion || screenReader;

  if (simple) {
    return (
      <Button
        label={label}
        variant="danger"
        onPress={onConfirm}
        disabled={disabled}
        accessibilityHint="Confirms the action immediately"
      />
    );
  }

  const start = () => {
    if (disabled) {
      return;
    }
    fired.current = false;
    setHolding(true);
    progress.setValue(0);
    Animated.timing(progress, {
      toValue: 1,
      duration: durationMs,
      easing: Easing.linear,
      useNativeDriver: false,
    }).start(({ finished }) => {
      if (finished && !fired.current) {
        fired.current = true;
        onConfirm();
      }
    });
  };

  const stop = () => {
    setHolding(false);
    if (!fired.current) {
      progress.stopAnimation();
      progress.setValue(0);
    }
  };

  const fillWidth = progress.interpolate({
    inputRange: [0, 1],
    outputRange: ['0%', '100%'],
  });
  const pressStyle = { opacity: disabled ? 0.4 : 1 };

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint="Press and hold to confirm"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPressIn={start}
      onPressOut={stop}
      style={[styles.button, { borderColor: colors.danger }, pressStyle]}
    >
      <Animated.View
        pointerEvents="none"
        style={[styles.fill, { backgroundColor: colors.danger, width: fillWidth }]}
      />
      <View style={styles.content}>
        <Text style={[styles.label, { color: colors.danger }]}>
          {holding ? `${label}…` : label}
        </Text>
        <Text style={[styles.hint, { color: colors.textDim }]}>Press and hold</Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: layout.touchTarget,
    borderRadius: radius.pill,
    borderWidth: 1,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
  },
  fill: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    opacity: 0.22,
  },
  content: { alignItems: 'center', gap: 1 },
  label: {
    fontFamily: typography.family.uiSemibold,
    fontSize: typography.size.callout,
  },
  hint: {
    fontFamily: typography.family.ui,
    fontSize: typography.size.caption,
  },
});
