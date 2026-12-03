import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { BrandIconName } from '../assets/brand';
import { BrandIcon } from './BrandIcon';
import { radius, spacing, typography } from '../theme';
import { useTheme } from '../theme/ThemeProvider';

export interface SelectionAction {
  key: string;
  label: string;
  icon?: React.ReactNode;
  iconName?: BrandIconName;
  onPress: () => void;
  destructive?: boolean;
}

interface SelectionBarProps {
  count: number;
  actions: SelectionAction[];
  onCancel: () => void;
}

export function SelectionBar({ count, actions, onCancel }: SelectionBarProps) {
  const { colors } = useTheme();

  return (
    <View style={[styles.bar, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Cancel selection"
        hitSlop={8}
        onPress={onCancel}
        style={styles.close}
      >
        <BrandIcon name="close" color={colors.text} size={20} />
      </Pressable>
      <Text style={[styles.count, { color: colors.text }]}>
        {count} selected
      </Text>
      <View style={styles.actions}>
        {actions.map(action => (
          <Pressable
            key={action.key}
            accessibilityRole="button"
            accessibilityLabel={action.label}
            onPress={action.onPress}
            style={({ pressed }) => [
              styles.action,
              {
                backgroundColor: pressed ? colors.surface2 : 'transparent',
                borderColor: colors.border,
              },
            ]}
          >
            {action.icon}
            <Text
              style={[
                styles.actionText,
                { color: action.destructive ? colors.danger : colors.text },
              ]}
            >
              {action.label}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  close: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  count: {
    fontFamily: typography.family.uiMedium,
    fontSize: typography.size.caption,
  },
  actions: {
    flex: 1,
    flexDirection: 'row',
    justifyContent: 'flex-end',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  action: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.chip,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs + 2,
  },
  actionText: {
    fontFamily: typography.family.uiMedium,
    fontSize: typography.size.caption,
  },
});
