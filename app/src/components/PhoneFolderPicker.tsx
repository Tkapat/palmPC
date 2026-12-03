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
import { strings } from '../i18n/strings';
import { native } from '../native';
import type { PhoneEntry, PhoneRoot } from '../native/types';
import { radius, spacing, typography } from '../theme';
import { useTheme } from '../theme/ThemeProvider';
import { joinPath } from '../utils/format';
import { Button } from './ui/Button';
import { Chip } from './ui/Chip';
import { FloatingDrawer } from './ui/FloatingDrawer';

interface PhoneFolderPickerProps {
  visible: boolean;
  roots: PhoneRoot[];
  initialPath?: string;
  title: string;
  confirmLabel: string;
  onCancel: () => void;
  onSelect: (path: string) => void;
}

export function PhoneFolderPicker({
  visible,
  roots,
  initialPath = '',
  title,
  confirmLabel,
  onCancel,
  onSelect,
}: PhoneFolderPickerProps) {
  const { colors } = useTheme();
  const storageRoot = useMemo(
    () => roots.find(item => item.id === 'internal')?.path ?? roots[0]?.path ?? '',
    [roots],
  );

  const [dir, setDir] = useState('');
  const [dirs, setDirs] = useState<PhoneEntry[]>([]);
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
    setDir(initialPath || storageRoot);
    setError(null);
    setQuery('');
    setCreating(false);
    setNewName('');
  }, [visible, initialPath, storageRoot]);

  const filteredDirs = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? dirs.filter(item => item.name.toLowerCase().includes(needle)) : dirs;
  }, [dirs, query]);

  const load = useCallback(async () => {
    if (!dir) {
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const found: PhoneEntry[] = [];
      let offset = 0;
      for (;;) {
        const page = await native.listPhoneDir(dir, offset, 500);
        found.push(...page.entries.filter(entry => entry.kind === 'dir'));
        if (page.next_offset === null || found.length >= 500) {
          break;
        }
        offset = page.next_offset;
      }
      setDirs(found);
    } catch (reason) {
      setDirs([]);
      setError(String((reason as Error)?.message ?? reason));
    } finally {
      setLoading(false);
    }
  }, [dir]);

  useEffect(() => {
    if (visible) {
      load();
    }
  }, [visible, load]);

  const canUp = Boolean(dir) && dir !== storageRoot;

  const createFolder = useCallback(async () => {
    const name = newName.trim();
    if (!dir || !name) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await native.createPhoneDir(joinPath(dir, name));
      setCreating(false);
      setNewName('');
      setQuery('');
      setDir(joinPath(dir, name));
    } catch (reason) {
      setError(String((reason as Error)?.message ?? reason));
    } finally {
      setSaving(false);
    }
  }, [dir, newName]);

  return (
    <FloatingDrawer visible={visible} onClose={onCancel} title={title} scroll={false}>
      <ScrollView
        horizontal
        bounces={false}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.rootChips}
      >
        {roots.map(item => (
          <Chip
            key={item.id}
            label={item.name}
            selected={item.path === dir}
            onPress={() => {
              setDir(item.path);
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
          disabled={!canUp}
          onPress={() =>
            setDir(current => current.slice(0, current.lastIndexOf('/')) || storageRoot)
          }
        />
        <Text style={[styles.path, { color: colors.textDim }]} numberOfLines={1}>
          {dir}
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
                  setDir(item.path);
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

      <Button label={confirmLabel} onPress={() => dir && onSelect(dir)} disabled={!dir} />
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
