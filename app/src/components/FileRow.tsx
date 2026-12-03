import React from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { BrandIcon } from './BrandIcon';
import type { BrandIconName } from '../assets/brand';
import type { Entry } from '../api/types';
import { native } from '../native';
import type { HapticKind } from '../native/types';
import { useDrag, type DropDestination } from '../state/drag';
import { useSettings } from '../state/settings';
import { useDropZone } from '../features/drag/useDropZone';
import { layout, radius, spacing, typography } from '../theme';
import { useTheme } from '../theme/ThemeProvider';
import { formatBytes, formatDate } from '../utils/format';

export function isToday(ms: number): boolean {
  if (!ms) {
    return false;
  }
  const then = new Date(ms);
  const now = new Date();
  return (
    then.getFullYear() === now.getFullYear() &&
    then.getMonth() === now.getMonth() &&
    then.getDate() === now.getDate()
  );
}

function metaDate(ms: number): string {
  return isToday(ms) ? 'Today' : formatDate(ms);
}

export function fileIconName(entry: Entry): BrandIconName {
  if (entry.kind === 'dir') {
    return 'folder';
  }
  const extension = entry.name.split('.').pop()?.toLowerCase() ?? '';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic'].includes(extension)) {
    return 'image';
  }
  if (['mp4', 'mov', 'mkv', 'webm'].includes(extension)) {
    return 'video';
  }
  if (['mp3', 'flac', 'wav', 'm4a'].includes(extension)) {
    return 'audio';
  }
  if (['zip', 'tar', 'gz', 'xz', '7z'].includes(extension)) {
    return 'archive';
  }
  if (['ts', 'tsx', 'js', 'kt', 'rs', 'py', 'json', 'sh', 'toml'].includes(extension)) {
    return 'code';
  }
  if (['md', 'txt', 'pdf', 'doc', 'docx', 'csv'].includes(extension)) {
    return 'doc';
  }
  return 'file';
}

export function fileIcon(entry: Entry, color: string, size = 24) {
  return <BrandIcon name={fileIconName(entry)} color={color} size={size} />;
}

interface FileRowProps {
  entry: Entry;
  thumbnail?: string;
  selected?: boolean;
  selecting?: boolean;
  onPress?: (entry: Entry) => void;
  onLongPress?: (entry: Entry) => void;
  dropZoneId?: string;
  dropDestination?: DropDestination | null;
  /** Replaces the usual size/date line, e.g. with the folder a search hit lives in. */
  subtitle?: string;
}

export function FileRow({
  entry,
  thumbnail,
  selected = false,
  selecting = false,
  onPress,
  onLongPress,
  dropZoneId,
  dropDestination,
  subtitle,
}: FileRowProps) {
  const { colors } = useTheme();
  const hapticsMode = useSettings(state => state.hapticsMode);
  const dropHover = useDrag(state =>
    dropZoneId ? state.hoverId === dropZoneId : false,
  );
  const zoneRef = useDropZone(
    dropZoneId,
    dropDestination,
    Boolean(dropZoneId && dropDestination),
  );
  const play = (kind: HapticKind) => {
    native.hapticsPlay(kind, hapticsMode).catch(() => undefined);
  };
  const changedToday = isToday(entry.mtime_ms);
  const checkStyle = {
    borderColor: selected ? colors.accent : colors.border,
    backgroundColor: selected ? colors.accent : 'transparent',
  };

  return (
    <Pressable
      ref={zoneRef}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={`${entry.name}, ${entry.kind}`}
      onPress={() => {
        if (selecting) {
          play('tick');
        }
        onPress?.(entry);
      }}
      onLongPress={() => {
        play('select');
        onLongPress?.(entry);
      }}
      delayLongPress={350}
      style={({ pressed }) => [
        styles.row,
        selected && { backgroundColor: colors.accentSoft },
        dropHover && { backgroundColor: colors.accentSoft, borderColor: colors.accent },
        dropHover && styles.dropHover,
        pressed && { opacity: 0.72 },
      ]}
    >
      <View style={[styles.icon, { backgroundColor: colors.surface2 }]}>
        {thumbnail ? (
          <Image source={{ uri: thumbnail }} style={styles.thumb} />
        ) : (
          fileIcon(entry, colors.text)
        )}
        {changedToday && !selecting ? (
          <View style={[styles.dot, { backgroundColor: colors.accent }]} />
        ) : null}
      </View>
      <View style={styles.body}>
        <Text style={[styles.name, { color: colors.text }]} numberOfLines={1}>
          {entry.name}
        </Text>
        <Text style={[styles.meta, { color: colors.textDim }]} numberOfLines={1}>
          {subtitle ??
            `${entry.kind === 'dir' ? 'Folder' : formatBytes(entry.size)} · ${metaDate(
              entry.mtime_ms,
            )}`}
        </Text>
      </View>
      {selecting ? (
        <View style={[styles.check, checkStyle]}>
          {selected ? <BrandIcon name="check" color={colors.onAccent} size={14} /> : null}
        </View>
      ) : (
        <BrandIcon name="chevron-right" color={colors.textFaint} size={20} />
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: layout.rowHeight,
    marginBottom: 10,
    borderRadius: radius.row,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  icon: {
    width: 44,
    height: 44,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  thumb: { width: '100%', height: '100%' },
  dot: {
    position: 'absolute',
    top: 3,
    right: 3,
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  dropHover: {
    borderWidth: 1,
  },
  body: { flex: 1, gap: 1 },
  check: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  name: {
    fontFamily: typography.family.uiSemibold,
    fontSize: 16,
    letterSpacing: -0.1,
  },
  meta: {
    fontFamily: typography.family.ui,
    fontSize: 13,
  },
});
