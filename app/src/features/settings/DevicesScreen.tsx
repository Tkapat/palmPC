import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { BrandIcon } from '../../components/BrandIcon';
import type { DeviceInfo } from '../../api/types';
import { useApi } from '../../api/useApi';
import { EmptyState } from '../../components/EmptyState';
import { PrimaryButton } from '../../components/PrimaryButton';
import { Screen } from '../../components/Screen';
import { strings } from '../../i18n/strings';
import { useConnection } from '../../state/connection';
import { radius, spacing, typography } from '../../theme';
import { useTheme } from '../../theme/ThemeProvider';
import { formatDate } from '../../utils/format';
import type { RootStackParamList } from '../../navigation/types';

export function DevicesScreen() {
  const { colors } = useTheme();
  const api = useApi();
  const reset = useConnection(value => value.reset);
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!api) {
      setLoading(false);
      return;
    }
    let alive = true;
    api
      .listDevices()
      .then(result => alive && setDevices(result.devices))
      .catch(reason => alive && setError(String(reason?.message ?? reason)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [api]);

  const revoke = () => {
    if (!api) {
      return;
    }
    Alert.alert(strings.devices.revokeTitle, strings.devices.revokeBody, [
      { text: strings.actions.cancel, style: 'cancel' },
      {
        text: strings.devices.revoke,
        style: 'destructive',
        onPress: () => {
          api
            .revokeSelf()
            .then(() => {
              reset();
              navigation.navigate('Tabs');
            })
            .catch(reason => setError(String(reason?.message ?? reason)));
        },
      },
    ]);
  };

  if (loading) {
    return (
      <Screen>
        <ActivityIndicator color={colors.accent} style={styles.spinner} />
      </Screen>
    );
  }

  return (
    <Screen scroll>
      {error ? <Text style={[styles.error, { color: colors.danger }]}>{error}</Text> : null}
      {devices.length === 0 ? (
        <EmptyState
          icon={<BrandIcon name="phone" color={colors.textDim} size={48} />}
          title={strings.devices.emptyTitle}
        />
      ) : (
        <View style={styles.list}>
          {devices.map(device => (
            <View
              key={device.device_id}
              style={[styles.item, { backgroundColor: colors.surface, borderColor: colors.border }]}
            >
              <View style={[styles.icon, { backgroundColor: colors.surface2 }]}>
                {device.current ? (
                  <BrandIcon name="shield" color={colors.success} size={22} />
                ) : (
                  <BrandIcon name="phone" color={colors.textDim} size={22} />
                )}
              </View>
              <View style={styles.body}>
                <Text style={[styles.name, { color: colors.text }]} numberOfLines={1}>
                  {device.name}
                </Text>
                <Text style={[styles.meta, { color: colors.textDim }]} numberOfLines={1}>
                  {device.current ? `${strings.devices.current} · ` : ''}
                  {device.last_seen_ms
                    ? `Seen ${formatDate(device.last_seen_ms)}`
                    : `Paired ${formatDate(device.paired_ms)}`}
                </Text>
              </View>
            </View>
          ))}
          <PrimaryButton
            label={strings.devices.revoke}
            onPress={revoke}
            tone="danger"
          />
        </View>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  spinner: { paddingVertical: spacing.xxl },
  list: { gap: spacing.sm, paddingVertical: spacing.md },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.row,
    padding: spacing.md,
  },
  icon: {
    width: 40,
    height: 40,
    borderRadius: radius.chip,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: { flex: 1, gap: 2 },
  name: { fontFamily: typography.family.uiMedium, fontSize: typography.size.body },
  meta: { fontFamily: typography.family.mono, fontSize: typography.size.caption },
  error: { fontFamily: typography.family.ui, fontSize: typography.size.caption },
});
