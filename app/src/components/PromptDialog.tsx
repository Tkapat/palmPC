import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, TextInput } from 'react-native';
import { radius, spacing, typography } from '../theme';
import { useTheme } from '../theme/ThemeProvider';
import { Dialog } from './ui/Dialog';

interface PromptDialogProps {
  visible: boolean;
  title: string;
  label: string;
  initialValue?: string;
  confirmLabel?: string;
  allowPath?: boolean;
  allowEmpty?: boolean;
  onCancel: () => void;
  onConfirm: (value: string) => void;
}

export function PromptDialog({
  visible,
  title,
  label,
  initialValue = '',
  confirmLabel = 'Save',
  allowPath = false,
  allowEmpty = false,
  onCancel,
  onConfirm,
}: PromptDialogProps) {
  const { colors } = useTheme();
  const [value, setValue] = useState(initialValue);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (visible) {
      setValue(initialValue);
      setError(null);
    }
  }, [initialValue, visible]);

  const submit = () => {
    const name = value.trim();
    if (!name) {
      if (allowEmpty) {
        onConfirm('');
        return;
      }
      setError('Name is required');
      return;
    }
    if (name.includes('\u0000')) {
      setError('Name contains an invalid character');
      return;
    }
    if (allowPath) {
      if (
        name.startsWith('/') ||
        name.endsWith('/') ||
        name.split('/').some(part => !part || part === '.' || part === '..')
      ) {
        setError('Use a relative folder path without empty or . / .. parts');
        return;
      }
    } else if (name.includes('/')) {
      setError('Use a single name without /');
      return;
    }
    if (name.length > 255) {
      setError('Name is too long');
      return;
    }
    onConfirm(name);
  };

  return (
    <Dialog
      visible={visible}
      onClose={onCancel}
      title={title}
      actions={[
        { label: 'Cancel', onPress: onCancel, variant: 'secondary' },
        { label: confirmLabel, onPress: submit, variant: 'primary' },
      ]}
    >
      <Text style={[styles.label, { color: colors.textDim }]}>{label}</Text>
      <TextInput
        autoFocus
        selectTextOnFocus
        value={value}
        onChangeText={text => {
          setValue(text);
          setError(null);
        }}
        onSubmitEditing={submit}
        style={[
          styles.input,
          { backgroundColor: colors.surface2, borderColor: colors.border, color: colors.text },
        ]}
      />
      {error ? <Text style={[styles.error, { color: colors.danger }]}>{error}</Text> : null}
    </Dialog>
  );
}

const styles = StyleSheet.create({
  label: {
    fontFamily: typography.family.ui,
    fontSize: typography.size.caption,
  },
  input: {
    minHeight: 48,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.row,
    paddingHorizontal: spacing.md,
    fontFamily: typography.family.ui,
    fontSize: typography.size.body,
  },
  error: {
    fontFamily: typography.family.ui,
    fontSize: typography.size.caption,
  },
});
