import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { BrandIcon } from './BrandIcon';
import { strings } from '../i18n/strings';
import { radius, spacing, typography } from '../theme';
import { useTheme } from '../theme/ThemeProvider';
import { useClipboard } from '../state/clipboard';

interface ClipboardChipProps {
  onPaste: () => void;
  onClear: () => void;
  pasteDisabled?: boolean;
}

export function ClipboardChip({ onPaste, onClear, pasteDisabled = false }: ClipboardChipProps) {
  const { colors } = useTheme();
  const clipboard = useClipboard(value => value.clipboard);
  if (!clipboard) {
    return null;
  }
  const opLabel = clipboard.op === 'cut' ? strings.selection.cut : strings.selection.copy;

  return (
    <View
      style={[
        styles.chip,
        { backgroundColor: colors.surface2, borderColor: colors.border },
      ]}
    >
      <Text style={[styles.label, { color: colors.text }]} numberOfLines={1}>
        {clipboard.items.length} {strings.clipboard.items} · {opLabel}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={strings.clipboard.paste}
        disabled={pasteDisabled}
        onPress={onPaste}
        style={({ pressed }) => [
          styles.paste,
          {
            backgroundColor: pressed ? colors.surface : colors.accent,
            opacity: pasteDisabled ? 0.4 : 1,
          },
        ]}
      >
        <BrandIcon name="paste" color={colors.onAccent} size={14} />
        <Text style={[styles.pasteText, { color: colors.onAccent }]}>
          {strings.clipboard.paste}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={strings.clipboard.clear}
        hitSlop={8}
        onPress={onClear}
        style={styles.clear}
      >
        <BrandIcon name="close" color={colors.textDim} size={16} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.chip,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
  },
  label: {
    flex: 1,
    fontFamily: typography.family.uiMedium,
    fontSize: typography.size.caption,
  },
  paste: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    borderRadius: radius.chip,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs + 1,
  },
  pasteText: {
    fontFamily: typography.family.uiMedium,
    fontSize: typography.size.caption,
  },
  clear: { padding: spacing.xs },
});
