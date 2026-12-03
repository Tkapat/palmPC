import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { strings } from '../i18n/strings';
import { spacing, typography } from '../theme';
import { useTheme } from '../theme/ThemeProvider';
import {
  FILE_TYPE_OPTIONS,
  type FileTypeFilter,
  type SearchKind,
} from '../utils/searchFilter';
import { Chip } from './ui/Chip';

interface SearchFiltersProps {
  kind: SearchKind;
  onKindChange: (kind: SearchKind) => void;
  fileType: FileTypeFilter;
  onFileTypeChange: (fileType: FileTypeFilter) => void;
}

const KIND_OPTIONS: Array<{ value: SearchKind; label: string }> = [
  { value: 'all', label: strings.searchFilter.all },
  { value: 'file', label: strings.searchFilter.files },
  { value: 'folder', label: strings.searchFilter.folders },
];

function labelForFileType(value: FileTypeFilter): string {
  switch (value) {
    case 'image':
      return strings.searchFilter.image;
    case 'video':
      return strings.searchFilter.video;
    case 'audio':
      return strings.searchFilter.audio;
    case 'doc':
      return strings.searchFilter.doc;
    case 'archive':
      return strings.searchFilter.archive;
    case 'code':
      return strings.searchFilter.code;
    case 'other':
      return strings.searchFilter.other;
    default:
      return strings.searchFilter.all;
  }
}

export function SearchFilters({
  kind,
  onKindChange,
  fileType,
  onFileTypeChange,
}: SearchFiltersProps) {
  const { colors } = useTheme();

  return (
    <View style={styles.container}>
      <View style={styles.row}>
        <Text style={[styles.label, { color: colors.textDim }]}>
          {strings.searchFilter.kind}
        </Text>
        {KIND_OPTIONS.map(option => (
          <Chip
            key={option.value}
            label={option.label}
            selected={option.value === kind}
            onPress={() => onKindChange(option.value)}
          />
        ))}
      </View>

      {kind === 'file' ? (
        <View style={styles.row}>
          <Text style={[styles.label, { color: colors.textDim }]}>
            {strings.searchFilter.fileType}
          </Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            <View style={styles.typeRow}>
              {FILE_TYPE_OPTIONS.map(option => (
                <Chip
                  key={option}
                  label={labelForFileType(option)}
                  selected={option === fileType}
                  onPress={() => onFileTypeChange(option)}
                />
              ))}
            </View>
          </ScrollView>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: spacing.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  label: {
    fontFamily: typography.family.uiMedium,
    fontSize: typography.size.caption,
    minWidth: 38,
  },
  typeRow: { flexDirection: 'row', gap: spacing.xs, paddingRight: spacing.lg },
});
