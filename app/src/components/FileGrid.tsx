import React from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { BrandIcon } from './BrandIcon';
import type { Entry } from '../api/types';
import { radius, spacing, typography } from '../theme';
import { useTheme } from '../theme/ThemeProvider';
import { formatBytes } from '../utils/format';
import { useDrag, type DropDestination } from '../state/drag';
import { useDropZone } from '../features/drag/useDropZone';
import { fileIcon, isToday } from './FileRow';

interface FileGridProps {
  entry: Entry;
  thumbnail?: string;
  selected?: boolean;
  selecting?: boolean;
  onPress?: (entry: Entry) => void;
  onLongPress?: (entry: Entry) => void;
  dropZoneId?: string;
  dropDestination?: DropDestination | null;
}

export function FileGrid({
  entry,
  thumbnail,
  selected = false,
  selecting = false,
  onPress,
  onLongPress,
  dropZoneId,
  dropDestination,
}: FileGridProps) {
  const { colors } = useTheme();
  const dropHover = useDrag(state =>
    dropZoneId ? state.hoverId === dropZoneId : false,
  );
  const zoneRef = useDropZone(
    dropZoneId,
    dropDestination,
    Boolean(dropZoneId && dropDestination),
  );

  return (
    <Pressable
      ref={zoneRef}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={`${entry.name}, ${entry.kind}`}
      onPress={() => onPress?.(entry)}
      onLongPress={() => onLongPress?.(entry)}
      delayLongPress={300}
      style={({ pressed }) => [
        styles.tile,
        {
          backgroundColor: colors.surface,
          borderColor: colors.border,
          borderWidth: 1,
        },
        selected && { backgroundColor: colors.accentSoft, borderColor: colors.accent },
        dropHover && {
          backgroundColor: colors.accentSoft,
          borderColor: colors.accent,
          borderWidth: 1,
        },
        pressed && { opacity: 0.72 },
      ]}
    >
      <View style={[styles.preview, { backgroundColor: colors.surface2 }]}>
        {thumbnail ? (
          <Image source={{ uri: thumbnail }} style={styles.thumb} />
        ) : (
          fileIcon(entry, colors.text, 30)
        )}
        {isToday(entry.mtime_ms) && !selecting ? (
          <View style={[styles.dot, { backgroundColor: colors.accent }]} />
        ) : null}
        {selecting ? (
          <View
            style={[
              styles.check,
              {
                borderColor: selected ? colors.accent : colors.border,
                backgroundColor: selected ? colors.accent : colors.surface,
              },
            ]}
          >
            {selected ? <BrandIcon name="check" color={colors.onAccent} size={13} /> : null}
          </View>
        ) : null}
      </View>
      <Text style={[styles.name, { color: colors.text }]} numberOfLines={2}>
        {entry.name}
      </Text>
      <Text style={[styles.meta, { color: colors.textDim }]} numberOfLines={1}>
        {entry.kind === 'dir' ? 'Folder' : formatBytes(entry.size)}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  tile: {
    flex: 1,
    minHeight: 132,
    borderRadius: radius.card,
    padding: spacing.sm,
    gap: spacing.xs,
  },
  preview: {
    height: 64,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  thumb: { width: '100%', height: '100%' },
  dot: {
    position: 'absolute',
    top: 5,
    right: 5,
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  check: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  name: {
    fontFamily: typography.family.uiSemibold,
    fontSize: typography.size.caption,
  },
  meta: {
    fontFamily: typography.family.ui,
    fontSize: typography.size.caption,
  },
});
