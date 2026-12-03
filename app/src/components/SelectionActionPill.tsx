import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { BrandIcon } from './BrandIcon';
import { layout, radius, spacing, typography } from '../theme';
import { useTheme } from '../theme/ThemeProvider';
import { useTabBarClearance } from '../theme/tabBar';
import type { SelectionAction } from './SelectionBar';

interface SelectionActionPillProps {
  count: number;
  actions: SelectionAction[];
  onCancel: () => void;
  label?: string;
}

/**
 * Floating, thumb-reachable action pill shown while selecting. Sits above the tab bar
 * (the screen already reserves that inset) so it never pushes the list around.
 */
export function SelectionActionPill({
  count,
  actions,
  onCancel,
  label,
}: SelectionActionPillProps) {
  const { colors } = useTheme();
  const tabBarClearance = useTabBarClearance();

  return (
    <View
      style={[
        styles.wrap,
        {
          backgroundColor: colors.surface,
          borderColor: colors.border,
          bottom: tabBarClearance,
        },
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Cancel selection"
        hitSlop={8}
        onPress={onCancel}
        style={styles.close}
      >
        <BrandIcon name="close" color={colors.text} size={18} />
      </Pressable>
      <Text style={[styles.count, { color: colors.text }]} numberOfLines={1}>
        {label ?? `${count} selected`}
      </Text>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.actions}
      >
        {actions.map(action => {
          const iconOnly = Boolean(action.iconName || action.icon);
          return (
            <Pressable
              key={action.key}
              accessibilityRole="button"
              accessibilityLabel={action.label}
              onPress={action.onPress}
              style={({ pressed }) => [
                styles.action,
                iconOnly && styles.iconAction,
                {
                  backgroundColor: pressed ? colors.surface3 : colors.surface2,
                  borderColor: action.destructive ? colors.danger : colors.border,
                },
              ]}
            >
              {action.iconName ? (
                <BrandIcon
                  name={action.iconName}
                  color={action.destructive ? colors.danger : colors.text}
                  size={18}
                />
              ) : (
                action.icon
              )}
              {iconOnly ? null : (
                <Text
                  style={[
                    styles.actionText,
                    { color: action.destructive ? colors.danger : colors.text },
                  ]}
                >
                  {action.label}
                </Text>
              )}
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: spacing.lg,
    right: spacing.lg,
    minHeight: layout.miniBarHeight,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    elevation: 6,
    shadowColor: '#000',
    shadowOpacity: 0.22,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
  },
  close: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  count: {
    fontFamily: typography.family.uiMedium,
    fontSize: typography.size.caption,
    maxWidth: 84,
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingRight: spacing.xs,
  },
  action: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    minHeight: 40,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  iconAction: {
    width: 40,
    paddingHorizontal: 0,
    borderRadius: 20,
  },
  actionText: {
    fontFamily: typography.family.uiMedium,
    fontSize: typography.size.caption,
  },
});
