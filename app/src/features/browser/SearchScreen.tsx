import React, { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TextInput, View } from 'react-native';
import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { BrandIcon } from '../../components/BrandIcon';
import type { Entry } from '../../api/types';
import type { RootInfo } from '../../native/types';
import { searchEverywhere, type SearchHit } from '../../api/searchEverywhere';
import { useApi } from '../../api/useApi';
import { NoResultsArt } from '../../components/art';
import { EmptyState } from '../../components/EmptyState';
import { FileRow } from '../../components/FileRow';
import { Screen } from '../../components/Screen';
import { strings } from '../../i18n/strings';
import { radius, spacing, typography } from '../../theme';
import { useTheme } from '../../theme/ThemeProvider';
import type { RootStackParamList } from '../../navigation/types';

export function SearchScreen() {
  const { colors } = useTheme();
  const api = useApi();
  const route = useRoute<RouteProp<RootStackParamList, 'Search'>>();
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const [query, setQuery] = useState('');
  const [roots, setRoots] = useState<RootInfo[]>([]);
  const [results, setResults] = useState<SearchHit[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searched, setSearched] = useState(false);

  useEffect(() => {
    api
      ?.roots()
      .then(setRoots)
      .catch(() => undefined);
  }, [api]);

  const submit = () => {
    const q = query.trim();
    if (!api || !q) {
      return;
    }
    setLoading(true);
    setError(null);
    setSearched(true);
    const targets =
      roots.length > 0
        ? roots
        : [
            {
              id: route.params.root,
              name: route.params.root,
              writable: false,
              free_bytes: 0,
              total_bytes: 0,
            },
          ];
    searchEverywhere(api, targets, q, {
      onPartial: (hits, progress) => {
        setResults(hits);
        setTruncated(progress.truncated);
      },
    })
      .then(response => {
        setResults(response.hits);
        setTruncated(response.truncated);
      })
      .catch(reason => setError(String(reason?.message ?? reason)))
      .finally(() => setLoading(false));
  };

  const open = (entry: Entry) => {
    navigation.navigate('FileInfo', {
      root: (entry as SearchHit).root ?? route.params.root,
      path: entry.path,
      name: entry.name,
    });
  };

  return (
    <Screen scroll>
      <View style={styles.header}>
        <View style={[styles.searchBox, { backgroundColor: colors.surface2, borderColor: colors.border }]}>
          <BrandIcon name="search" color={colors.textDim} size={18} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            onSubmitEditing={submit}
            returnKeyType="search"
            autoCapitalize="none"
            autoCorrect={false}
            placeholder={strings.search.placeholder}
            placeholderTextColor={colors.textDim}
            style={[styles.input, { color: colors.text }]}
          />
        </View>
      </View>

      {error ? <Text style={[styles.error, { color: colors.danger }]}>{error}</Text> : null}
      {loading ? (
        <View style={styles.loading}>
          <ActivityIndicator color={colors.accent} />
        </View>
      ) : searched && results.length === 0 ? (
        <EmptyState
          art={<NoResultsArt />}
          title={strings.search.emptyTitle}
          message={strings.search.emptyBody}
        />
      ) : (
        <View style={styles.list}>
          {truncated ? (
            <Text style={[styles.note, { color: colors.warning }]}>
              {strings.search.truncated}
            </Text>
          ) : null}
          {results.map(entry => (
            <FileRow
              key={`${entry.root}:${entry.path}`}
              entry={entry}
              subtitle={
                entry.path.split('/').slice(0, -1).join('/') || entry.root
              }
              onPress={open}
            />
          ))}
        </View>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: { paddingTop: spacing.md, paddingBottom: spacing.lg },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 48,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.row,
    paddingHorizontal: spacing.md,
  },
  input: {
    flex: 1,
    fontFamily: typography.family.ui,
    fontSize: typography.size.body,
    paddingVertical: spacing.sm,
  },
  loading: { paddingVertical: spacing.xxl, alignItems: 'center' },
  list: { gap: spacing.sm, paddingBottom: spacing.xxl, marginHorizontal: -spacing.sm },
  note: {
    fontFamily: typography.family.ui,
    fontSize: typography.size.caption,
  },
  error: {
    fontFamily: typography.family.ui,
    fontSize: typography.size.caption,
    paddingBottom: spacing.sm,
  },
});
