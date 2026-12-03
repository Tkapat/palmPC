import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { BrandIcon } from '../../components/BrandIcon';
import { useApi } from '../../api/useApi';
import { TransferDoneArt } from '../../components/art';
import { EmptyState } from '../../components/EmptyState';
import { Chip, IconButton } from '../../components/ui';
import { PrimaryButton } from '../../components/PrimaryButton';
import { Screen } from '../../components/Screen';
import { strings } from '../../i18n/strings';
import { useJobs } from '../../state/jobs';
import { useTransfers } from '../../state/transfers';
import type { TransferBatch, TransferItem } from '../../native/types';
import { radius, spacing, typography } from '../../theme';
import { useTheme } from '../../theme/ThemeProvider';
import { useTabBarClearance } from '../../theme/tabBar';
import { formatBytes, formatPercent } from '../../utils/format';
import { fileTypeOf } from '../../utils/searchFilter';
import type { RootStackParamList } from '../../navigation/types';
import {
  cancelBatch,
  clearFinishedBatches,
  deleteBatchOriginals,
  pauseBatch,
  retryBatch,
  resumeBatch,
} from './actions';

type TransferTypeFilter = 'all' | 'folder' | 'document' | 'image' | 'other';
type TransferDirectionFilter = 'all' | 'received' | 'sent';

const TYPE_FILTERS: Array<{ value: TransferTypeFilter; label: string }> = [
  { value: 'all', label: strings.transfers.filterAll },
  { value: 'folder', label: strings.transfers.filterFolders },
  { value: 'document', label: strings.transfers.filterDocuments },
  { value: 'image', label: strings.transfers.filterImages },
  { value: 'other', label: strings.transfers.filterOther },
];

const DIRECTION_FILTERS: Array<{ value: TransferDirectionFilter; label: string }> = [
  { value: 'all', label: strings.transfers.directionAll },
  { value: 'received', label: strings.transfers.received },
  { value: 'sent', label: strings.transfers.sent },
];

function matchesType(item: TransferItem, filter: TransferTypeFilter): boolean {
  if (filter === 'all') {
    return true;
  }
  if (filter === 'folder') {
    return item.isDir;
  }
  if (item.isDir) {
    return false;
  }
  const type = fileTypeOf(item.name);
  if (filter === 'document') {
    return type === 'doc';
  }
  if (filter === 'image') {
    return type === 'image';
  }
  return type !== 'doc' && type !== 'image';
}

function summaryLine(batch: TransferBatch): string {
  const files = `${batch.filesDone}/${batch.filesTotal} files`;
  const bytes = `${formatBytes(batch.bytesDone)} / ${formatBytes(batch.bytesTotal)}`;
  if (batch.state === 'running') {
    const speed = batch.speedBps > 0 ? `${formatBytes(batch.speedBps)}/s` : 'starting…';
    const percent = formatPercent(batch.bytesDone, batch.bytesTotal);
    return `${percent}% · ${files} · ${bytes} · ${speed}`;
  }
  if (batch.state === 'paused') {
    const percent = formatPercent(batch.bytesDone, batch.bytesTotal);
    return `${percent}% · ${files} · ${bytes} · paused`;
  }
  if (batch.state === 'done_with_errors') {
    return `${files} · ${batch.failedCount} failed`;
  }
  if (batch.state === 'failed') {
    return 'Failed';
  }
  if (batch.state === 'cancelled') {
    return `${files} · cancelled`;
  }
  return `${files} · ${bytes}`;
}

