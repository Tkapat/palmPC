import React from 'react';
import { Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { BrandIcon } from '../../components/BrandIcon';
import { Screen } from '../../components/Screen';
import { Card } from '../../components/ui/Card';
import {
  SegmentedControl,
  type SegmentOption,
} from '../../components/ui/SegmentedControl';
import type { RootStackParamList } from '../../navigation/types';
import { strings } from '../../i18n/strings';
import { spacing, typography } from '../../theme';
import { useTheme } from '../../theme/ThemeProvider';
import { useTabBarClearance } from '../../theme/tabBar';
import {
  useSettings,
  type DropAction,
  type HapticsMode,
  type ReduceMotionMode,
  type ThemeMode,
} from '../../state/settings';

const THEME_OPTIONS: SegmentOption<ThemeMode>[] = [
  { key: 'system', label: strings.settings.themeSystem },
  { key: 'dark', label: strings.settings.themeDark },
  { key: 'light', label: strings.settings.themeLight },
];

const MOTION_OPTIONS: SegmentOption<ReduceMotionMode>[] = [
  { key: 'system', label: strings.settings.reduceMotionSystem },
  { key: 'on', label: strings.settings.reduceMotionOn },
  { key: 'off', label: strings.settings.reduceMotionOff },
];

const HAPTICS_OPTIONS: SegmentOption<HapticsMode>[] = [
  { key: 'off', label: strings.settings.hapticsOff },
  { key: 'subtle', label: strings.settings.hapticsSubtle },
  { key: 'strong', label: strings.settings.hapticsStrong },
];

const DROP_OPTIONS: SegmentOption<DropAction>[] = [
  { key: 'copy', label: strings.settings.dropCopy },
  { key: 'move', label: strings.settings.dropMove },
  { key: 'ask', label: strings.settings.dropAsk },
];

const PARALLEL_OPTIONS: SegmentOption[] = [
  { key: '1', label: '1' },
  { key: '2', label: '2' },
  { key: '3', label: '3' },
  { key: '4', label: '4' },
];

function SectionTitle({
  icon,
  label,
}: {
  icon: React.ComponentProps<typeof BrandIcon>['name'];
  label: string;
}) {
  const { colors } = useTheme();
  return (
    <View style={styles.sectionHeader}>
      <BrandIcon name={icon} color={colors.textDim} size={18} />
      <Text style={[styles.sectionTitle, { color: colors.text }]}>{label}</Text>
    </View>
  );
}

function ToggleRow({
  icon,
  label,
  value,
  onChange,
}: {
  icon?: React.ComponentProps<typeof BrandIcon>['name'];
  label: string;
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  const { colors } = useTheme();
  return (
    <View style={styles.toggleRow}>
      {icon ? <BrandIcon name={icon} color={colors.textDim} size={18} /> : null}
      <Text style={[styles.body, styles.grow, { color: colors.text }]}>{label}</Text>
      <Switch
        accessibilityLabel={label}
        value={value}
        onValueChange={onChange}
        trackColor={{ false: colors.surface3, true: colors.accentSoft }}
        thumbColor={value ? colors.accent : colors.textFaint}
      />
    </View>
  );
}

function LinkRow({
  icon,
  label,
  onPress,
}: {
  icon: React.ReactNode;
  label: string;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [
        styles.linkRow,
        {
          backgroundColor: pressed ? colors.surface2 : 'transparent',
          borderColor: colors.border,
        },
      ]}
    >
      {icon}
      <Text style={[styles.linkText, { color: colors.text }]}>{label}</Text>
      <BrandIcon name="chevron-right" color={colors.textDim} size={18} />
    </Pressable>
  );
}

export function SettingsScreen() {
  const { colors } = useTheme();
  const tabBarClearance = useTabBarClearance();
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const themeMode = useSettings(state => state.themeMode);
  const reduceMotion = useSettings(state => state.reduceMotion);
  const hapticsMode = useSettings(state => state.hapticsMode);
  const dropAction = useSettings(state => state.dropAction);
  const transfersParallel = useSettings(state => state.transfersParallel);
  const askOnConflict = useSettings(state => state.askOnConflict);
  const autoResume = useSettings(state => state.autoResume);
  const reduceTransparency = useSettings(state => state.reduceTransparency);
  const alwaysShowTabLabels = useSettings(state => state.alwaysShowTabLabels);
  const setThemeMode = useSettings(state => state.setThemeMode);
  const setReduceMotion = useSettings(state => state.setReduceMotion);
  const setHapticsMode = useSettings(state => state.setHapticsMode);
  const setDropAction = useSettings(state => state.setDropAction);
  const setTransfersParallel = useSettings(state => state.setTransfersParallel);
  const setAskOnConflict = useSettings(state => state.setAskOnConflict);
  const setAutoResume = useSettings(state => state.setAutoResume);
  const setReduceTransparency = useSettings(state => state.setReduceTransparency);
  const setAlwaysShowTabLabels = useSettings(state => state.setAlwaysShowTabLabels);

  return (
    <Screen scroll bottomInset={tabBarClearance}>
      <View style={styles.header}>
        <Text style={[styles.title, { color: colors.text }]}>{strings.settings.title}</Text>
      </View>

      <View style={styles.section}>
        <SectionTitle icon="sun" label={strings.settings.appearance} />
        <Card style={styles.card}>
          <Text style={[styles.label, { color: colors.textDim }]}>
            {strings.settings.theme}
          </Text>
          <SegmentedControl<ThemeMode>
            options={THEME_OPTIONS}
            value={themeMode}
            onChange={setThemeMode}
          />
          <Text style={[styles.label, { color: colors.textDim }]}>
            {strings.settings.reduceMotion}
          </Text>
          <SegmentedControl<ReduceMotionMode>
            options={MOTION_OPTIONS}
            value={reduceMotion}
            onChange={setReduceMotion}
          />
          <ToggleRow
            icon="eye"
            label={strings.settings.reduceTransparency}
            value={reduceTransparency}
            onChange={setReduceTransparency}
          />
          <ToggleRow
            label={strings.settings.alwaysShowTabLabels}
            value={alwaysShowTabLabels}
            onChange={setAlwaysShowTabLabels}
          />
        </Card>
      </View>

      <View style={styles.section}>
        <SectionTitle icon="haptics" label={strings.settings.gestures} />
        <Card style={styles.card}>
          <Text style={[styles.label, { color: colors.textDim }]}>
            {strings.settings.haptics}
          </Text>
          <SegmentedControl<HapticsMode>
            options={HAPTICS_OPTIONS}
            value={hapticsMode}
            onChange={setHapticsMode}
          />
          <Text style={[styles.label, { color: colors.textDim }]}>
            {strings.settings.dropAction}
          </Text>
          <SegmentedControl<DropAction>
            options={DROP_OPTIONS}
            value={dropAction}
            onChange={setDropAction}
          />
        </Card>
      </View>

      <View style={styles.section}>
        <SectionTitle icon="drag" label={strings.settings.transfers} />
        <Card style={styles.card}>
          <Text style={[styles.label, { color: colors.textDim }]}>
            {strings.settings.parallel}
          </Text>
          <SegmentedControl
            options={PARALLEL_OPTIONS}
            value={String(transfersParallel)}
            onChange={value => setTransfersParallel(Number(value))}
          />
          <ToggleRow
            label={strings.settings.askOnConflict}
            value={askOnConflict}
            onChange={setAskOnConflict}
          />
          <ToggleRow
            label={strings.settings.autoResume}
            value={autoResume}
            onChange={setAutoResume}
          />
        </Card>
      </View>

      <View style={styles.section}>
        <SectionTitle icon="lock" label={strings.settings.security} />
        <Card style={styles.card}>
          <Text style={[styles.body, { color: colors.textDim }]}>
            {strings.settings.securityBody}
          </Text>
          <View style={styles.links}>
            <LinkRow
              icon={<BrandIcon name="shield" color={colors.accent} size={20} />}
              label={strings.stack.devices}
              onPress={() => navigation.navigate('Devices')}
            />
            <LinkRow
              icon={<BrandIcon name="trash" color={colors.warning} size={20} />}
              label={strings.stack.trash}
              onPress={() => navigation.navigate('Trash')}
            />
          </View>
        </Card>
      </View>

      <View style={styles.section}>
        <SectionTitle icon="info" label={strings.settings.about} />
        <Text style={[styles.body, { color: colors.textDim }]}>
          {strings.settings.version} 0.1.0
        </Text>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: { paddingTop: spacing.md, paddingBottom: spacing.lg },
  title: {
    fontFamily: typography.family.uiSemibold,
    fontSize: typography.size.hero,
  },
  section: { gap: spacing.md, paddingBottom: spacing.xl },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  sectionTitle: {
    fontFamily: typography.family.uiSemibold,
    fontSize: typography.size.callout,
  },
  card: { gap: spacing.md },
  label: {
    fontFamily: typography.family.uiMedium,
    fontSize: typography.size.caption,
  },
  body: {
    fontFamily: typography.family.ui,
    fontSize: typography.size.body,
    lineHeight: typography.lineHeight.body,
  },
  grow: { flex: 1 },
  toggleRow: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  links: { gap: spacing.sm },
  linkRow: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 16,
    paddingHorizontal: spacing.md,
  },
  linkText: {
    flex: 1,
    fontFamily: typography.family.uiMedium,
    fontSize: typography.size.body,
  },
});
