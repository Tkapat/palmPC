import React from 'react';
import {
  Pressable,
  StyleSheet,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { radius, spacing } from '../../theme';
import { useTheme } from '../../theme/ThemeProvider';

interface CardProps {
  children: React.ReactNode;
  onPress?: () => void;
  onLongPress?: () => void;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}

export function Card({
  children,
  onPress,
  onLongPress,
  accessibilityLabel,
  style,
}: CardProps) {
  const { colors } = useTheme();
  const base = [
    styles.base,
    { backgroundColor: colors.surface, borderColor: colors.border },
    style,
  ];

  if (!onPress && !onLongPress) {
    return <Pressable style={base}>{children}</Pressable>;
  }

  return (
    <Pressable
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => [
        ...base,
        pressed && { backgroundColor: colors.surface2 },
      ]}
    >
      {children}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    padding: spacing.lg,
    overflow: 'hidden',
  },
});
