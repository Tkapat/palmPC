import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  BackHandler,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type FlatList,
  TextInput,
} from 'react-native';
import Animated, {
  Extrapolation,
  FadeInDown,
  interpolate,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
} from 'react-native-reanimated';
import { useFocusEffect } from '@react-navigation/native';
import type { Entry } from '../../api/types';
import { useApi } from '../../api/useApi';
import { AmbientGlow } from '../../components/AmbientGlow';
import { BrandIcon } from '../../components/BrandIcon';
import { ClipboardChip } from '../../components/ClipboardChip';
import { ConnectionButton } from '../../components/ConnectionButton';
import { GlassView } from '../../components/ui/GlassView';
import { Button } from '../../components/ui/Button';
import { FloatingDrawer } from '../../components/ui/FloatingDrawer';
import { PressableScale } from '../../components/ui/PressableScale';
import { showToast } from '../../components/ui/Toast';
import { useReduceMotion } from '../../motion/reduceMotion';
import { EmptyFolderArt, NoResultsArt, PermissionArt } from '../../components/art';
import { DeleteSheet } from '../../components/DeleteSheet';
import { EmptyState } from '../../components/EmptyState';
import { FileGrid } from '../../components/FileGrid';
import { FileRow } from '../../components/FileRow';
import { FolderPicker } from '../../components/FolderPicker';
import { PromptDialog } from '../../components/PromptDialog';
import { Screen } from '../../components/Screen';
import { SearchBar } from '../../components/SearchBar';
import { SearchFilters } from '../../components/SearchFilters';
import { SelectionActionPill } from '../../components/SelectionActionPill';
import type { SelectionAction } from '../../components/SelectionBar';
import { SkeletonList } from '../../components/SkeletonList';
import { strings } from '../../i18n/strings';
import { native } from '../../native';
import type { PhoneEntry, PhoneRoot, RootInfo } from '../../native/types';
import {
  legacyStoragePermissionRequired,
  requestLegacyStoragePermission,
} from '../../native/permissions';
import { useClipboard } from '../../state/clipboard';
import { useDrag } from '../../state/drag';
import { useBrowsers } from '../../state/browsers';
import { useSelection, type SelectionItem } from '../../state/selection';
import { useSettings } from '../../state/settings';
import { radius, spacing, typography } from '../../theme';
import { useTheme } from '../../theme/ThemeProvider';
import { useTabBarClearance } from '../../theme/tabBar';
import { formatBytes, joinPath } from '../../utils/format';
import {
  matchesSearchFilter,
  type FileTypeFilter,
  type SearchKind,
} from '../../utils/searchFilter';
import { useDebouncedValue } from '../../utils/useDebouncedValue';
import { downloadSpec, uploadSpec, type TransferMode } from './crossTransfer';
import { openPhoneFile, sharePhoneFile } from './fileActions';

const PAGE = 100;
const HEADER_BASE = 156;
const HEADER_EXTRA = 44;
const HEADER_CRUMB = 40;
const HEADER_COLLAPSED = 92;
const LIST_TOP_GAP = 8;

function toItem(entry: PhoneEntry): SelectionItem {
  return {
    id: entry.path,
    name: entry.name,
    kind: entry.kind === 'dir' ? 'folder' : 'file',
    path: entry.path,
    size: entry.size,
  };
}

