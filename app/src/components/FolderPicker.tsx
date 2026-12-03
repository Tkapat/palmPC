import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { BrandIcon } from './BrandIcon';
import { SearchBar } from './SearchBar';
import type { PalmApi } from '../api/client';
import type { Entry } from '../api/types';
import type { RootInfo } from '../native/types';
import { strings } from '../i18n/strings';
import { radius, spacing, typography } from '../theme';
import { useTheme } from '../theme/ThemeProvider';
import { joinPath } from '../utils/format';
import { Button } from './ui/Button';
import { Chip } from './ui/Chip';
import { FloatingDrawer } from './ui/FloatingDrawer';

interface FolderPickerProps {
  visible: boolean;
  api: PalmApi | null;
  roots: RootInfo[];
  initialRoot?: string | null;
  initialPath?: string;
  title: string;
  confirmLabel: string;
  onCancel: () => void;
  onSelect: (root: string, path: string) => void;
}

export function FolderPicker({
  visible,
  api,
  roots,
  initialRoot,
  initialPath = '',
  title,
  confirmLabel,
  onCancel,
  onSelect,
}: FolderPickerProps) {
  const { colors } = useTheme();
  const choices = useMemo(() => {
    const writable = roots.filter(item => item.writable);
    return writable.length > 0 ? writable : roots;
  }, [roots]);

  const [rootId, setRootId] = useState<string | null>(null);
  const [path, setPath] = useState('');
  const [dirs, setDirs] = useState<Entry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!visible) {
      return;
    }
    const fallback = choices[0]?.id ?? null;
    setRootId(initialRoot && choices.some(item => item.id === initialRoot) ? initialRoot : fallback);
    setPath(initialPath);
    setError(null);
    setQuery('');
    setCreating(false);
    setNewName('');
  }, [visible, initialRoot, initialPath, choices]);

  const filteredDirs = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? dirs.filter(dir => dir.name.toLowerCase().includes(needle)) : dirs;
  }, [dirs, query]);

  const load = useCallback(() => {
    if (!api || !rootId) {
      return;
    }
    setLoading(true);
    setError(null);
    api
      .list(rootId, { path, dirsFirst: true, sort: 'name', order: 'asc' })
      .then(result => setDirs(result.entries.filter(entry => entry.kind === 'dir')))
      .catch(reason => setError(String(reason?.message ?? reason)))
      .finally(() => setLoading(false));
  }, [api, path, rootId]);

  useEffect(() => {
    if (visible) {
      load();
    }
  }, [visible, load]);

  const up = () => {
    setPath(current => (current.includes('/') ? current.slice(0, current.lastIndexOf('/')) : ''));
  };

  const createFolder = useCallback(async () => {
    const name = newName.trim();
    if (!api || !rootId || !name) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const created = await api.mkdir(rootId, joinPath(path, name));
      setCreating(false);
      setNewName('');
      setQuery('');
      setPath(created.path);
    } catch (reason) {
      setError(String((reason as Error)?.message ?? reason));
    } finally {
      setSaving(false);
    }
  }, [api, newName, path, rootId]);

  return (
    <FloatingDrawer visible={visible} onClose={onCancel} title={title} scroll={false}>
      <ScrollView
        horizontal
        bounces={false}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.rootChips}
      >
        {choices.map(item => (
          <Chip
            key={item.id}
            label={item.name}
            selected={item.id === rootId}
            onPress={() => {
              setRootId(item.id);
              setPath('');
              setQuery('');
            }}
          />
        ))}
      </ScrollView>

      <View style={styles.searchRow}>
        <View style={styles.searchWrap}>
          <SearchBar
            value={query}
            onChangeText={setQuery}
            placeholder={strings.folderPicker.searchPlaceholder}
          />
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={strings.folderPicker.newFolder}
          accessibilityState={{ expanded: creating }}
          onPress={() => setCreating(current => !current)}
          style={({ pressed }) => [
            styles.newButton,
            { backgroundColor: pressed ? colors.surface3 : colors.surface2 },
          ]}
        >
          <BrandIcon name="folder-plus" color={colors.accent} size={20} />
        </Pressable>
      </View>

      {creating ? (
        <View style={styles.createRow}>
          <TextInput
            value={newName}
            onChangeText={setNewName}
            autoFocus
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="done"
            onSubmitEditing={createFolder}
            placeholder={strings.folderPicker.newFolderName}
            placeholderTextColor={colors.textDim}
            style={[
              styles.createInput,
              {
                backgroundColor: colors.surface2,
                borderColor: colors.border,
                color: colors.text,
              },
            ]}
          />
          <Button
            label={strings.folderPicker.create}
            size="sm"
            onPress={createFolder}
            disabled={!newName.trim() || saving}
          />
        </View>
      ) : null}

      <View style={styles.crumbs}>
        <Chip
          label={strings.laptop.up}
          icon={<BrandIcon name="chevron-left" color={colors.textDim} size={16} />}
          disabled={!path}
          onPress={up}
        />
        <Text style={[styles.path, { color: colors.textDim }]} numberOfLines={1}>
          /{path}
        </Text>
      </View>

      {error ? <Text style={[styles.error, { color: colors.danger }]}>{error}</Text> : null}

      <View style={[styles.listWrap, creating && styles.listWrapCreating]}>
        {loading ? (
          <View style={styles.loading}>
            <ActivityIndicator color={colors.accent} />
          </View>
        ) : (
          <FlatList
            data={filteredDirs}
            keyExtractor={item => item.path}
            keyboardShouldPersistTaps="handled"
            ListEmptyComponent={
              <Text style={[styles.empty, { color: colors.textDim }]}>
                {query.trim() ? strings.folderPicker.noMatches : strings.folderPicker.empty}
              </Text>
            }
            renderItem={({ item }) => (
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  setPath(item.path);
                  setQuery('');
                }}
                style={({ pressed }) => [
                  styles.row,
                  { backgroundColor: pressed ? colors.surface2 : 'transparent' },
                ]}
              >
                <BrandIcon name="folder" color={colors.accent} size={20} />
                <Text style={[styles.rowText, { color: colors.text }]} numberOfLines={1}>
                  {item.name}
                </Text>
              </Pressable>
            )}
          />
        )}
      </View>

      <Button
        label={confirmLabel}
        onPress={() => rootId && onSelect(rootId, path)}
        disabled={!rootId}
      />
    </FloatingDrawer>
  );
}

const styles = StyleSheet.create({
  rootChips: { flexDirection: 'row', gap: spacing.sm, paddingRight: spacing.lg },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  searchWrap: { flex: 1 },
  newButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  createRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  createInput: {
    flex: 1,
    height: 40,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.row,
    paddingHorizontal: spacing.md,
    fontFamily: typography.family.ui,
    fontSize: typography.size.body,
  },
  crumbs: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  path: { flex: 1, fontFamily: typography.family.mono, fontSize: typography.size.caption },
  error: { fontFamily: typography.family.ui, fontSize: typography.size.caption },
  listWrap: { minHeight: 120, maxHeight: 200 },
  listWrapCreating: { minHeight: 80, maxHeight: 100 },
  loading: { paddingVertical: spacing.xxl, alignItems: 'center' },
  empty: {
    fontFamily: typography.family.ui,
    fontSize: typography.size.caption,
    paddingVertical: spacing.lg,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 48,
    borderRadius: radius.row,
    paddingHorizontal: spacing.sm,
  },
  rowText: { flex: 1, fontFamily: typography.family.ui, fontSize: typography.size.body },
});
