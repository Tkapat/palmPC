import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTransfers } from '../state/transfers';
import { layout, spacing } from './tokens';

export function useTabBarClearance() {
  const insets = useSafeAreaInsets();
  const hasActiveTransfer = useTransfers(state =>
    state.batches.some(
      batch => batch.state === 'running' || batch.state === 'paused',
    ),
  );
  return (
    layout.tabBarHeight +
    spacing.sm +
    Math.max(insets.bottom, spacing.md) +
    spacing.md +
    (hasActiveTransfer ? layout.miniBarHeight + spacing.md : 0)
  );
}
