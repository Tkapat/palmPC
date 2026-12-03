import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BackHandler,
  Pressable,
  RefreshControl,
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
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { Entry } from '../../api/types';
import { useApi } from '../../api/useApi';
import { AmbientGlow } from '../../components/AmbientGlow';
import { BrandIcon } from '../../components/BrandIcon';
import { ClipboardChip } from '../../components/ClipboardChip';
import { GlassView } from '../../components/ui/GlassView';
import { Button } from '../../components/ui/Button';
import { FloatingDrawer } from '../../components/ui/FloatingDrawer';
import { PressableScale } from '../../components/ui/PressableScale';
import { showToast } from '../../components/ui/Toast';
import { useReduceMotion } from '../../motion/reduceMotion';
import { ConnectionButton } from '../../components/ConnectionButton';
import {
  EmptyFolderArt,
  NoResultsArt,
  OfflineArt,
  SearchingArt,
} from '../../components/art';
import { DeleteSheet } from '../../components/DeleteSheet';
import { EmptyState } from '../../components/EmptyState';
import { FileGrid } from '../../components/FileGrid';
import { FileRow } from '../../components/FileRow';
import { FolderPicker } from '../../components/FolderPicker';
import { PhoneFolderPicker } from '../../components/PhoneFolderPicker';
import { PrimaryButton } from '../../components/PrimaryButton';
import { PromptDialog } from '../../components/PromptDialog';
import { Screen } from '../../components/Screen';
import { SearchBar } from '../../components/SearchBar';
import { SearchFilters } from '../../components/SearchFilters';
import { SelectionActionPill } from '../../components/SelectionActionPill';
import type { SelectionAction } from '../../components/SelectionBar';
import { SkeletonList } from '../../components/SkeletonList';
import { SortMenu } from '../../components/SortMenu';
import { strings } from '../../i18n/strings';
import type { PhoneEntry, PhoneRoot, RootInfo } from '../../native/types';
import { radius, spacing, typography } from '../../theme';
import { useTheme } from '../../theme/ThemeProvider';
import { useTabBarClearance } from '../../theme/tabBar';
import { useClipboard } from '../../state/clipboard';
import { useConnection } from '../../state/connection';
import { useDrag } from '../../state/drag';
import { useBrowsers } from '../../state/browsers';
import { useJobs } from '../../state/jobs';
import { useSelection, type SelectionItem } from '../../state/selection';
import { useSettings } from '../../state/settings';
import { native, PalmNativeError } from '../../native';
import { ensureLocalNetworkPermission } from '../../native/permissions';
import { formatBytes, joinPath } from '../../utils/format';
import {
  matchesSearchFilter,
  type FileTypeFilter,
  type SearchKind,
} from '../../utils/searchFilter';
import { sortEntries, type SortKey, type SortOrder } from '../../utils/sortEntries';
import { useDebouncedValue } from '../../utils/useDebouncedValue';
import type { RootStackParamList } from '../../navigation/types';
import { downloadSpec, uploadSpec, type TransferMode } from '../browser/crossTransfer';
import { openLaptopFile, shareLaptopFile } from '../browser/fileActions';
import { searchEverywhere, type SearchHit } from '../../api/searchEverywhere';

const PAGE = 200;

const HEADER_BASE = 156;
const HEADER_EXTRA = 44;
const HEADER_CRUMB = 40;
const HEADER_COLLAPSED = 92;
const LIST_TOP_GAP = 8;

type DialogState =
  | { mode: 'mkdir' }
  | { mode: 'rename'; entry: Entry }
  | null;

type PickerState = { mode: 'copy' | 'move'; entries: Entry[] } | null;

function toItem(entry: Entry): SelectionItem {
  return {
    id: entry.path,
    name: entry.name,
    kind: entry.kind === 'dir' ? 'folder' : 'file',
    path: entry.path,
    size: entry.size,
  };
}

