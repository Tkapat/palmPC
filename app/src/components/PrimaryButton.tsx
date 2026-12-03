import React from 'react';
import { Button, type ButtonVariant } from './ui/Button';

interface PrimaryButtonProps {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  tone?: 'accent' | 'danger' | 'neutral';
}

const TONE: Record<NonNullable<PrimaryButtonProps['tone']>, ButtonVariant> = {
  accent: 'primary',
  neutral: 'secondary',
  danger: 'danger',
};

/** Legacy wrapper: keeps call sites working while routing through the v2 pill Button. */
export function PrimaryButton({
  label,
  onPress,
  disabled = false,
  tone = 'accent',
}: PrimaryButtonProps) {
  return (
    <Button label={label} onPress={onPress} disabled={disabled} variant={TONE[tone]} />
  );
}
