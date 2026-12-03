import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { strings } from '../i18n/strings';
import { spacing, typography } from '../theme';
import { useTheme } from '../theme/ThemeProvider';
import { HoldToConfirmButton } from './HoldToConfirmButton';
import { Button } from './ui/Button';
import { FloatingDrawer } from './ui/FloatingDrawer';

interface DeleteSheetProps {
  visible: boolean;
  title: string;
  body: string;
  count: number;
  names?: string[];
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: () => void;
}

export function DeleteSheet({
  visible,
  title,
  body,
  count,
  names = [],
  confirmLabel,
  onCancel,
  onConfirm,
}: DeleteSheetProps) {
  const { colors } = useTheme();
  const preview = names.slice(0, 3);

  return (
    <FloatingDrawer visible={visible} onClose={onCancel} title={title}>
      <Text style={[styles.body, { color: colors.textDim }]}>{body}</Text>
      {preview.length > 0 ? (
        <View style={styles.names}>
          {preview.map(name => (
            <Text
              key={name}
              numberOfLines={1}
              style={[styles.name, { color: colors.text, backgroundColor: colors.surface2 }]}
            >
              {name}
            </Text>
          ))}
          {count > preview.length ? (
            <Text style={[styles.more, { color: colors.textDim }]}>
              +{count - preview.length}
            </Text>
          ) : null}
        </View>
      ) : null}
      <Button variant="secondary" label={strings.actions.cancel} onPress={onCancel} />
      <HoldToConfirmButton label={confirmLabel} onConfirm={onConfirm} />
    </FloatingDrawer>
  );
}

const styles = StyleSheet.create({
  body: {
    fontFamily: typography.family.ui,
    fontSize: typography.size.body,
    lineHeight: typography.lineHeight.body,
  },
  names: { gap: spacing.xs },
  name: {
    borderRadius: 12,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    fontFamily: typography.family.mono,
    fontSize: typography.size.caption,
  },
  more: {
    fontFamily: typography.family.uiMedium,
    fontSize: typography.size.caption,
    paddingHorizontal: spacing.md,
  },
});
