import React from 'react';
import { StyleSheet, View } from 'react-native';
import { BrandIcon } from './BrandIcon';
import { strings } from '../i18n/strings';
import type { SortKey, SortOrder } from '../utils/sortEntries';
import { spacing } from '../theme';
import { useTheme } from '../theme/ThemeProvider';
import { Button } from './ui/Button';
import { Chip } from './ui/Chip';
import { FloatingDrawer } from './ui/FloatingDrawer';

interface SortMenuProps {
  visible: boolean;
  sort: SortKey;
  order: SortOrder;
  onSortChange: (key: SortKey) => void;
  onOrderChange: (order: SortOrder) => void;
  onClose: () => void;
}

const OPTIONS: Array<{ key: SortKey; label: string }> = [
  { key: 'name', label: strings.laptop.sortName },
  { key: 'size', label: strings.laptop.sortSize },
  { key: 'mtime', label: strings.laptop.sortModified },
];

export function SortMenu({
  visible,
  sort,
  order,
  onSortChange,
  onOrderChange,
  onClose,
}: SortMenuProps) {
  const { colors } = useTheme();
  const ascending = order === 'asc';

  return (
    <FloatingDrawer visible={visible} onClose={onClose} title={strings.laptop.sortTitle}>
      <View style={styles.options}>
        {OPTIONS.map(option => (
          <Chip
            key={option.key}
            label={option.label}
            selected={option.key === sort}
            onPress={() => onSortChange(option.key)}
          />
        ))}
      </View>
      <Button
        variant="secondary"
        label={ascending ? strings.laptop.ascending : strings.laptop.descending}
        icon={
          ascending ? (
            <BrandIcon name="sort" color={colors.accent} size={18} />
          ) : (
            <BrandIcon name="arrow-up" color={colors.accent} size={18} />
          )
        }
        onPress={() => onOrderChange(ascending ? 'desc' : 'asc')}
      />
    </FloatingDrawer>
  );
}

const styles = StyleSheet.create({
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
});
