import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { strings } from '../i18n/strings';
import { native } from '../native';
import { ensureLocalNetworkPermission } from '../native/permissions';
import { useConnection } from '../state/connection';
import type { RootStackParamList } from '../navigation/types';
import { radius, spacing, typography } from '../theme';
import { useTheme } from '../theme/ThemeProvider';
import { formatDate } from '../utils/format';
import { BrandIcon } from './BrandIcon';
import { ConnectionPill, connectionLabel } from './ConnectionPill';
import { Button } from './ui/Button';
import { FloatingDrawer } from './ui/FloatingDrawer';

interface ConnectionSheetProps {
  visible: boolean;
  onClose: () => void;
}

export function ConnectionSheet({ visible, onClose }: ConnectionSheetProps) {
  const { colors } = useTheme();
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const state = useConnection(value => value.state);
  const agent = useConnection(value => value.agent);
  const source = useConnection(value => value.source);
  const endpoint = useConnection(value => value.endpoint);
  const error = useConnection(value => value.error);
  const lastConnectedAt = useConnection(value => value.lastConnectedAt);
  const setState = useConnection(value => value.setState);
  const setConnectionError = useConnection(value => value.setError);

  const reconnect = async () => {
    const granted = await ensureLocalNetworkPermission();
    if (!granted) {
      setState('LOCAL_NETWORK_DENIED');
      onClose();
      return;
    }
    try {
      await native.startDiscovery();
    } catch (reason) {
      setConnectionError(String((reason as Error)?.message ?? reason));
    }
    onClose();
  };

  return (
    <FloatingDrawer visible={visible} onClose={onClose} title={strings.connection.details}>
      <View style={[styles.status, { backgroundColor: colors.surface2 }]}>
        <ConnectionPill />
        <Text style={[styles.statusText, { color: colors.textDim }]}>
          {connectionLabel[state]}
        </Text>
      </View>

      <Row icon="phone" label={strings.connection.agent} value={agent?.agent_name ?? '—'} />
      <Row icon="link" label={strings.connection.source} value={source ?? '—'} />
      <Row
        icon="radar"
        label={strings.connection.endpoint}
        value={endpoint ? `${endpoint.host}:${endpoint.port}` : '—'}
      />
      <Row
        icon="clock"
        label={strings.connection.lastConnected}
        value={lastConnectedAt ? formatDate(lastConnectedAt) : '—'}
      />
      {error ? <Row icon="info" label={strings.connection.lastError} value={error} danger /> : null}

      <View style={styles.actions}>
        <Button label={strings.laptop.reconnect} onPress={reconnect} />
        <Button
          variant="secondary"
          label={strings.laptop.enterAddress}
          onPress={() => {
            onClose();
            navigation.navigate('ManualConnect');
          }}
        />
        <Button
          variant="secondary"
          label={strings.laptop.pair}
          onPress={() => {
            onClose();
            navigation.navigate('Pair');
          }}
        />
      </View>
    </FloatingDrawer>
  );
}

function Row({
  icon,
  label,
  value,
  danger = false,
}: {
  icon?: React.ComponentProps<typeof BrandIcon>['name'];
  label: string;
  value: string;
  danger?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <View style={styles.row}>
      {icon ? (
        <BrandIcon name={icon} color={danger ? colors.danger : colors.textDim} size={16} />
      ) : null}
      <Text style={[styles.rowLabel, { color: colors.textDim }]}>{label}</Text>
      <Text
        style={[styles.rowValue, { color: danger ? colors.danger : colors.text }]}
        numberOfLines={2}
      >
        {value}
      </Text>
    </View>
  );
}

export function ConnectionButton({ plain = false }: { plain?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <ConnectionPill plain={plain} onPress={() => setOpen(true)} />
      <ConnectionSheet visible={open} onClose={() => setOpen(false)} />
    </>
  );
}

const styles = StyleSheet.create({
  status: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderRadius: radius.row,
    padding: spacing.sm,
  },
  statusText: { fontFamily: typography.family.ui, fontSize: typography.size.caption },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.xxs,
  },
  rowLabel: {
    width: 84,
    fontFamily: typography.family.uiMedium,
    fontSize: typography.size.caption,
  },
  rowValue: {
    flex: 1,
    fontFamily: typography.family.mono,
    fontSize: typography.size.caption,
  },
  actions: { gap: spacing.sm, paddingTop: spacing.sm },
});
