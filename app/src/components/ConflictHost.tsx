import React, { useState } from 'react';
import { Text, StyleSheet } from 'react-native';
import { Dialog } from './ui/Dialog';
import { strings } from '../i18n/strings';
import { useTransfers } from '../state/transfers';
import { resolveConflict } from '../features/transfers/actions';
import { spacing, typography } from '../theme';
import { useTheme } from '../theme/ThemeProvider';

/**
 * Global prompt for `conflict: 'ask'` batches: the engine parks the item in `needs_decision`
 * and waits for an explicit user choice. Never auto-overwrites.
 */
export function ConflictHost() {
  const { colors } = useTheme();
  const conflicts = useTransfers(value => value.conflicts);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const conflict = conflicts[0];

  if (!conflict) {
    return null;
  }

  const choose = (action: 'rename' | 'overwrite' | 'skip', applyToBatch: boolean) => {
    setApplying(true);
    setError(null);
    resolveConflict(conflict.itemId, action, applyToBatch)
      .catch(reason => setError(String(reason?.message ?? reason)))
      .finally(() => setApplying(false));
  };

  const actions = [
    {
      label: strings.transfers.conflictSkip,
      onPress: () => choose('skip', false),
      variant: 'secondary' as const,
    },
    {
      label: strings.transfers.conflictRename,
      onPress: () => choose('rename', false),
      variant: 'secondary' as const,
    },
    {
      label: strings.transfers.conflictOverwrite,
      onPress: () => choose('overwrite', false),
      variant: 'danger' as const,
    },
    ...(conflicts.length > 1
      ? [
          {
            label: strings.transfers.conflictApplyAll,
            onPress: () => choose('rename', true),
            variant: 'primary' as const,
          },
        ]
      : []),
  ];

  return (
    <Dialog
      visible
      onClose={() => choose('skip', false)}
      title={strings.transfers.conflictTitle}
      message={strings.transfers.conflictBody.replace('{name}', conflict.name)}
      actions={actions}
    >
      {applying ? (
        <Text style={[styles.note, { color: colors.textDim }]}>
          {strings.transfers.conflictWorking}
        </Text>
      ) : null}
      {error ? (
        <Text style={[styles.note, { color: colors.danger }]}>{error}</Text>
      ) : null}
    </Dialog>
  );
}

const styles = StyleSheet.create({
  note: {
    fontFamily: typography.family.ui,
    fontSize: typography.size.caption,
    marginTop: spacing.xs,
  },
});
