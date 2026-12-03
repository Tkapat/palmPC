import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, Text, View } from 'react-native';
import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { Entry, HashResponse } from '../../api/types';
import { useApi } from '../../api/useApi';
import { PrimaryButton } from '../../components/PrimaryButton';
import { Screen } from '../../components/Screen';
import { strings } from '../../i18n/strings';
import { radius, spacing, typography } from '../../theme';
import { useTheme } from '../../theme/ThemeProvider';
import { formatBytes, formatDate } from '../../utils/format';
import type { RootStackParamList } from '../../navigation/types';

function Row({ label, value }: { label: string; value: string }) {
  const { colors } = useTheme();
  return (
    <View style={styles.row}>
      <Text style={[styles.label, { color: colors.textDim }]}>{label}</Text>
      <Text style={[styles.value, { color: colors.text }]} selectable>
        {value}
      </Text>
    </View>
  );
}

export function FileInfoScreen() {
  const { colors } = useTheme();
  const api = useApi();
  const route = useRoute<RouteProp<RootStackParamList, 'FileInfo'>>();
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { root, path, name } = route.params;
  const [entry, setEntry] = useState<Entry | null>(null);
  const [hash, setHash] = useState<HashResponse | null>(null);
  const [hashing, setHashing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!api) {
      return;
    }
    let alive = true;
    api
      .stat(root, path)
      .then(result => alive && setEntry(result))
      .catch(reason => alive && setError(String(reason?.message ?? reason)));
    return () => {
      alive = false;
    };
  }, [api, path, root]);

  const computeHash = () => {
    if (!api) {
      return;
    }
    setHashing(true);
    setError(null);
    api
      .hash(root, path)
      .then(setHash)
      .catch(reason => setError(String(reason?.message ?? reason)))
      .finally(() => setHashing(false));
  };

  const remove = () => {
    if (!api || !entry) {
      return;
    }
    Alert.alert(strings.laptop.deleteTitle, `${name}\n\n${strings.laptop.deleteBody}`, [
      { text: strings.actions.cancel, style: 'cancel' },
      {
        text: strings.laptop.delete,
        style: 'destructive',
        onPress: () => {
          api
            .createJob({
              op: 'delete',
              root,
              items: [{ path, expect: { size: entry.size, mtime_ms: entry.mtime_ms } }],
            })
            .then(() => navigation.goBack())
            .catch(reason => setError(String(reason?.message ?? reason)));
        },
      },
    ]);
  };

  return (
    <Screen scroll>
      <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        <Text style={[styles.title, { color: colors.text }]} numberOfLines={2}>
          {name}
        </Text>
        {error ? <Text style={[styles.error, { color: colors.danger }]}>{error}</Text> : null}
        {entry ? (
          <View style={styles.rows}>
            <Row label={strings.fileInfo.path} value={`${root}/${entry.path}`} />
            <Row
              label={strings.fileInfo.size}
              value={entry.kind === 'dir' ? 'Folder' : formatBytes(entry.size)}
            />
            <Row label={strings.fileInfo.modified} value={formatDate(entry.mtime_ms)} />
            <Row label="Kind" value={entry.kind} />
          </View>
        ) : (
          <ActivityIndicator color={colors.accent} style={styles.spinner} />
        )}
      </View>

      {entry && entry.kind !== 'dir' ? (
        <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <Text style={[styles.section, { color: colors.text }]}>{strings.fileInfo.hash}</Text>
          {hash ? (
            <Text style={[styles.hash, { color: colors.textDim }]} selectable>
              {hash.sha256}
            </Text>
          ) : (
            <PrimaryButton
              label={hashing ? strings.laptop.loading : strings.fileInfo.computeHash}
              onPress={computeHash}
              disabled={hashing}
              tone="neutral"
            />
          )}
        </View>
      ) : null}

      <View style={styles.actions}>
        <PrimaryButton label={strings.laptop.delete} onPress={remove} tone="danger" disabled={!entry} />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.card,
    padding: spacing.lg,
    gap: spacing.md,
    marginTop: spacing.md,
  },
  title: {
    fontFamily: typography.family.uiSemibold,
    fontSize: typography.size.title,
  },
  rows: { gap: spacing.sm },
  row: { gap: 2 },
  label: {
    fontFamily: typography.family.uiMedium,
    fontSize: typography.size.caption,
  },
  value: {
    fontFamily: typography.family.mono,
    fontSize: typography.size.body,
  },
  section: {
    fontFamily: typography.family.uiSemibold,
    fontSize: typography.size.callout,
  },
  hash: {
    fontFamily: typography.family.mono,
    fontSize: typography.size.caption,
    lineHeight: typography.lineHeight.caption,
  },
  spinner: { paddingVertical: spacing.lg },
  error: {
    fontFamily: typography.family.ui,
    fontSize: typography.size.caption,
  },
  actions: { paddingVertical: spacing.xl },
});
