import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Screen } from './Screen';
import { spacing, typography } from '../theme';
import { useTheme } from '../theme/ThemeProvider';

export function PlaceholderScreen({ title, body }: { title: string; body: string }) {
  const { colors } = useTheme();
  return (
    <Screen scroll>
      <View style={styles.container}>
        <Text style={[styles.title, { color: colors.text }]}>{title}</Text>
        <Text style={[styles.body, { color: colors.textDim }]}>{body}</Text>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  container: { paddingTop: spacing.xl, gap: spacing.md },
  title: {
    fontFamily: typography.family.uiSemibold,
    fontSize: typography.size.title,
  },
  body: {
    fontFamily: typography.family.ui,
    fontSize: typography.size.body,
    lineHeight: typography.lineHeight.body,
  },
});
