import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { BrandIcon } from '../../components/BrandIcon';
import type { TrashItem } from '../../api/types';
import { useApi } from '../../api/useApi';
import { EmptyState } from '../../components/EmptyState';
import { PrimaryButton } from '../../components/PrimaryButton';
import { Screen } from '../../components/Screen';
import { strings } from '../../i18n/strings';
import { radius, spacing, typography } from '../../theme';
import { useTheme } from '../../theme/ThemeProvider';
import { formatBytes, formatDate } from '../../utils/format';

export function TrashScreen() {
  const { colors } = useTheme();
  const api = useApi();
  const [roots, setRoots] = useState<Array<{ id: string; name: string }>>([]);
  const [root, setRoot] = useState<string | null>(null);
  const [items, setItems] = useState<TrashItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!api) {
      return;
    }
    let alive = true;
    api
      .roots()
      .then(result => {
        if (!alive) {
          return;
        }
        setRoots(result);
        setRoot(current => current ?? result[0]?.id ?? null);
      })
      .catch(reason => alive && setError(String(reason?.message ?? reason)));
    return () => {
      alive = false;
    };
  }, [api]);

  const load = useCallback(() => {
    if (!api || !root) {
      return;
    }
    setLoading(true);
    setError(null);
    api
      .listTrash(root, { limit: 200 })
      .then(result => setItems(result.items))
      .catch(reason => setError(String(reason?.message ?? reason)))
      .finally(() => setLoading(false));
  }, [api, root]);

  useEffect(() => {
    load();
  }, [load]);

  const restore = (item: TrashItem) => {
    if (!api || !root) {
      return;
    }
    Alert.alert(strings.trash.restoreTitle, `${item.name}\n\n${strings.trash.restoreBody}`, [
      { text: strings.actions.cancel, style: 'cancel' },
      {
        text: strings.trash.restore,
        onPress: () => {
          api
            .restoreTrash(root, item.trash_id)
            .then(load)
            .catch(reason => setError(String(reason?.message ?? reason)));
        },
      },
    ]);
  };

  const empty = () => {
    if (!api || !root) {
      return;
    }
    Alert.alert(strings.trash.emptyTitleConfirm, strings.trash.emptyBodyConfirm, [
      { text: strings.actions.cancel, style: 'cancel' },
      {
        text: strings.trash.empty,
        style: 'destructive',
        onPress: () => {
          api
            .emptyTrash(root)
            .then(load)
            .catch(reason => setError(String(reason?.message ?? reason)));
        },
      },
    ]);
  };

  return (
    <Screen scroll>
      <View style={styles.chips}>
        {roots.map(item => {
          const active = item.id === root;
          return (
            <Pressable
              key={item.id}
              onPress={() => setRoot(item.id)}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              style={[
                styles.chip,
                {
                  backgroundColor: active ? colors.accent : colors.surface2,
                  borderColor: active ? colors.accent : colors.border,
                },
              ]}
            >
              <Text style={[styles.chipText, { color: active ? colors.onAccent : colors.text }]}>
                {item.name}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {error ? <Text style={[styles.error, { color: colors.danger }]}>{error}</Text> : null}
      {loading ? (
        <ActivityIndicator color={colors.accent} style={styles.spinner} />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<BrandIcon name="trash" color={colors.textDim} size={48} />}
          title={strings.trash.emptyTitle}
          message={strings.trash.emptyBody}
        />
      ) : (
        <View style={styles.list}>
          {items.map(item => (
            <View
              key={item.trash_id}
              style={[styles.item, { backgroundColor: colors.surface, borderColor: colors.border }]}
            >
              <View style={styles.itemBody}>
                <Text style={[styles.name, { color: colors.text }]} numberOfLines={1}>
                  {item.name}
                </Text>
                <Text style={[styles.meta, { color: colors.textDim }]} numberOfLines={1}>
                  {item.original_path} · {formatBytes(item.size)} · {formatDate(item.deleted_ms)}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${strings.trash.restore} ${item.name}`}
                onPress={() => restore(item)}
                style={[styles.restore, { borderColor: colors.border }]}
              >
                <BrandIcon name="retry" color={colors.accent} size={18} />
              </Pressable>
            </View>
          ))}
          <PrimaryButton label={strings.trash.empty} onPress={empty} tone="danger" />
        </View>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, paddingVertical: spacing.md },
  chip: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 2,
  },
  chipText: { fontFamily: typography.family.uiMedium, fontSize: typography.size.caption },
  spinner: { paddingVertical: spacing.xxl },
  list: { gap: spacing.sm, paddingBottom: spacing.xxl },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.row,
    padding: spacing.md,
  },
  itemBody: { flex: 1, gap: 2 },
  name: { fontFamily: typography.family.uiMedium, fontSize: typography.size.body },
  meta: { fontFamily: typography.family.mono, fontSize: typography.size.caption },
  restore: {
    width: 40,
    height: 40,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.chip,
    alignItems: 'center',
    justifyContent: 'center',
  },
  error: { fontFamily: typography.family.ui, fontSize: typography.size.caption },
});