export function LaptopScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { colors } = useTheme();
  const reduceMotion = useReduceMotion();
  const tabBarClearance = useTabBarClearance();
  const api = useApi();
  const state = useConnection(value => value.state);
  const agent = useConnection(value => value.agent);
  const setState = useConnection(value => value.setState);
  const setConnectionError = useConnection(value => value.setError);

  const selection = useSelection(value => value.browsers.laptop);
  const enter = useSelection(value => value.enter);
  const toggle = useSelection(value => value.toggle);
  const selectAll = useSelection(value => value.selectAll);
  const clearSelection = useSelection(value => value.clear);
  const selecting = selection.mode === 'selecting';

  const dragActive = useDrag(value => value.active);
  const beginDrag = useDrag(value => value.begin);
  const setLaptopLocation = useBrowsers(value => value.setLaptop);
  const setActiveBrowser = useBrowsers(value => value.setActive);
  const refreshNonce = useBrowsers(value => value.refresh);

  const [roots, setRoots] = useState<RootInfo[]>([]);
  const [rootsNonce, setRootsNonce] = useState(0);
  const [root, setRoot] = useState<string | null>(null);
  const [path, setPath] = useState('');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [picker, setPicker] = useState<PickerState>(null);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [phoneRoots, setPhoneRoots] = useState<PhoneRoot[]>([]);
  const [phonePickerVisible, setPhonePickerVisible] = useState(false);
  const [toPhoneTargets, setToPhoneTargets] = useState<Entry[] | null>(null);
  const [toPhoneConfirm, setToPhoneConfirm] = useState<string | null>(null);
  const [deleteTargets, setDeleteTargets] = useState<Entry[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const cursorRef = useRef<string | null>(null);
  const requestRef = useRef(0);
  const [view, setView] = useState<'list' | 'grid'>('list');
  const [sort, setSort] = useState<SortKey>('name');
  const [order, setOrder] = useState<SortOrder>('asc');
  const [sortOpen, setSortOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const scrollY = useSharedValue(0);

  const clipboard = useClipboard(value => value.clipboard);
  const setClipboard = useClipboard(value => value.setClipboard);
  const clearClipboard = useClipboard(value => value.clear);

  const [query, setQuery] = useState('');
  const debouncedQuery = useDebouncedValue(query, 280);
  const [results, setResults] = useState<SearchHit[]>([]);
  const [searchTruncated, setSearchTruncated] = useState(false);
  const [searching, setSearching] = useState(false);
  const listRef = useRef<FlatList<Entry>>(null);
  const searchRef = useRef<React.ComponentRef<typeof TextInput>>(null);
  const [searchKind, setSearchKind] = useState<SearchKind>('all');
  const [fileType, setFileType] = useState<FileTypeFilter>('all');
  const searchMode = query.trim().length > 0;

  useEffect(() => {
    if (!query.trim()) {
      setSearchKind('all');
      setFileType('all');
    }
  }, [query]);

  // Hardware back: close search first, then leave selection, then walk up one folder.
  // Only when the browser is already at the root does the app itself go back.
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (query.length > 0) {
        setQuery('');
        searchRef.current?.blur();
        return true;
      }
      if (selecting) {
        clearSelection('laptop');
        return true;
      }
      if (path) {
        setPath(path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
        return true;
      }
      return false;
    });
    return () => subscription.remove();
  }, [clearSelection, path, query, selecting]);

  const upsertJob = useJobs(value => value.upsert);

  const reconnect = useCallback(async () => {
    const granted = await ensureLocalNetworkPermission();
    if (!granted) {
      setState('LOCAL_NETWORK_DENIED');
      return;
    }
    try {
      await native.startDiscovery();
    } catch (reason) {
      setConnectionError(String((reason as Error)?.message ?? reason));
    }
  }, [setConnectionError, setState]);

  useEffect(() => {
    if (!api) {
      setRoots([]);
      setRoot(null);
      return;
    }
    let alive = true;
    api
      .roots()
      .then(result => {
        if (!alive) {
          return;
        }
        const sorted = [...result].sort((a, b) => a.name.localeCompare(b.name));
        setRoots(sorted);
        setRoot(current =>
          current && sorted.some(item => item.id === current)
            ? current
            : sorted[0]?.id ?? null,
        );
      })
      .catch(reason => alive && setError(String(reason?.message ?? reason)));
    return () => {
      alive = false;
    };
  }, [api, rootsNonce]);

  const loadThumbs = useCallback(
    (list: Entry[]) => {
      if (!api || !root) {
        return;
      }
      const images = list
        .filter(entry => entry.kind === 'file' && /\.(png|jpe?g|gif|webp)$/i.test(entry.name))
        .slice(0, 24);
      images.forEach(entry => {
        api
          .thumbnail(root, entry.path)
          .then(thumb => {
            if (thumb) {
              setThumbs(current => ({ ...current, [entry.path]: thumb.uri }));
            }
          })
          .catch(() => undefined);
      });
    },
    [api, root],
  );

  const load = useCallback(
    async (reset: boolean) => {
      if (!api || !root) {
        return;
      }
      const cursor = reset ? undefined : cursorRef.current ?? undefined;
      if (!reset && cursor === undefined) {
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
        const result = await api.list(root, {
          path,
          limit: PAGE,
          cursor,
          sort,
          order,
          dirsFirst: true,
        });
        if (request !== requestRef.current) {
          return;
        }
        setEntries(current => {
          if (reset) {
            return result.entries;
          }
          const seen = new Set(current.map(item => item.path));
          return [...current, ...result.entries.filter(item => !seen.has(item.path))];
        });
        cursorRef.current = result.next_cursor;
        setNextCursor(result.next_cursor);
        if (reset) {
          setThumbs({});
          loadThumbs(result.entries);
        }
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
    [api, loadThumbs, order, path, root, sort],
  );

  useEffect(() => {
    cursorRef.current = null;
    setNextCursor(null);
    load(true);
  }, [load]);

  useEffect(() => {
    const q = debouncedQuery.trim();
    if (!q || !api || roots.length === 0) {
      setResults([]);
      setSearchTruncated(false);
      setSearching(false);
      return;
    }
    let alive = true;
    setSearching(true);
    setSearchTruncated(false);
    searchEverywhere(api, roots, q, {
      isCancelled: () => !alive,
      onPartial: (hits, progress) => {
        if (!alive) {
          return;
        }
        setResults(hits);
        setSearchTruncated(progress.truncated);
      },
    })
      .then(response => {
        if (alive) {
          setResults(response.hits);
          setSearchTruncated(response.truncated);
        }
      })
      .catch(reason => {
        if (alive) {
          setError(String(reason?.message ?? reason));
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
  }, [api, debouncedQuery, roots]);

  useEffect(() => {
    scrollY.value = 0;
    listRef.current?.scrollToOffset({ offset: 0, animated: false });
  }, [path, root, searchMode, scrollY]);

  const filteredResults = useMemo(() => {
    const filtered = results.filter(entry =>
      matchesSearchFilter(entry, searchKind, fileType),
    );
    // In search mode the order is relevance (exact name first, then prefix, then substring);
    // re-sorting by name/date would bury the best match.
    return searchMode ? filtered : sortEntries(filtered, sort, order);
  }, [fileType, order, results, searchKind, searchMode, sort]);

  const writable = useMemo(
    () => roots.find(item => item.id === root)?.writable ?? false,
    [root, roots],
  );
  const rootName = useMemo(
    () => roots.find(item => item.id === root)?.name ?? '',
    [root, roots],
  );
  const activeRoot = useMemo(
    () => roots.find(item => item.id === root),
    [root, roots],
  );

  useEffect(() => {
    setLaptopLocation({ root, rootName, path, writable });
  }, [path, root, rootName, setLaptopLocation, writable]);

  useFocusEffect(
    useCallback(() => {
      setActiveBrowser('laptop');
    }, [setActiveBrowser]),
  );

  useEffect(() => {
    if (refreshNonce > 0) {
      load(true);
    }
    // Only react to explicit refresh bumps; `load` changes with sort/path on its own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshNonce]);

  const trackJob = useCallback(
    (jobId: string) => {
      if (!api) {
        return;
      }
      const poll = () => {
        api
          .getJob(jobId)
          .then(job => {
            upsertJob(job);
            if (job.state === 'queued' || job.state === 'running') {
              setTimeout(poll, 700);
            } else {
              load(true);
            }
          })
          .catch(reason => setError(String(reason?.message ?? reason)));
      };
      poll();
    },
    [api, load, upsertJob],
  );

  const deleteEntries = useCallback(
    (targets: Entry[]) => {
      if (!api || !root || targets.length === 0) {
        return;
      }
      setDeleteTargets(targets);
    },
    [api, root],
  );

  const confirmDeleteTargets = useCallback(() => {
    const targets = deleteTargets;
    if (!api || !root || !targets || targets.length === 0) {
      return;
    }
    api
      .createJob({
        op: 'delete',
        root,
        items: targets.map(entry => ({
          path: entry.path,
          expect: { size: entry.size, mtime_ms: entry.mtime_ms },
        })),
      })
      .then(result => {
        setDeleteTargets(null);
        clearSelection('laptop');
        trackJob(result.job_id);
      })
      .catch(reason => {
        setDeleteTargets(null);
        setError(String(reason?.message ?? reason));
      });
  }, [api, clearSelection, deleteTargets, root, trackJob]);

  const openFile = useCallback(
    async (entry: Entry, entryRoot: string | null = root) => {
      if (!api || !entryRoot) {
        return;
      }
      if (entry.kind === 'dir') {
        setQuery('');
        clearSelection('laptop');
        setRoot(entryRoot);
        setPath(entry.path);
        return;
      }
      try {
        const opened = await openLaptopFile(api, native, entryRoot, entry);
        if (!opened) {
          navigation.navigate('FileInfo', {
            root: entryRoot,
            path: entry.path,
            name: entry.name,
          });
        }
      } catch (reason) {
        setError(String((reason as Error)?.message ?? reason));
      }
    },
    [api, clearSelection, navigation, root],
  );

  const shareEntry = useCallback(
    async (entry: Entry) => {
      if (!api || !root || entry.kind !== 'file') {
        return;
      }
      try {
        const shared = await shareLaptopFile(api, native, root, entry);
        if (!shared) {
          setError(strings.laptop.noMatches);
        }
      } catch (reason) {
        setError(String((reason as Error)?.message ?? reason));
      }
    },
    [api, root],
  );

  const onPressEntry = useCallback(
    (entry: Entry) => {
      if (selecting) {
        toggle('laptop', toItem(entry));
        return;
      }
      const hitRoot = searchMode ? (entry as SearchHit).root : undefined;
      openFile(entry, hitRoot ?? root);
    },
    [openFile, root, searchMode, selecting, toggle],
  );

  const upload = async () => {
    if (!root) {
      return;
    }
    let picked;
    try {
      picked = await native.pickFile();
    } catch (reason) {
      if (reason instanceof PalmNativeError && reason.code === 'cancelled') {
        return;
      }
      setError(String((reason as Error)?.message ?? reason));
      return;
    }
    try {
      await native.transfersEnqueue({
        kind: 'copy',
        direction: 'phone_to_laptop',
        items: [
          {
            uri: picked.uri,
            name: picked.name,
            size: picked.size,
            mtime_ms: picked.mtimeMs >= 0 ? picked.mtimeMs : undefined,
          },
        ],
        dest: { root, path },
        conflict: 'rename',
        source: 'ui',
        title: picked.name,
      });
      load(true);
    } catch (reason) {
      setError(String((reason as Error)?.message ?? reason));
    }
  };

  const confirmDialog = (value: string) => {
    if (!api || !root || !dialog) {
      return;
    }
    const request =
      dialog.mode === 'mkdir'
        ? api.mkdir(root, joinPath(path, value))
        : api.rename(root, dialog.entry.path, value);
    request
      .then(() => {
        setDialog(null);
        load(true);
      })
      .catch(reason => setError(String(reason?.message ?? reason)));
  };

  const performCopyMove = useCallback(
    (destRoot: string, destDir: string) => {
      const current = picker;
      setPicker(null);
      if (!api || !root || !current) {
        return;
      }
      api
        .createJob({
          op: current.mode,
          root,
          items: current.entries.map(entry => ({
            path: entry.path,
            expect: { size: entry.size, mtime_ms: entry.mtime_ms },
          })),
          dest_root: destRoot,
          dest_dir: destDir,
          conflict: 'rename',
        })
        .then(result => {
          clearSelection('laptop');
          trackJob(result.job_id);
        })
        .catch(reason => setError(String(reason?.message ?? reason)));
    },
    [api, clearSelection, picker, root, trackJob],
  );

  const beginToPhone = useCallback(
    async (targets: Entry[]) => {
      if (!api || targets.length === 0) {
        return;
      }
      try {
        const granted = await native.hasAllFilesAccess();
        if (!granted) {
          setError(strings.laptop.noPhoneAccess);
          return;
        }
        const list = await native.getPhoneRoots();
        if (list.length === 0) {
          setError(strings.laptop.noPhoneAccess);
          return;
        }
        setPhoneRoots(list);
        setToPhoneTargets(targets);
        setPhonePickerVisible(true);
      } catch (reason) {
        setError(String((reason as Error)?.message ?? reason));
      }
    },
    [api],
  );

  const performToPhone = useCallback(
    async (destDir: string, mode: TransferMode) => {
      const targets = toPhoneTargets ?? [];
      setPhonePickerVisible(false);
      setToPhoneConfirm(null);
      setToPhoneTargets(null);
      if (!root || targets.length === 0) {
        return;
      }
      try {
        await native.transfersEnqueue(downloadSpec(root, targets, destDir, mode, 'rename'));
        clearSelection('laptop');
        showToast(`${strings.laptop.toPhoneTitle} · ${targets.length}`);
        load(true);
      } catch (reason) {
        setError(String((reason as Error)?.message ?? reason));
      }
    },
    [clearSelection, load, root, toPhoneTargets],
  );

  const pasteFromClipboard = useCallback(async () => {
    const clip = clipboard;
    if (!api || !root || !clip) {
      return;
    }
    try {
      if (clip.source === 'laptop') {
        if (!clip.root) {
          return;
        }
        const result = await api.createJob({
          op: clip.op === 'cut' ? 'move' : 'copy',
          root: clip.root,
          items: clip.items.map(item => ({ path: item.path ?? item.id })),
          dest_root: root,
          dest_dir: path,
          conflict: 'rename',
        });
        clearClipboard();
        trackJob(result.job_id);
        return;
      }
      const targets: PhoneEntry[] = clip.items
        .filter(item => Boolean(item.path))
        .map(item => ({
          name: item.name,
          path: item.path as string,
          kind: item.kind === 'folder' ? 'dir' : 'file',
          size: item.size ?? 0,
          mtime_ms: 0,
        }));
      await native.transfersEnqueue(
        uploadSpec(targets, root, path, clip.op === 'cut' ? 'move' : 'copy', 'rename'),
      );
      clearClipboard();
      load(true);
    } catch (reason) {
      setError(String((reason as Error)?.message ?? reason));
    }
  }, [api, clearClipboard, clipboard, load, path, root, trackJob]);

  const entryByPath = useMemo(() => {
    const map = new Map<string, Entry>();
    for (const entry of entries) {
      map.set(entry.path, entry);
    }
    for (const entry of results) {
      map.set(entry.path, entry);
    }
    return map;
  }, [entries, results]);

  const selectedItems = Object.values(selection.selected);
  const selectedEntries = selectedItems.map<Entry>(item => {
    const itemPath = item.path ?? item.id;
    return (
      entryByPath.get(itemPath) ?? {
        name: item.name,
        path: itemPath,
        kind: item.kind === 'folder' ? 'dir' : 'file',
        size: item.size ?? 0,
        mtime_ms: 0,
      }
    );
  });

  const startSelectionDrag = useCallback(async () => {
    if (!root || selectedEntries.length === 0) {
      return;
    }
    const sessionId = `laptop-${Date.now().toString(36)}`;
    const label =
      selectedEntries.length === 1
        ? selectedEntries[0].name
        : `${selectedEntries.length} items`;
    beginDrag({ kind: 'laptop', root, entries: selectedEntries, label }, sessionId);
    native
      .hapticsPlay('lift', useSettings.getState().hapticsMode)
      .catch(() => undefined);
    try {
      await native.startDrag(label, selectedEntries.length, sessionId);
    } catch (reason) {
      useDrag.getState().end();
      showToast(String((reason as Error)?.message ?? reason));
    }
  }, [beginDrag, root, selectedEntries]);

  const onLongPressEntry = useCallback(
    (entry: Entry) => {
      if (selecting) {
        if (selection.selected[entry.path]) {
          startSelectionDrag();
        } else {
          toggle('laptop', toItem(entry));
        }
      } else {
        enter('laptop', toItem(entry));
      }
    },
    [enter, selection.selected, selecting, startSelectionDrag, toggle],
  );

  const copySelection = useCallback(
    (op: 'copy' | 'cut') => {
      if (!root || selectedEntries.length === 0) {
        return;
      }
      setClipboard({
        op,
        source: 'laptop',
        root,
        items: selectedEntries.map(item => toItem(item)),
      });
      clearSelection('laptop');
      showToast(op === 'cut' ? strings.clipboard.cut : strings.clipboard.copied);
    },
    [clearSelection, root, selectedEntries, setClipboard],
  );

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
        key: 'copy',
        label: strings.selection.copyTo,
        iconName: 'folder',
        onPress: () => setPicker({ mode: 'copy', entries: selectedEntries }),
      });
      actions.push({
        key: 'move',
        label: strings.selection.moveTo,
        iconName: 'send',
        onPress: () => setPicker({ mode: 'move', entries: selectedEntries }),
      });
      actions.push({
        key: 'toPhone',
        label: strings.selection.toPhone,
        iconName: 'phone',
        onPress: () => beginToPhone(selectedEntries),
      });
    }
    if (selectedEntries.length === 1 && selectedEntries[0].kind === 'file') {
      actions.push({
        key: 'share',
        label: strings.selection.share,
        iconName: 'share',
        onPress: () => shareEntry(selectedEntries[0]),
      });
    }
    if (selectedEntries.length === 1) {
      actions.push({
        key: 'rename',
        label: strings.laptop.rename,
        iconName: 'rename',
        onPress: () => setDialog({ mode: 'rename', entry: selectedEntries[0] }),
      });
    }
    actions.push({
      key: 'delete',
      label: strings.selection.delete,
      iconName: 'trash',
      destructive: true,
      onPress: () => deleteEntries(selectedEntries),
    });
    return actions;
  }, [beginToPhone, copySelection, deleteEntries, selectedEntries, shareEntry]);

  const connected = state === 'CONNECTED';
  const permissionDenied = state === 'LOCAL_NETWORK_DENIED';
  const searchingState = state === 'DISCOVERING' || state === 'CONNECTING';

  const data = searchMode ? filteredResults : entries;
  const searchingNow = searching || query.trim() !== debouncedQuery.trim();

  const searchLocation = (entry: Entry): string | undefined => {
    if (!searchMode) {
      return undefined;
    }
    const hit = entry as SearchHit;
    const parent = entry.path.split('/').slice(0, -1).join('/');
    const label = roots.find(item => item.id === hit.root)?.name ?? hit.root;
    return parent ? `${label} / ${parent}` : label;
  };

  const headerExpanded =
    HEADER_BASE +
    (searchMode ? HEADER_EXTRA : 0) +
    (!searchMode && path ? HEADER_CRUMB : 0) +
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
  // Selection must not move the list under the finger, so the header keeps its full height and
  // the search/filter row stays laid out (the title row swaps to the selection bar).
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
  const sendWidth = useAnimatedStyle(() => ({
    width: interpolate(scrollY.value, [40, 120], [134, 52], Extrapolation.CLAMP),
  }));
  const sendLabel = useAnimatedStyle(() => ({
    opacity: interpolate(scrollY.value, [30, 90], [1, 0], Extrapolation.CLAMP),
    width: interpolate(scrollY.value, [30, 90], [42, 0], Extrapolation.CLAMP),
    marginLeft: interpolate(scrollY.value, [30, 90], [8, 0], Extrapolation.CLAMP),
  }));

  const sortLabel =
    sort === 'size'
      ? strings.laptop.sortSize
      : sort === 'mtime'
        ? strings.laptop.sortModified
        : strings.laptop.sortName;

  return (
    <Screen>
      {permissionDenied ? (
        <EmptyState
          icon={<BrandIcon name="wifi" color={colors.warning} size={48} />}
          title={strings.laptop.localNetworkTitle}
          message={strings.laptop.localNetworkBody}
          actionLabel={strings.laptop.localNetworkGrant}
          onAction={reconnect}
        />
      ) : connected ? (
        roots.length === 0 ? (
          <EmptyState
            art={<EmptyFolderArt />}
            title={strings.laptop.rootsTitle}
            message={strings.laptop.noRoots}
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
              refreshControl={
                <RefreshControl
                  refreshing={loading && entries.length > 0}
                  onRefresh={() => load(true)}
                  tintColor={colors.accent}
                />
              }
              onEndReachedThreshold={0.4}
              onEndReached={() => {
                if (!searchMode && nextCursor !== null && !loadingMore) {
                  load(false);
                }
              }}
              ListEmptyComponent={
                (loading && !searchMode) || (searchMode && searchingNow) ? (
                  <SkeletonList count={searchMode ? 4 : 6} />
                ) : searchMode ? (
                  <EmptyState art={<NoResultsArt />} title={strings.laptop.noMatches} />
                ) : (
                  <EmptyState art={<EmptyFolderArt />} title={strings.laptop.emptyFolder} />
                )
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
                      entry={item}
                      thumbnail={searchMode ? undefined : thumbs[item.path]}
                      selecting={selecting}
                      selected={Boolean(selection.selected[item.path])}
                      onPress={() => onPressEntry(item)}
                      onLongPress={() => onLongPressEntry(item)}
                      dropZoneId={
                        dragActive && item.kind === 'dir'
                          ? `laptop:${item.path}`
                          : undefined
                      }
                      dropDestination={
                        dragActive && item.kind === 'dir' && root
                          ? {
                              kind: 'laptop',
                              root,
                              path: item.path,
                              label: rootName
                                ? `${rootName} / ${item.path}`
                                : item.path,
                              writable,
                            }
                          : null
                      }
                    />
                  ) : (
                    <FileRow
                      entry={item}
                      thumbnail={searchMode ? undefined : thumbs[item.path]}
                      selecting={selecting}
                      selected={Boolean(selection.selected[item.path])}
                      onPress={() => onPressEntry(item)}
                      onLongPress={() => onLongPressEntry(item)}
                      subtitle={searchLocation(item)}
                      dropZoneId={
                        dragActive && item.kind === 'dir'
                          ? `laptop:${item.path}`
                          : undefined
                      }
                      dropDestination={
                        dragActive && item.kind === 'dir' && root
                          ? {
                              kind: 'laptop',
                              root,
                              path: item.path,
                              label: rootName
                                ? `${rootName} / ${item.path}`
                                : item.path,
                              writable,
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
                        onPress={() => clearSelection('laptop')}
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
                        onPress={() => selectAll('laptop', data.map(toItem))}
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
                          {agent?.agent_name ?? 'palmPC'}
                        </Text>
                        <ConnectionButton plain />
                      </Animated.View>
                      {activeRoot && activeRoot.total_bytes > 0 ? (
                        <Text
                          style={[styles.storageText, { color: colors.textDim }]}
                          numberOfLines={1}
                        >
                          {`${formatBytes(activeRoot.free_bytes)} ${strings.storage.freeOf} ${formatBytes(
                            activeRoot.total_bytes,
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
                    placeholder={strings.laptop.searchPlaceholder}
                  />

                  <View style={styles.chipRow}>
                    <View style={styles.rootChips}>
                      {roots.map(item => {
                        const active = item.id === root;
                        return (
                          <Pressable
                            key={item.id}
                            accessibilityRole="button"
                            accessibilityState={{ selected: active }}
                            onPress={() => {
                              setQuery('');
                              clearSelection('laptop');
                              setRoot(item.id);
                              setPath('');
                            }}
                            style={[
                              styles.rootChip,
                              {
                                backgroundColor: active ? colors.accent : colors.surface2,
                              },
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
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={strings.laptop.sort}
                      onPress={() => setSortOpen(true)}
                      style={styles.sortChip}
                    >
                      <BrandIcon name="sort" color={colors.textDim} size={18} />
                      <Text style={[styles.sortText, { color: colors.text }]}>
                        {sortLabel}
                      </Text>
                    </Pressable>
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
                          ? strings.laptop.searching
                          : `${filteredResults.length} · ${strings.laptop.searchEverywhere}`}
                      </Text>
                      {searchMode && searchTruncated && !searchingNow ? (
                        <Text
                          style={[styles.path, { color: colors.warning }]}
                          numberOfLines={1}
                        >
                          {strings.laptop.partialResults}
                        </Text>
                      ) : null}
                    </>
                  ) : path ? (
                    <View style={styles.crumbs}>
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => {
                          setQuery('');
                          clearSelection('laptop');
                          setPath(
                            path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '',
                          );
                        }}
                        style={[styles.crumb, { backgroundColor: colors.surface2 }]}
                      >
                        <BrandIcon name="chevron-left" color={colors.text} size={16} />
                        <Text style={[styles.crumbText, { color: colors.text }]}>
                          {strings.laptop.up}
                        </Text>
                      </Pressable>
                      <Text style={[styles.path, { color: colors.textDim }]} numberOfLines={1}>
                        /{path}
                      </Text>
                      {!writable ? (
                        <Text style={[styles.readOnly, { color: colors.warning }]}>
                          {strings.laptop.readOnly}
                        </Text>
                      ) : null}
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
                pasteDisabled={!root}
              />
            </View>

            {selecting ? (
              <SelectionActionPill
                count={selectedItems.length}
                actions={selectionActions}
                onCancel={() => clearSelection('laptop')}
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
                    onPress={() => {
                      setRootsNonce(value => value + 1);
                      load(true);
                    }}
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
                  accessibilityLabel={strings.laptop.newFolder}
                  disabled={!writable}
                  onPress={() => setDialog({ mode: 'mkdir' })}
                  scaleTo={0.9}
                  style={{ opacity: writable ? 1 : 0.4 }}
                >
                  <GlassView variant="surface" radius={26} style={styles.glassFab}>
                    <BrandIcon name="folder-plus" color={colors.text} size={22} />
                  </GlassView>
                </PressableScale>
                <Animated.View
                  style={[
                    styles.sendWrap,
                    sendWidth,
                    { opacity: writable ? 1 : 0.4 },
                  ]}
                >
                  <PressableScale
                    accessibilityRole="button"
                    accessibilityLabel={strings.laptop.sendFile}
                    disabled={!writable}
                    onPress={upload}
                    scaleTo={0.95}
                    style={[styles.sendPill, { backgroundColor: colors.accent }]}
                  >
                    <BrandIcon name="upload" color={colors.onAccent} size={20} />
                    <Animated.Text
                      numberOfLines={1}
                      style={[styles.sendText, { color: colors.onAccent }, sendLabel]}
                    >
                      {strings.actions.send}
                    </Animated.Text>
                  </PressableScale>
                </Animated.View>
              </View>
            )}
          </View>
        )
      ) : (
        <EmptyState
          art={searchingState ? <SearchingArt /> : <OfflineArt />}
          title={strings.laptop.disconnectedTitle}
          message={strings.laptop.disconnectedBody}
          actionLabel={searchingState ? strings.connection.searching : strings.laptop.reconnect}
          onAction={searchingState ? undefined : reconnect}
        />
      )}

      {!connected && !permissionDenied ? (
        <View style={styles.secondary}>
          <PrimaryButton label={strings.laptop.pair} onPress={() => navigation.navigate('Pair')} />
          <PrimaryButton
            tone="neutral"
            label={strings.laptop.enterAddress}
            onPress={() => navigation.navigate('ManualConnect')}
          />
          <View style={styles.reconnectRow}>
            <BrandIcon name="retry" color={colors.textDim} size={16} />
            <Text style={[styles.secondaryText, { color: colors.textDim }]}>
              {strings.laptop.disconnectedBody}
            </Text>
          </View>
        </View>
      ) : null}

      <PromptDialog
        visible={dialog !== null}
        title={
          dialog?.mode === 'rename' ? strings.laptop.renameTitle : strings.laptop.newFolderTitle
        }
        label={
          dialog?.mode === 'rename' ? strings.laptop.renameLabel : strings.laptop.newFolderLabel
        }
        initialValue={dialog?.mode === 'rename' ? dialog.entry.name : ''}
        confirmLabel={dialog?.mode === 'rename' ? strings.laptop.rename : strings.laptop.newFolder}
        onCancel={() => setDialog(null)}
        onConfirm={confirmDialog}
      />

      <FolderPicker
        visible={picker !== null}
        api={api}
        roots={roots}
        initialRoot={root}
        initialPath={path}
        title={
          picker?.mode === 'move' ? strings.laptop.moveTitle : strings.laptop.copyTitle
        }
        confirmLabel={picker?.mode === 'move' ? strings.laptop.move : strings.laptop.copy}
        onCancel={() => setPicker(null)}
        onSelect={performCopyMove}
      />

      <PhoneFolderPicker
        visible={phonePickerVisible}
        roots={phoneRoots}
        title={strings.laptop.toPhoneTitle}
        confirmLabel={strings.laptop.toPhone}
        onCancel={() => {
          setPhonePickerVisible(false);
          setToPhoneTargets(null);
        }}
        onSelect={destDir => {
          if ((toPhoneTargets ?? []).length === 0) {
            return;
          }
          setPhonePickerVisible(false);
          setToPhoneConfirm(destDir);
        }}
      />

      <FloatingDrawer
        visible={toPhoneConfirm !== null}
        onClose={() => {
          setToPhoneConfirm(null);
          setToPhoneTargets(null);
        }}
        title={strings.laptop.transferTitle}
      >
        <View style={styles.moreList}>
          <Text style={[styles.confirmBody, { color: colors.textDim }]}>
            {`${(toPhoneTargets ?? []).length} · ${strings.laptop.transferMoveBody}`}
          </Text>
          <Text style={[styles.confirmBody, { color: colors.textDim }]}>
            {strings.laptop.transferCopyBody}
          </Text>
          <Button
            variant="danger"
            label={strings.selection.move}
            onPress={() => toPhoneConfirm && performToPhone(toPhoneConfirm, 'move')}
          />
          <Button
            variant="primary"
            label={strings.selection.copy}
            onPress={() => toPhoneConfirm && performToPhone(toPhoneConfirm, 'copy')}
          />
          <Button
            variant="ghost"
            label={strings.actions.cancel}
            onPress={() => {
              setToPhoneConfirm(null);
              setToPhoneTargets(null);
            }}
          />
        </View>
      </FloatingDrawer>

      <FloatingDrawer
        visible={moreOpen}
        onClose={() => setMoreOpen(false)}
        title={strings.actions.more}
      >
        <View style={styles.moreList}>
          <Button
            variant="secondary"
            label={strings.laptop.trash}
            icon={<BrandIcon name="trash" color={colors.text} size={18} />}
            onPress={() => {
              setMoreOpen(false);
              navigation.navigate('Trash');
            }}
          />
          <Button
            variant="secondary"
            label={strings.laptop.devices}
            icon={<BrandIcon name="laptop" color={colors.text} size={18} />}
            onPress={() => {
              setMoreOpen(false);
              navigation.navigate('Devices');
            }}
          />
        </View>
      </FloatingDrawer>

      <SortMenu
        visible={sortOpen}
        sort={sort}
        order={order}
        onClose={() => setSortOpen(false)}
        onSortChange={key => {
          if (key === sort) {
            setOrder(current => (current === 'asc' ? 'desc' : 'asc'));
          } else {
            setSort(key);
            setOrder('asc');
          }
        }}
        onOrderChange={setOrder}
      />

      <DeleteSheet
        visible={deleteTargets !== null}
        title={strings.laptop.deleteTitle}
        body={`${deleteTargets?.length ?? 0}\n\n${strings.laptop.deleteBody}`}
        count={deleteTargets?.length ?? 0}
        names={deleteTargets?.map(entry => entry.name) ?? []}
        confirmLabel={strings.laptop.delete}
        onCancel={() => setDeleteTargets(null)}
        onConfirm={confirmDeleteTargets}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  cell: { flex: 1 },
  gridCell: { maxWidth: '50%' },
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
  rootChips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, flex: 1 },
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
  sortChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 30,
    paddingHorizontal: spacing.xs,
  },
  sortText: {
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
  readOnly: {
    fontFamily: typography.family.uiMedium,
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
  loading: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.lg },
  meta: {
    fontFamily: typography.family.ui,
    fontSize: typography.size.caption,
  },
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
  sendWrap: { height: 52 },
  sendPill: {
    flex: 1,
    height: 52,
    borderRadius: 26,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
    overflow: 'hidden',
  },
  sendText: {
    fontFamily: typography.family.uiSemibold,
    fontSize: 15,
    overflow: 'hidden',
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
  confirmBody: {
    fontFamily: typography.family.ui,
    fontSize: typography.size.caption,
    lineHeight: typography.lineHeight.caption,
  },
  secondary: { gap: spacing.lg, paddingBottom: spacing.xxl },
  reconnectRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  secondaryText: {
    flex: 1,
    fontFamily: typography.family.ui,
    fontSize: typography.size.caption,
    lineHeight: typography.lineHeight.caption,
  },
});
