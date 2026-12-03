import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { EmptyState } from '../../components/EmptyState';
import { PrimaryButton } from '../../components/PrimaryButton';
import { Screen } from '../../components/Screen';
import { strings } from '../../i18n/strings';
import { useTransfers } from '../../state/transfers';
import { radius, spacing, typography } from '../../theme';
import { useTheme } from '../../theme/ThemeProvider';
import { formatBytes, formatPercent } from '../../utils/format';
import type { RootStackParamList } from '../../navigation/types';
import { itemPercent } from './actions';

function Field({ label, value }: { label: string; value: string }) {
  const { colors } = useTheme();
  return (
    <View style={styles.field}>
      <Text style={[styles.label, { color: colors.textDim }]}>{label}</Text>
      <Text style={[styles.value, { color: colors.text }]}>{value}</Text>
    </View>
  );
}

export function TransferDetailScreen() {
  const { colors } = useTheme();
  const route = useRoute<RouteProp<RootStackParamList, 'TransferDetail'>>();
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const batch = useTransfers(value =>
    value.batches.find(entry => entry.batchId === route.params.id),
  );
  const allItems = useTransfers(value => value.items);
  const items = useMemo(
    () => allItems.filter(entry => entry.batchId === route.params.id),
    [allItems, route.params.id],
  );

  if (!batch) {
    return (
      <Screen>
        <EmptyState
          title={strings.transfers.emptyTitle}
          message={strings.transfers.emptyBody}
          actionLabel={strings.actions.done}
          onAction={() => navigation.goBack()}
        />
      </Screen>
    );
  }

  const percent = formatPercent(batch.bytesDone, batch.bytesTotal);
  const direction =
    batch.direction === 'phone_to_laptop' ? 'Phone → Laptop' : 'Laptop → Phone';

  return (
    <Screen scroll>
      <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        <Text style={[styles.title, { color: colors.text }]} numberOfLines={2}>
          {batch.title}
        </Text>
        <View style={[styles.track, { backgroundColor: colors.surface2 }]}>
          <View style={[styles.fill, { backgroundColor: colors.accent, width: `${percent}%` }]} />
        </View>
        <Text style={[styles.percent, { color: colors.textDim }]}>
          {batch.filesDone}/{batch.filesTotal} files · {formatBytes(batch.bytesDone)} /{' '}
          {formatBytes(batch.bytesTotal)}
          {batch.state === 'running' && batch.speedBps > 0
            ? ` · ${formatBytes(batch.speedBps)}/s`
            : ''}
        </Text>
        <View style={styles.fields}>
          <Field label={strings.transfers.direction} value={direction} />
          <Field label={strings.transfers.state} value={batch.state} />
          <Field label={strings.transfers.progress} value={`${percent}%`} />
          <Field
            label="Destination"
            value={batch.destRoot ? `${batch.destRoot}:${batch.destPath || '/'}` : batch.destPath || '/'}
          />
          {batch.failedCount > 0 ? (
            <Field label="Failed" value={`${batch.failedCount}`} />
          ) : null}
        </View>
      </View>
      <View style={styles.items}>
        {items.map(item => (
          <View
            key={item.id}
            style={[styles.row, { borderColor: colors.border, backgroundColor: colors.surface }]}
          >
            <View style={styles.rowBody}>
              <Text style={[styles.name, { color: colors.text }]} numberOfLines={1}>
                {item.name}
              </Text>
              <Text style={[styles.meta, { color: colors.textDim }]} numberOfLines={1}>
                {item.state} · {formatBytes(item.bytesDone)} / {formatBytes(item.size)}
                {item.errorCode ? ` · ${item.errorCode}` : ''}
              </Text>
              {item.state === 'running' ? (
                <View style={[styles.track, { backgroundColor: colors.surface2 }]}>
                  <View
                    style={[
                      styles.fill,
                      { backgroundColor: colors.accent, width: `${itemPercent(item)}%` },
                    ]}
                  />
                </View>
              ) : null}
            </View>
          </View>
        ))}
      </View>
      <View style={styles.actions}>
        <PrimaryButton label={strings.actions.done} tone="neutral" onPress={() => navigation.goBack()} />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: {
    marginTop: spacing.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.card,
    padding: spacing.lg,
    gap: spacing.md,
  },
  title: { fontFamily: typography.family.uiSemibold, fontSize: typography.size.title },
  track: { height: 6, borderRadius: 3, overflow: 'hidden' },
  fill: { height: '100%' },
  percent: { fontFamily: typography.family.mono, fontSize: typography.size.caption },
  fields: { gap: spacing.sm },
  field: { gap: 2 },
  label: { fontFamily: typography.family.uiMedium, fontSize: typography.size.caption },
  value: { fontFamily: typography.family.mono, fontSize: typography.size.body },
  items: { gap: spacing.xs, marginTop: spacing.md },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.row,
    padding: spacing.md,
  },
  rowBody: { flex: 1, gap: 4 },
  name: { fontFamily: typography.family.uiMedium, fontSize: typography.size.body },
  meta: { fontFamily: typography.family.mono, fontSize: typography.size.caption },
  actions: { paddingVertical: spacing.xl },
});
