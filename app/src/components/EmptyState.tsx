import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { spacing, typography } from '../theme';
import { useTheme } from '../theme/ThemeProvider';
import { Button } from './ui/Button';

interface EmptyStateProps {
  icon?: React.ReactNode;
  art?: React.ReactNode;
  title: string;
  message?: string;
  actionLabel?: string;
  onAction?: () => void;
}

export function EmptyState({
  icon,
  art,
  title,
  message,
  actionLabel,
  onAction,
}: EmptyStateProps) {
  const { colors } = useTheme();

  return (
    <View style={styles.container}>
      {art ? (
        <View style={styles.art}>{art}</View>
      ) : icon ? (
        <View style={styles.icon}>{icon}</View>
      ) : null}
      <Text style={[styles.title, { color: colors.text }]}>{title}</Text>
      {message ? (
        <Text style={[styles.message, { color: colors.textDim }]}>{message}</Text>
      ) : null}
      {actionLabel && onAction ? (
        <Button label={actionLabel} onPress={onAction} variant="primary" size="sm" />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
    padding: spacing.xl,
  },
  icon: { marginBottom: spacing.xs },
  art: { marginBottom: spacing.sm },
  title: {
    fontFamily: typography.family.uiSemibold,
    fontSize: typography.size.title,
    textAlign: 'center',
  },
  message: {
    fontFamily: typography.family.ui,
    fontSize: typography.size.body,
    lineHeight: typography.lineHeight.body,
    textAlign: 'center',
    maxWidth: 320,
    marginBottom: spacing.sm,
  },
});