export function PhoneScreen() {
  const { colors } = useTheme();
  const reduceMotion = useReduceMotion();
  const tabBarClearance = useTabBarClearance();
  const api = useApi();

  const selection = useSelection(value => value.browsers.phone);
  const enter = useSelection(value => value.enter);
  const toggle = useSelection(value => value.toggle);
  const selectAll = useSelection(value => value.selectAll);
  const clearSelection = useSelection(value => value.clear);
  const selecting = selection.mode === 'selecting';

  const dragActive = useDrag(value => value.active);
  const beginDrag = useDrag(value => value.begin);
  const setPhoneLocation = useBrowsers(value => value.setPhone);
  const setActiveBrowser = useBrowsers(value => value.setActive);
  const refreshNonce = useBrowsers(value => value.refresh);

  const clipboard = useClipboard(value => value.clipboard);
  const setClipboard = useClipboard(value => value.setClipboard);
  const clearClipboard = useClipboard(value => value.clear);

  const [granted, setGranted] = useState<boolean | null>(null);
  const [roots, setRoots] = useState<PhoneRoot[]>([]);
  const [dir, setDir] = useState('');
  const [entries, setEntries] = useState<PhoneEntry[]>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const nextOffsetRef = useRef<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [view, setView] = useState<'list' | 'grid'>('list');
  const [moreOpen, setMoreOpen] = useState(false);
  const scrollY = useSharedValue(0);
  const listRef = useRef<FlatList<PhoneEntry>>(null);
  const searchRef = useRef<React.ComponentRef<typeof TextInput>>(null);

  const [query, setQuery] = useState('');
  const debouncedQuery = useDebouncedValue(query, 280);
  const [results, setResults] = useState<PhoneEntry[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchKind, setSearchKind] = useState<SearchKind>('all');
  const [fileType, setFileType] = useState<FileTypeFilter>('all');
  const searchMode = query.trim().length > 0;

  useEffect(() => {
    if (!query.trim()) {
      setSearchKind('all');
      setFileType('all');
    }
  }, [query]);

  const [laptopRoots, setLaptopRoots] = useState<RootInfo[]>([]);
  const [sendTargets, setSendTargets] = useState<PhoneEntry[] | null>(null);
  const [deleteTargets, setDeleteTargets] = useState<PhoneEntry[] | null>(null);
  const [pickerVisible, setPickerVisible] = useState(false);

  const requestRef = useRef(0);

  const storageRoot = useMemo(
    () => roots.find(item => item.id === 'internal')?.path ?? roots[0]?.path ?? '',
    [roots],
  );
  const phoneStorage = useMemo(
    () => roots.find(item => item.id === 'internal') ?? roots[0],
    [roots],
  );

  useEffect(() => {
    setPhoneLocation({
      path: dir || storageRoot,
      rootName: 'This phone',
      writable: true,
    });
  }, [dir, setPhoneLocation, storageRoot]);

  useFocusEffect(
    useCallback(() => {
      setActiveBrowser('phone');
    }, [setActiveBrowser]),
  );
  const canUp = Boolean(dir) && dir !== storageRoot;
  const relative = storageRoot && dir.startsWith(storageRoot)
    ? dir.slice(storageRoot.length).replace(/^\//, '')
    : dir;

  const refreshAccess = useCallback(async () => {
    try {
      const ok = await native.hasAllFilesAccess();
      setGranted(ok);
      if (!ok) {
        return;
      }
      const list = await native.getPhoneRoots();
      setRoots(list);
      setDir(current => current || list[0]?.path || '');
    } catch (reason) {
      setGranted(false);
      setError(String((reason as Error)?.message ?? reason));
    }
  }, []);

  useEffect(() => {
    refreshAccess();
    const subscription = AppState.addEventListener('change', next => {
      if (next === 'active') {
        refreshAccess();
      }
    });
    return () => subscription.remove();
  }, [refreshAccess]);

  const load = useCallback(
    async (reset: boolean) => {
      if (!dir) {
        return;
      }
      const offset = reset ? 0 : nextOffsetRef.current;
      if (!reset && offset === null) {
        return;
      }
      const request = ++requestRef.current;
      if (reset) {
        setLoading(true);
      } else {
        setLoadingMore(true);
      }
      setError(null);
      try {
        const listing = await native.listPhoneDir(dir, offset ?? 0, PAGE);
        if (request !== requestRef.current) {
          return;
        }
        setEntries(current => {
          if (reset) {
            return listing.entries;
          }
          const seen = new Set(current.map(item => item.path));
          return [...current, ...listing.entries.filter(item => !seen.has(item.path))];
        });
        nextOffsetRef.current = listing.next_offset;
        setNextOffset(listing.next_offset);
      } catch (reason) {
        if (request === requestRef.current) {
          if (reset) {
            setEntries([]);
          }
          setError(String((reason as Error)?.message ?? reason));
        }
      } finally {
        if (request === requestRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [dir],
  );

  useEffect(() => {
    if (!dir) {
      return;
    }
    nextOffsetRef.current = null;
    setNextOffset(null);
    load(true);
  }, [dir, load]);

  useEffect(() => {
    scrollY.value = 0;
    listRef.current?.scrollToOffset({ offset: 0, animated: false });
  }, [dir, searchMode, scrollY]);

  useEffect(() => {
    if (refreshNonce > 0) {
      load(true);
    }
    // Only react to explicit refresh bumps; `load` changes with sort/path on its own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshNonce]);

  useEffect(() => {
    const q = debouncedQuery.trim();
    if (!q || !storageRoot) {
      setResults([]);
      setSearching(false);
      return;
    }
    let alive = true;
    setSearching(true);
    native
      .searchPhone(storageRoot, q, 200)
      .then(response => {
        if (alive) {
          setResults(response.entries);
        }
      })
      .catch(reason => {
        if (alive) {
          setError(String((reason as Error)?.message ?? reason));
        }
      })
      .finally(() => {
        if (alive) {
          setSearching(false);
        }
      });
    return () => {
      alive = false;
    };
  }, [debouncedQuery, storageRoot]);

  const filteredResults = useMemo(
    () => results.filter(entry => matchesSearchFilter(entry, searchKind, fileType)),
    [fileType, results, searchKind],
  );

  const grant = useCallback(async () => {
    setError(null);
    try {
      if (legacyStoragePermissionRequired()) {
        const ok = await requestLegacyStoragePermission();
        if (!ok) {
          setError(strings.phone.permissionBody);
          return;
        }
        await refreshAccess();
      } else {
        await native.openAllFilesSettings();
      }
    } catch (reason) {
      setError(String((reason as Error)?.message ?? reason));
    }
  }, [refreshAccess]);

  const up = useCallback(() => {
    if (!canUp) {
      return;
    }
    setQuery('');
    clearSelection('phone');
    setDir(current => current.slice(0, current.lastIndexOf('/')) || storageRoot);
  }, [canUp, clearSelection, storageRoot]);

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (query.length > 0) {
        setQuery('');
        searchRef.current?.blur();
        return true;
      }
      if (selecting) {
        clearSelection('phone');
        return true;
      }
      if (canUp) {
        up();
        return true;
      }
      return false;
    });
    return () => subscription.remove();
  }, [canUp, clearSelection, query, selecting, up]);

  const beginSend = useCallback(
    async (targets: PhoneEntry[]) => {
      if (!api) {
        setError(strings.phone.notConnected);
        return;
      }
      if (targets.length === 0) {
        return;
      }
      try {
        const list = await api.roots();
        setLaptopRoots(list);
        setSendTargets(targets);
        setPickerVisible(true);
      } catch (reason) {
        setError(String((reason as Error)?.message ?? reason));
      }
    },
    [api],
  );

  const performSend = useCallback(
    async (root: string, destDir: string, mode: TransferMode) => {
      const targets = sendTargets ?? [];
      setPickerVisible(false);
      setSendTargets(null);
      if (targets.length === 0) {
        return;
      }
      try {
        await native.transfersEnqueue(uploadSpec(targets, root, destDir, mode, 'rename'));
        clearSelection('phone');
        showToast(`${strings.phone.sent} · ${targets.length}`);
        load(true);
      } catch (reason) {
        setError(String((reason as Error)?.message ?? reason));
      }
    },
    [clearSelection, load, sendTargets],
  );

  const handleOpen = useCallback(async (entry: PhoneEntry) => {
    try {
      const opened = await openPhoneFile(native, entry);
      if (!opened) {
        Alert.alert(entry.name, undefined, [
          { text: strings.phone.share, onPress: () => sharePhoneFile(native, entry) },
          { text: strings.actions.cancel, style: 'cancel' },
        ]);
      }
    } catch (reason) {
      setError(String((reason as Error)?.message ?? reason));
    }
  }, []);

  const confirmDelete = useCallback(
    (targets: PhoneEntry[]) => {
      if (targets.length === 0) {
        return;
      }
      setDeleteTargets(targets);
    },
    [],
  );

  const confirmDeleteTargets = useCallback(async () => {
    const targets = deleteTargets ?? [];
    if (targets.length === 0) {
      return;
    }
    try {
      for (const entry of targets) {
        await native.deletePhonePath(entry.path);
      }
      setDeleteTargets(null);
      clearSelection('phone');
      load(true);
    } catch (reason) {
      setDeleteTargets(null);
      setError(String((reason as Error)?.message ?? reason));
    }
  }, [clearSelection, deleteTargets, load]);

  const onPressEntry = useCallback(
    (entry: PhoneEntry) => {
      if (selecting) {
        toggle('phone', toItem(entry));
        return;
      }
      if (entry.kind === 'dir') {
        setQuery('');
        clearSelection('phone');
        setDir(entry.path);
      } else {
        handleOpen(entry);
      }
    },
    [clearSelection, handleOpen, selecting, toggle],
  );

  const entryByPath = useMemo(() => {
    const map = new Map<string, PhoneEntry>();
    for (const entry of entries) {
      map.set(entry.path, entry);
    }
    for (const entry of results) {
      map.set(entry.path, entry);
    }
    return map;
  }, [entries, results]);

  const selectedItems = Object.values(selection.selected);
  const selectedEntries = selectedItems.map<PhoneEntry>(item => {
    const path = item.path ?? item.id;
    return (
      entryByPath.get(path) ?? {
        name: item.name,
        path,
        kind: item.kind === 'folder' ? 'dir' : 'file',
        size: item.size ?? 0,
        mtime_ms: 0,
      }
    );
  });

  const startSelectionDrag = useCallback(async () => {
    if (selectedEntries.length === 0) {
      return;
    }
    const sessionId = `phone-${Date.now().toString(36)}`;
    const label =
      selectedEntries.length === 1
        ? selectedEntries[0].name
        : `${selectedEntries.length} items`;
    beginDrag({ kind: 'phone', entries: selectedEntries, label }, sessionId);
    native
      .hapticsPlay('lift', useSettings.getState().hapticsMode)
      .catch(() => undefined);
    try {
      await native.startDrag(label, selectedEntries.length, sessionId);
    } catch (reason) {
      useDrag.getState().end();
      showToast(String((reason as Error)?.message ?? reason));
    }
  }, [beginDrag, selectedEntries]);

  const onLongPressEntry = useCallback(
    (entry: PhoneEntry) => {
      if (selecting) {
        if (selection.selected[entry.path]) {
          startSelectionDrag();
        } else {
          toggle('phone', toItem(entry));
        }
      } else {
        enter('phone', toItem(entry));
      }
    },
    [enter, selection.selected, selecting, startSelectionDrag, toggle],
  );

  const copySelection = useCallback(
    (op: 'copy' | 'cut') => {
      if (selectedEntries.length === 0) {
        return;
      }
      setClipboard({
        op,
        source: 'phone',
        items: selectedEntries.map(item => toItem(item)),
      });
      clearSelection('phone');
      showToast(op === 'cut' ? strings.clipboard.cut : strings.clipboard.copied);
    },
    [clearSelection, selectedEntries, setClipboard],
  );

  const pasteFromClipboard = useCallback(async () => {
    const clip = clipboard;
    if (!clip) {
      return;
    }
    if (clip.source === 'phone') {
      showToast(strings.clipboard.pasteUnsupported);
      return;
    }
    if (!clip.root || !dir) {
      return;
    }
    const targets: Entry[] = clip.items
      .filter(item => Boolean(item.path))
      .map(item => ({
        name: item.name,
        path: item.path as string,
        kind: item.kind === 'folder' ? 'dir' : 'file',
        size: item.size ?? 0,
        mtime_ms: 0,
      }));
    try {
      await native.transfersEnqueue(
        downloadSpec(clip.root, targets, dir, clip.op === 'cut' ? 'move' : 'copy', 'rename'),
      );
      clearClipboard();
      load(true);
    } catch (reason) {
      setError(String((reason as Error)?.message ?? reason));
    }
  }, [clearClipboard, clipboard, dir, load]);

  const selectionActions = useMemo<SelectionAction[]>(() => {
    const actions: SelectionAction[] = [];
    if (selectedEntries.length > 0) {
      actions.push({
        key: 'clipboardCopy',
        label: strings.selection.copy,
        iconName: 'copy',
        onPress: () => copySelection('copy'),
      });
      actions.push({
        key: 'clipboardCut',
        label: strings.selection.cut,
        iconName: 'cut',
        onPress: () => copySelection('cut'),
      });
      actions.push({
        key: 'send',
        label: strings.selection.send,
        iconName: 'send',
        onPress: () => beginSend(selectedEntries),
      });
    }
    if (selectedEntries.length === 1 && selectedEntries[0].kind === 'file') {
      actions.push({
        key: 'share',
        label: strings.selection.share,
        iconName: 'share',
        onPress: () => {
          sharePhoneFile(native, selectedEntries[0]).catch(reason =>
            setError(String((reason as Error)?.message ?? reason)),
          );
        },
      });
    }
    actions.push({
      key: 'delete',
      label: strings.selection.delete,
      iconName: 'trash',
      destructive: true,
      onPress: () => confirmDelete(selectedEntries),
    });
    return actions;
  }, [beginSend, confirmDelete, copySelection, selectedEntries]);

  const createFolder = useCallback(
    async (value: string) => {
      const name = value.trim();
      if (!name || !dir) {
        return;
      }
      try {
        await native.createPhoneDir(joinPath(dir, name));
        setCreating(false);
        load(true);
      } catch (reason) {
        setError(String((reason as Error)?.message ?? reason));
      }
    },
    [dir, load],
  );

  const data = searchMode ? filteredResults : entries;
  const searchingNow = searching || query.trim() !== debouncedQuery.trim();
  const listEmpty = searchMode
    ? !searchingNow
    : !loading;

  const headerExpanded =
    HEADER_BASE +
    (searchMode ? HEADER_EXTRA : 0) +
    (!searchMode && canUp ? HEADER_CRUMB : 0) +
    (error ? 34 : 0);

  const onScroll = useAnimatedScrollHandler({
    onScroll: event => {
      scrollY.value = event.contentOffset.y;
    },
  });
  const headerStyle = useAnimatedStyle(() => ({
    height: interpolate(
      scrollY.value,
      [0, 80],
      [headerExpanded, HEADER_COLLAPSED],
      Extrapolation.CLAMP,
    ),
  }));
  // Keep the header and list offset stable when selection starts; otherwise rows jump under the
  // finger the moment the first item is selected.
  const extrasStyle = useAnimatedStyle(() => ({
    opacity: interpolate(scrollY.value, [0, 50], [1, 0], Extrapolation.CLAMP),
    transform: [
      {
        translateY: interpolate(scrollY.value, [0, 80], [0, -14], Extrapolation.CLAMP),
      },
    ],
  }));
  const titleStyle = useAnimatedStyle(() => ({
    transform: [
      {
        scale: selecting
          ? 1
          : interpolate(scrollY.value, [0, 80], [1, 0.84], Extrapolation.CLAMP),
      },
    ],
  }));

  return (
    <Screen>
      {!granted ? (
        <View style={styles.header}>
          <Text style={[styles.title, { color: colors.text }]} numberOfLines={1}>
            {strings.phone.title}
          </Text>
          <ConnectionButton plain />
        </View>
      ) : null}

      {granted === null ? (
        <View style={styles.loading}>
          <ActivityIndicator color={colors.accent} />
        </View>
      ) : !granted ? (
        <EmptyState
          art={<PermissionArt />}
          title={strings.phone.permissionTitle}
          message={strings.phone.permissionBody}
          actionLabel={strings.phone.grant}
          onAction={grant}
        />
      ) : (
        <View style={styles.browser}>
          <AmbientGlow />

          <Animated.FlatList
            ref={listRef}
            key={view}
            style={[styles.list, view === 'list' && styles.listBleed]}
            onScroll={onScroll}
            scrollEventThrottle={16}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={[
              styles.listContent,
              {
                paddingTop: headerExpanded + LIST_TOP_GAP,
                paddingBottom: tabBarClearance + 100,
              },
            ]}
            columnWrapperStyle={view === 'grid' ? styles.gridRow : undefined}
            numColumns={view === 'grid' ? 2 : 1}
            data={data}
            keyExtractor={item => item.path}
            keyboardShouldPersistTaps="handled"
            onEndReachedThreshold={0.4}
            onEndReached={() => {
              if (!searchMode && nextOffset !== null && !loadingMore) {
                load(false);
              }
            }}
            ListEmptyComponent={
              (!searchMode && loading) || (searchMode && searchingNow) ? (
                <SkeletonList count={searchMode ? 4 : 6} />
              ) : listEmpty ? (
                searchMode ? (
                  <EmptyState art={<NoResultsArt />} title={strings.phone.noMatches} />
                ) : (
                  <EmptyState art={<EmptyFolderArt />} title={strings.phone.emptyFolder} />
                )
              ) : undefined
            }
            ListFooterComponent={
              loadingMore ? <SkeletonList count={2} /> : undefined
            }
            renderItem={({ item, index }) => (
              <Animated.View
                style={[styles.cell, view === 'grid' && styles.gridCell]}
                entering={
                  reduceMotion || index > 11
                    ? undefined
                    : FadeInDown.duration(240).delay(index * 18)
                }
              >
                {view === 'grid' ? (
                  <FileGrid
                    entry={item as Entry}
                    selecting={selecting}
                    selected={Boolean(selection.selected[item.path])}
                    onPress={() => onPressEntry(item)}
                    onLongPress={() => onLongPressEntry(item)}
                    dropZoneId={
                      dragActive && item.kind === 'dir'
                        ? `phone:${item.path}`
                        : undefined
                    }
                    dropDestination={
                      dragActive && item.kind === 'dir'
                        ? {
                            kind: 'phone',
                            path: item.path,
                            label: item.name,
                          }
                        : null
                    }
                  />
                ) : (
                  <FileRow
                    entry={item as Entry}
                    selecting={selecting}
                    selected={Boolean(selection.selected[item.path])}
                    onPress={() => onPressEntry(item)}
                    onLongPress={() => onLongPressEntry(item)}
                    dropZoneId={
                      dragActive && item.kind === 'dir'
                        ? `phone:${item.path}`
                        : undefined
                    }
                    dropDestination={
                      dragActive && item.kind === 'dir'
                        ? {
                            kind: 'phone',
                            path: item.path,
                            label: item.name,
                          }
                        : null
                    }
                  />
                )}
              </Animated.View>
            )}
          />

          <Animated.View style={[styles.headerOverlay, headerStyle]}>
            <GlassView variant="header" radius={30} style={styles.headerGlass}>
              <View style={styles.titleRow}>
                {selecting ? (
                  <>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={strings.actions.cancel}
                      onPress={() => clearSelection('phone')}
                      style={[styles.circleButton, { backgroundColor: colors.surface2 }]}
                    >
                      <BrandIcon name="close" color={colors.text} size={20} />
                    </Pressable>
                    <Animated.Text
                      style={[styles.agentName, styles.grow, { color: colors.text }]}
                      numberOfLines={1}
                    >
                      {selectedItems.length} selected
                    </Animated.Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={strings.selection.selectAll}
                      onPress={() => selectAll('phone', data.map(toItem))}
                      style={styles.selectAll}
                    >
                      <Text style={[styles.selectAllText, { color: colors.accent }]}>
                        {strings.selection.selectAll}
                      </Text>
                    </Pressable>
                  </>
                ) : (
                  <>
                    <Animated.View style={[styles.grow, titleStyle]}>
                      <Text
                        style={[styles.agentName, { color: colors.text }]}
                        numberOfLines={1}
                      >
                        {strings.phone.title}
                      </Text>
                      <ConnectionButton plain />
                    </Animated.View>
                    {phoneStorage && phoneStorage.total_bytes > 0 ? (
                      <Text
                        style={[styles.storageText, { color: colors.textDim }]}
                        numberOfLines={1}
                      >
                        {`${formatBytes(phoneStorage.free_bytes)} ${strings.storage.freeOf} ${formatBytes(
                          phoneStorage.total_bytes,
                        )}`}
                      </Text>
                    ) : null}
                    <View style={styles.tools}>
                      <PressableScale
                        accessibilityRole="button"
                        accessibilityLabel={
                          view === 'list' ? strings.laptop.viewGrid : strings.laptop.viewList
                        }
                        onPress={() =>
                          setView(current => (current === 'list' ? 'grid' : 'list'))
                        }
                        scaleTo={0.9}
                        style={[styles.circleButton, { backgroundColor: colors.surface2 }]}
                      >
                        <BrandIcon
                          name={view === 'list' ? 'grid' : 'list'}
                          color={colors.text}
                          size={20}
                        />
                      </PressableScale>
                      <PressableScale
                        accessibilityRole="button"
                        accessibilityLabel={strings.actions.more}
                        onPress={() => setMoreOpen(true)}
                        scaleTo={0.9}
                        style={[styles.circleButton, { backgroundColor: colors.surface2 }]}
                      >
                        <BrandIcon name="more" color={colors.text} size={20} />
                      </PressableScale>
                    </View>
                  </>
                )}
              </View>

              <Animated.View style={[styles.extras, extrasStyle]}>
                <SearchBar
                  ref={searchRef}
                  value={query}
                  onChangeText={setQuery}
                  placeholder={strings.phone.searchPlaceholder}
                />

                <View style={styles.chipRow}>
                  <ScrollView
                    horizontal
                    bounces={false}
                    showsHorizontalScrollIndicator={false}
                    style={styles.grow}
                    contentContainerStyle={styles.rootChips}
                  >
                    {roots.map(item => {
                      const active = item.path === dir;
                      return (
                        <Pressable
                          key={item.id}
                          accessibilityRole="button"
                          accessibilityState={{ selected: active }}
                          onPress={() => {
                            setQuery('');
                            clearSelection('phone');
                            setDir(item.path);
                          }}
                          style={[
                            styles.rootChip,
                            { backgroundColor: active ? colors.accent : colors.surface2 },
                          ]}
                        >
                          <Text
                            style={[
                              styles.rootChipText,
                              { color: active ? colors.onAccent : colors.text },
                            ]}
                          >
                            {item.name}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </ScrollView>
                </View>

                {searchMode ? (
                  <>
                    <SearchFilters
                      kind={searchKind}
                      onKindChange={next => {
                        setSearchKind(next);
                        if (next !== 'file') {
                          setFileType('all');
                        }
                      }}
                      fileType={fileType}
                      onFileTypeChange={setFileType}
                    />
                    <Text style={[styles.path, { color: colors.textDim }]} numberOfLines={1}>
                      {searchingNow
                        ? strings.phone.searching
                        : `${filteredResults.length} · ${strings.laptop.search}`}
                    </Text>
                  </>
                ) : canUp ? (
                  <View style={styles.crumbs}>
                    <Pressable
                      accessibilityRole="button"
                      onPress={up}
                      style={[styles.crumb, { backgroundColor: colors.surface2 }]}
                    >
                      <BrandIcon name="chevron-left" color={colors.text} size={16} />
                      <Text style={[styles.crumbText, { color: colors.text }]}>
                        {strings.phone.up}
                      </Text>
                    </Pressable>
                    <Text style={[styles.path, { color: colors.textDim }]} numberOfLines={1}>
                      /{relative}
                    </Text>
                  </View>
                ) : null}

                {error ? (
                  <Text style={[styles.error, { color: colors.danger }]} numberOfLines={2}>
                    {error}
                  </Text>
                ) : null}
              </Animated.View>
            </GlassView>
          </Animated.View>

          <View
            style={[styles.clipboardWrap, { bottom: tabBarClearance + 74 }]}
            pointerEvents="box-none"
          >
            <ClipboardChip
              onPaste={pasteFromClipboard}
              onClear={clearClipboard}
              pasteDisabled={clipboard?.source === 'phone'}
            />
          </View>

          {selecting ? (
            <SelectionActionPill
              count={selectedItems.length}
              actions={selectionActions}
              onCancel={() => clearSelection('phone')}
            />
          ) : (
            <View
              style={[styles.fabGroup, { bottom: tabBarClearance }]}
              pointerEvents="box-none"
            >
              {error ? (
                <PressableScale
                  accessibilityRole="button"
                  accessibilityLabel={strings.actions.retry}
                  onPress={() => load(true)}
                  scaleTo={0.94}
                  style={styles.retryChip}
                >
                  <BrandIcon name="retry" color={colors.text} size={16} />
                  <Text style={[styles.retryText, { color: colors.text }]}>
                    {strings.actions.retry}
                  </Text>
                </PressableScale>
              ) : null}
              <PressableScale
                accessibilityRole="button"
                accessibilityLabel={strings.phone.newFolder}
                disabled={!dir}
                onPress={() => setCreating(true)}
                scaleTo={0.9}
                style={{ opacity: dir ? 1 : 0.4 }}
              >
                <GlassView variant="surface" radius={26} style={styles.glassFab}>
                  <BrandIcon name="folder-plus" color={colors.text} size={22} />
                </GlassView>
              </PressableScale>
            </View>
          )}

          <FloatingDrawer
            visible={moreOpen}
            onClose={() => setMoreOpen(false)}
            title={strings.actions.more}
          >
            <View style={styles.moreList}>
              <Button
                variant="secondary"
                label={strings.phone.refresh}
                icon={<BrandIcon name="retry" color={colors.text} size={18} />}
                onPress={() => {
                  setMoreOpen(false);
                  load(true);
                }}
              />
            </View>
          </FloatingDrawer>
        </View>
      )}

      <PromptDialog
        visible={creating}
        title={strings.phone.newFolderTitle}
        label={strings.phone.newFolderLabel}
        confirmLabel={strings.phone.newFolder}
        onCancel={() => setCreating(false)}
        onConfirm={createFolder}
      />

      <FolderPicker
        visible={pickerVisible}
        api={api}
        roots={laptopRoots}
        title={strings.phone.sendToFolder}
        confirmLabel={strings.phone.sendToLaptop}
        onCancel={() => {
          setPickerVisible(false);
          setSendTargets(null);
        }}
        onSelect={(root, destDir) => {
          const targets = sendTargets ?? [];
          if (targets.length === 0) {
            return;
          }
          Alert.alert(
            strings.phone.transferTitle,
            `${targets.length}\n\n${strings.phone.transferMoveBody}`,
            [
              {
                text: strings.selection.move,
                style: 'destructive',
                onPress: () => performSend(root, destDir, 'move'),
              },
              {
                text: strings.selection.copy,
                onPress: () => performSend(root, destDir, 'copy'),
              },
              { text: strings.actions.cancel, style: 'cancel' },
            ],
          );
        }}
      />

      <DeleteSheet
        visible={deleteTargets !== null}
        title={strings.phone.deleteTitle}
        body={`${deleteTargets?.length ?? 0}\n\n${strings.phone.deleteBody}`}
        count={deleteTargets?.length ?? 0}
        names={deleteTargets?.map(entry => entry.name) ?? []}
        confirmLabel={strings.phone.delete}
        onCancel={() => setDeleteTargets(null)}
        onConfirm={confirmDeleteTargets}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  cell: { flex: 1 },
  gridCell: { maxWidth: '50%' },
  header: {
    paddingTop: spacing.md,
    paddingBottom: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  title: {
    flexShrink: 1,
    fontFamily: typography.family.uiSemibold,
    fontSize: typography.size.hero,
  },
  browser: { flex: 1, paddingBottom: spacing.sm },
  headerOverlay: {
    position: 'absolute',
    top: 0,
    left: -spacing.lg,
    right: -spacing.lg,
    zIndex: 20,
    elevation: 20,
  },
  headerGlass: {
    flex: 1,
    borderTopLeftRadius: 30,
    borderTopRightRadius: 30,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: spacing.md,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 48,
  },
  grow: { flex: 1 },
  agentName: {
    fontFamily: typography.family.uiSemibold,
    fontSize: 30,
    lineHeight: 34,
    letterSpacing: -0.8,
  },
  storageText: {
    fontFamily: typography.family.ui,
    fontSize: typography.size.caption,
    paddingHorizontal: spacing.xs,
  },
  tools: { flexDirection: 'row', gap: spacing.sm },
  circleButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  extras: { gap: spacing.sm, marginTop: spacing.xs },
  chipRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  rootChips: { flexDirection: 'row', gap: spacing.sm, paddingRight: spacing.lg },
  rootChip: {
    height: 30,
    justifyContent: 'center',
    borderRadius: radius.pill,
    paddingHorizontal: spacing.md,
  },
  rootChipText: {
    fontFamily: typography.family.uiMedium,
    fontSize: 13,
  },
  crumbs: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  crumb: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.sm,
    paddingVertical: 4,
  },
  crumbText: {
    fontFamily: typography.family.uiMedium,
    fontSize: 12,
  },
  path: {
    flex: 1,
    fontFamily: typography.family.mono,
    fontSize: 11,
  },
  error: {
    fontFamily: typography.family.ui,
    fontSize: 12,
  },
  selectAll: {
    height: 40,
    justifyContent: 'center',
    paddingHorizontal: spacing.xs,
  },
  selectAllText: {
    fontFamily: typography.family.uiSemibold,
    fontSize: 13,
  },
  loading: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.md },
  list: { flex: 1 },
  listBleed: { marginHorizontal: -spacing.sm },
  listContent: {},
  gridRow: { gap: spacing.sm, marginBottom: spacing.sm },
  clipboardWrap: { position: 'absolute', left: 0, right: 0 },
  fabGroup: {
    position: 'absolute',
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  glassFab: {
    width: 52,
    height: 52,
    alignItems: 'center',
    justifyContent: 'center',
  },
  retryChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 36,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(255,255,255,0.08)',
  },
  retryText: {
    fontFamily: typography.family.uiMedium,
    fontSize: 13,
  },
  moreList: { gap: spacing.sm, paddingTop: spacing.sm },
});