export function TransfersScreen() {
  const { colors } = useTheme();
  const tabBarClearance = useTabBarClearance();
  const batches = useTransfers(value => value.batches);
  const items = useTransfers(value => value.items);
  const [typeFilter, setTypeFilter] = useState<TransferTypeFilter>('all');
  const [directionFilter, setDirectionFilter] = useState<TransferDirectionFilter>('all');
  const jobs = useJobs(value => value.jobs);
  const upsertJob = useJobs(value => value.upsert);
  const clearFinishedJobs = useJobs(value => value.clearFinished);
  const api = useApi();
  const [error, setError] = useState<string | null>(null);
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const hasFinished = batches.some(
    batch =>
      batch.state === 'done' ||
      batch.state === 'done_with_errors' ||
      batch.state === 'failed' ||
      batch.state === 'cancelled',
  );
  const hasFinishedJobs = jobs.some(
    job => job.state === 'done' || job.state === 'failed' || job.state === 'cancelled',
  );

  const itemsByBatch = useMemo(() => {
    const map = new Map<string, TransferItem[]>();
    for (const item of items) {
      const list = map.get(item.batchId);
      if (list) {
        list.push(item);
      } else {
        map.set(item.batchId, [item]);
      }
    }
    return map;
  }, [items]);

  const visibleBatches = useMemo(
    () =>
      batches.filter(batch => {
        if (directionFilter === 'received' && batch.direction !== 'laptop_to_phone') {
          return false;
        }
        if (directionFilter === 'sent' && batch.direction !== 'phone_to_laptop') {
          return false;
        }
        if (typeFilter === 'all') {
          return true;
        }
        const batchItems = itemsByBatch.get(batch.batchId) ?? [];
        return batchItems.some(item => matchesType(item, typeFilter));
      }),
    [batches, directionFilter, itemsByBatch, typeFilter],
  );

  useEffect(() => {
    if (!api) {
      return;
    }
    const active = jobs.filter(job => job.state === 'queued' || job.state === 'running');
    if (active.length === 0) {
      return;
    }
    const timer = setInterval(() => {
      active.forEach(job => {
        api
          .getJob(job.job_id)
          .then(upsertJob)
          .catch(reason => setError(String(reason?.message ?? reason)));
      });
    }, 700);
    return () => clearInterval(timer);
  }, [api, jobs, upsertJob]);

  const run = (action: () => Promise<unknown>) => {
    action().catch(reason => setError(String(reason?.message ?? reason)));
  };

  const confirmDeleteOriginals = (batchId: string) => {
    Alert.alert(
      strings.transfers.deleteOriginalsTitle,
      strings.transfers.deleteOriginalsBody,
      [
        { text: strings.actions.cancel, style: 'cancel' },
        {
          text: strings.transfers.deleteOriginals,
          style: 'destructive',
          onPress: () => run(() => deleteBatchOriginals(batchId)),
        },
      ],
    );
  };

  return (
    <Screen scroll bottomInset={tabBarClearance}>
      <View style={styles.header}>
        <Text style={[styles.title, { color: colors.text }]}>{strings.transfers.title}</Text>
        {hasFinished ? (
          <PrimaryButton
            label={strings.transfers.clearFinished}
            onPress={() => run(clearFinishedBatches)}
            tone="neutral"
          />
        ) : null}
      </View>
      <View style={styles.filters}>
        <ScrollView
          horizontal
          bounces={false}
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.filterRow}
        >
          {TYPE_FILTERS.map(option => (
            <Chip
              key={option.value}
              label={option.label}
              selected={option.value === typeFilter}
              onPress={() => setTypeFilter(option.value)}
            />
          ))}
        </ScrollView>
        <ScrollView
          horizontal
          bounces={false}
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.filterRow}
        >
          {DIRECTION_FILTERS.map(option => (
            <Chip
              key={option.value}
              label={option.label}
              selected={option.value === directionFilter}
              onPress={() => setDirectionFilter(option.value)}
              icon={
                option.value === 'received' ? (
                  <BrandIcon name="download" color={colors.textDim} size={16} />
                ) : option.value === 'sent' ? (
                  <BrandIcon name="upload" color={colors.textDim} size={16} />
                ) : undefined
              }
            />
          ))}
        </ScrollView>
      </View>
      {error ? <Text style={[styles.meta, { color: colors.danger }]}>{error}</Text> : null}
      {jobs.length > 0 ? (
        <View style={styles.jobs}>
          <View style={styles.jobsHeader}>
            <Text style={[styles.sectionTitle, { color: colors.text }]}>
              {strings.transfers.jobs}
            </Text>
            {hasFinishedJobs ? (
              <PrimaryButton
                label={strings.transfers.clearJobs}
                onPress={clearFinishedJobs}
                tone="neutral"
              />
            ) : null}
          </View>
          {jobs.map(job => {
            const percent = formatPercent(job.progress.bytes_done, job.progress.bytes_total);
            const active = job.state === 'queued' || job.state === 'running';
            return (
              <View
                key={job.job_id}
                style={[styles.item, { backgroundColor: colors.surface, borderColor: colors.border }]}
              >
                <View style={styles.body}>
                  <Text style={[styles.name, { color: colors.text }]} numberOfLines={1}>
                    {job.op} · {job.items.length} item{job.items.length === 1 ? '' : 's'}
                  </Text>
                  <Text style={[styles.meta, { color: colors.textDim }]} numberOfLines={1}>
                    {job.state} · {job.progress.files_done}/{job.progress.files_total} files ·{' '}
                    {formatBytes(job.progress.bytes_done)} / {formatBytes(job.progress.bytes_total)}
                  </Text>
                  {active ? (
                    <View style={[styles.track, { backgroundColor: colors.surface2 }]}>
                      <View
                        style={[styles.fill, { backgroundColor: colors.accent, width: `${percent}%` }]}
                      />
                    </View>
                  ) : null}
                </View>
              </View>
            );
          })}
        </View>
      ) : null}
      {batches.length === 0 ? (
        <EmptyState
          art={<TransferDoneArt />}
          title={strings.transfers.emptyTitle}
          message={strings.transfers.emptyBody}
        />
      ) : visibleBatches.length === 0 ? (
        <Text style={[styles.meta, { color: colors.textDim }]}>
          {strings.transfers.noMatches}
        </Text>
      ) : (
        <View style={styles.list}>
          {visibleBatches.map(batch => {
            const percent = formatPercent(batch.bytesDone, batch.bytesTotal);
            const running = batch.state === 'running';
            const paused = batch.state === 'paused';
            const terminal =
              batch.state === 'done' ||
              batch.state === 'done_with_errors' ||
              batch.state === 'failed' ||
              batch.state === 'cancelled';
            return (
              <Pressable
                key={batch.batchId}
                accessibilityRole="button"
                onPress={() => navigation.navigate('TransferDetail', { id: batch.batchId })}
                style={({ pressed }) => [
                  styles.item,
                  {
                    backgroundColor: pressed ? colors.surface2 : colors.surface,
                    borderColor: colors.border,
                  },
                ]}
              >
                <View style={[styles.icon, { backgroundColor: colors.surface2 }]}>
                  {batch.direction === 'phone_to_laptop' ? (
                    <BrandIcon name="upload" color={colors.accent} size={20} />
                  ) : (
                    <BrandIcon name="download" color={colors.success} size={20} />
                  )}
                </View>
                <View style={styles.body}>
                  <Text style={[styles.name, { color: colors.text }]} numberOfLines={1}>
                    {batch.title}
                  </Text>
                  <Text style={[styles.meta, { color: colors.textDim }]} numberOfLines={1}>
                    {summaryLine(batch)}
                  </Text>
                  {running || paused ? (
                    <>
                      <View style={[styles.track, { backgroundColor: colors.surface2 }]}>
                        <View
                          style={[
                            styles.fill,
                            { backgroundColor: colors.accent, width: `${percent}%` },
                          ]}
                        />
                      </View>
                    </>
                  ) : null}
                </View>
                {running ||
                paused ||
                (terminal && (batch.failedCount > 0 || batch.sourceDeletable)) ? (
                  <View style={styles.controls}>
                    {running || paused ? (
                      <>
                        <IconButton
                          label={paused ? strings.transfers.resume : strings.transfers.pause}
                          icon={
                            paused ? (
                              <BrandIcon name="play" color={colors.text} size={18} />
                            ) : (
                              <BrandIcon name="pause" color={colors.text} size={18} />
                            )
                          }
                          onPress={() =>
                            run(() =>
                              paused ? resumeBatch(batch.batchId) : pauseBatch(batch.batchId),
                            )
                          }
                        />
                        <IconButton
                          label={strings.transfers.cancel}
                          icon={<BrandIcon name="close" color={colors.text} size={18} />}
                          onPress={() =>
                            Alert.alert(strings.transfers.cancel, batch.title, [
                              { text: strings.actions.cancel, style: 'cancel' },
                              {
                                text: strings.transfers.cancel,
                                style: 'destructive',
                                onPress: () => run(() => cancelBatch(batch.batchId)),
                              },
                            ])
                          }
                        />
                      </>
                    ) : null}
                    {terminal && batch.failedCount > 0 ? (
                      <PrimaryButton
                        label={strings.transfers.retry}
                        onPress={() => run(() => retryBatch(batch.batchId))}
                        tone="neutral"
                      />
                    ) : null}
                    {terminal && batch.sourceDeletable ? (
                      <PrimaryButton
                        label={strings.transfers.deleteOriginals}
                        onPress={() => confirmDeleteOriginals(batch.batchId)}
                        tone="neutral"
                      />
                    ) : null}
                  </View>
                ) : null}
              </Pressable>
            );
          })}
        </View>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: {
    paddingTop: spacing.md,
    paddingBottom: spacing.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  title: {
    flex: 1,
    fontFamily: typography.family.uiSemibold,
    fontSize: typography.size.hero,
  },
  jobs: { gap: spacing.sm, paddingBottom: spacing.lg },
  jobsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  sectionTitle: {
    fontFamily: typography.family.uiSemibold,
    fontSize: typography.size.callout,
  },
  filters: { gap: spacing.xs, paddingBottom: spacing.lg },
  filterRow: { flexDirection: 'row', gap: spacing.xs, paddingRight: spacing.lg },
  list: { gap: spacing.sm, paddingBottom: spacing.xxl },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: spacing.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.row,
    padding: spacing.md,
  },
  icon: {
    width: 40,
    height: 40,
    borderRadius: radius.chip,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: { flex: 1, minWidth: 140, gap: 4 },
  controls: {
    width: '100%',
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: spacing.xs,
  },
  name: { fontFamily: typography.family.uiMedium, fontSize: typography.size.body },
  meta: { fontFamily: typography.family.mono, fontSize: typography.size.caption },
  track: { height: 4, borderRadius: 2, overflow: 'hidden', marginTop: 2 },
  fill: { height: '100%' },
});
