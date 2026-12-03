import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { BrandIcon } from '../../components/BrandIcon';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/EmptyState';
import { FolderPicker } from '../../components/FolderPicker';
import { OfflineArt } from '../../components/art';
import { Screen } from '../../components/Screen';
import { showToast } from '../../components/ui/Toast';
import { strings } from '../../i18n/strings';
import { useApi } from '../../api/useApi';
import { native } from '../../native';
import type { IncomingBatch, IncomingItem, RootInfo } from '../../native/types';
import type { RootStackParamList } from '../../navigation/types';
import { useIncoming } from '../../state/incoming';
import { incomingSpec } from '../browser/crossTransfer';
import { spacing, typography } from '../../theme';
import { useTheme } from '../../theme/ThemeProvider';
import { formatBytes } from '../../utils/format';

type Props = NativeStackScreenProps<RootStackParamList, 'Incoming'>;

function itemIcon(item: IncomingItem, color: string) {
  return item.mime.startsWith('image/') ? (
    <BrandIcon name="image" color={color} size={22} />
  ) : (
    <BrandIcon name="doc" color={color} size={22} />
  );
}

export function IncomingScreen({ route, navigation }: Props) {
  const { colors } = useTheme();
  const api = useApi();
  const { handleId } = route.params;
  const batches = useIncoming(value => value.batches);
  const addBatch = useIncoming(value => value.add);
  const removeBatch = useIncoming(value => value.remove);

  const [hydrated, setHydrated] = useState(false);
  const [roots, setRoots] = useState<RootInfo[]>([]);
  const [root, setRoot] = useState<string | null>(null);
  const [path, setPath] = useState('');
  const [picker, setPicker] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const batch: IncomingBatch | undefined = useMemo(
    () => batches.find(item => item.handleId === handleId),
    [batches, handleId],
  );

  useEffect(() => {
    if (batch) {
      setHydrated(true);
      return;
    }
    let active = true;
    native
      .sourcesPending()
      .then(pending => {
        if (!active) {
          return;
        }
        pending.forEach(addBatch);
        setHydrated(true);
      })
      .catch(() => {
        if (active) {
          setHydrated(true);
        }
      });
    return () => {
      active = false;
    };
  }, [addBatch, batch]);

  useEffect(() => {
    if (!api) {
      return;
    }
    let active = true;
    api
      .roots()
      .then(list => {
        if (!active) {
          return;
        }
        const sorted = [...list].sort((a, b) => a.name.localeCompare(b.name));
        setRoots(sorted);
        setRoot(current => {
          if (current && sorted.some(item => item.id === current)) {
            return current;
          }
          const writable = sorted.find(item => item.writable);
          return writable?.id ?? sorted[0]?.id ?? null;
        });
      })
      .catch(reason => {
        if (active) {
          setError(String((reason as Error)?.message ?? reason));
        }
      });
    return () => {
      active = false;
    };
  }, [api]);

  const chosenRoot = roots.find(item => item.id === root);

  const discard = useCallback(() => {
    Alert.alert(strings.incoming.discardTitle, strings.incoming.discardBody, [
      { text: strings.actions.cancel, style: 'cancel' },
      {
        text: strings.incoming.discard,
        style: 'destructive',
        onPress: () => {
          native.sourcesDiscard(handleId).catch(() => undefined);
          removeBatch(handleId);
          navigation.goBack();
        },
      },
    ]);
  }, [handleId, navigation, removeBatch]);

  const send = useCallback(async () => {
    if (!batch || !root) {
      return;
    }
    setSending(true);
    setError(null);
    try {
      const batchId = await native.transfersEnqueue(
        incomingSpec(batch.items, root, path, 'rename', batch.source),
      );
      useIncoming.getState().linkBatch(batchId, handleId);
      showToast(strings.incoming.sent);
      removeBatch(handleId);
      navigation.goBack();
    } catch (reason) {
      setError(String((reason as Error)?.message ?? reason));
    } finally {
      setSending(false);
    }
  }, [batch, handleId, navigation, path, removeBatch, root]);

  if (!hydrated) {
    return (
      <Screen>
        <View style={styles.center}>
          <ActivityIndicator color={colors.accent} />
        </View>
      </Screen>
    );
  }

  if (!batch) {
    return (
      <Screen>
        <EmptyState
          art={<OfflineArt />}
          title={strings.incoming.expiredTitle}
          message={strings.incoming.expiredBody}
          actionLabel={strings.actions.done}
          onAction={() => navigation.goBack()}
        />
      </Screen>
    );
  }

  if (!api) {
    return (
      <Screen>
        <EmptyState
          art={<OfflineArt />}
          title={strings.connection.offline}
          message={strings.incoming.notConnected}
          actionLabel={strings.actions.done}
          onAction={() => {
            native.sourcesDiscard(handleId).catch(() => undefined);
            removeBatch(handleId);
            navigation.goBack();
          }}
        />
      </Screen>
    );
  }

  return (
    <Screen>
      <FlatList
        data={batch.items}
        keyExtractor={item => item.handle}
        style={styles.list}
        contentContainerStyle={styles.listContent}
        ListHeaderComponent={
          <View style={styles.header}>
            <Text style={[styles.title, { color: colors.text }]}>
              {strings.incoming.title}
            </Text>
            <Text style={[styles.subtitle, { color: colors.textDim }]}>
              {batch.items.length}{' '}
              {batch.items.length === 1
                ? strings.incoming.item
                : strings.incoming.itemCount}
            </Text>
            <Card style={styles.destCard}>
              <View style={styles.destRow}>
                <BrandIcon name="folder" color={colors.accent} size={20} />
                <View style={styles.destText}>
                  <Text style={[styles.destLabel, { color: colors.textDim }]}>
                    {strings.incoming.destination}
                  </Text>
                  <Text style={[styles.destValue, { color: colors.text }]} numberOfLines={1}>
                    {chosenRoot ? `${chosenRoot.name}/${path}` : '—'}
                  </Text>
                </View>
              </View>
              <Button
                label={strings.incoming.chooseFolder}
                variant="secondary"
                size="sm"
                disabled={sending || roots.length === 0}
                onPress={() => setPicker(true)}
              />
            </Card>
            {error ? (
              <Text style={[styles.error, { color: colors.danger }]}>{error}</Text>
            ) : null}
          </View>
        }
        renderItem={({ item }) => (
          <View style={[styles.row, { borderColor: colors.border }]}>
            {itemIcon(item, colors.accent)}
            <View style={styles.rowText}>
              <Text style={[styles.name, { color: colors.text }]} numberOfLines={1}>
                {item.name}
              </Text>
              <Text style={[styles.meta, { color: colors.textDim }]} numberOfLines={1}>
                {formatBytes(item.size)} · {item.mime}
              </Text>
            </View>
          </View>
        )}
      />
      <View style={[styles.footer, { borderColor: colors.border }]}>
        <Button
          label={sending ? strings.incoming.sending : strings.incoming.send}
          onPress={send}
          disabled={sending || !root}
        />
        <Button
          label={strings.incoming.discard}
          variant="danger"
          size="sm"
          disabled={sending}
          onPress={discard}
        />
      </View>

      <FolderPicker
        visible={picker}
        api={api}
        roots={roots}
        initialRoot={root}
        initialPath={path}
        title={strings.incoming.chooseFolder}
        confirmLabel={strings.actions.done}
        onCancel={() => setPicker(false)}
        onSelect={(nextRoot, nextPath) => {
          setRoot(nextRoot);
          setPath(nextPath);
          setPicker(false);
        }}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  list: { flex: 1 },
  listContent: { paddingBottom: spacing.lg },
  header: { gap: spacing.md, paddingTop: spacing.lg },
  title: { fontFamily: typography.family.uiSemibold, fontSize: typography.size.title },
  subtitle: { fontFamily: typography.family.ui, fontSize: typography.size.body },
  destCard: { gap: spacing.md },
  destRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  destText: { flex: 1 },
  destLabel: { fontFamily: typography.family.ui, fontSize: typography.size.caption },
  destValue: { fontFamily: typography.family.mono, fontSize: typography.size.body },
  error: { fontFamily: typography.family.ui, fontSize: typography.size.body },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowText: { flex: 1 },
  name: { fontFamily: typography.family.uiMedium, fontSize: typography.size.body },
  meta: { fontFamily: typography.family.ui, fontSize: typography.size.caption, marginTop: 2 },
  footer: {
    gap: spacing.sm,
    paddingVertical: spacing.md,
    paddingBottom: spacing.xl,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
