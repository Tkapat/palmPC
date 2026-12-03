import React from 'react';
import {
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { layout, radius, spacing, typography } from '../../theme';
import { useTheme } from '../../theme/ThemeProvider';
import { PressableScale } from './PressableScale';

interface ChipProps {
  label: string;
  onPress?: () => void;
  selected?: boolean;
  icon?: React.ReactNode;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}

export function Chip({
  label,
  onPress,
  selected = false,
  icon,
  disabled = false,
  style,
}: ChipProps) {
  const { colors } = useTheme();
  const interactive = typeof onPress === 'function';

  const content = (
    <>
      {icon ? <View style={styles.icon}>{icon}</View> : null}
      <Text
        numberOfLines={1}
        style={[
          styles.label,
          { color: selected ? colors.accentText : colors.textDim },
          selected && { fontFamily: typography.family.uiSemibold },
        ]}
      >
        {label}
      </Text>
    </>
  );

  const baseStyle = [
    styles.base,
    {
      backgroundColor: selected ? colors.accentSoft : colors.surface2,
      borderColor: selected ? colors.accent : colors.border,
      opacity: disabled ? 0.4 : 1,
    },
    style,
  ];

  if (!interactive) {
    return <View style={baseStyle}>{content}</View>;
  }

  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      scaleTo={0.94}
      style={baseStyle}
    >
      {content}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  base: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    height: layout.chipHeight,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    alignSelf: 'flex-start',
  },
  icon: { marginRight: 2 },
  label: {
    fontFamily: typography.family.uiMedium,
    fontSize: typography.size.body,
  },
});
