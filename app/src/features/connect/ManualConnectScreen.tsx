import React, { useCallback, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TextInput, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { PrimaryButton } from '../../components/PrimaryButton';
import { Screen } from '../../components/Screen';
import { strings } from '../../i18n/strings';
import { native, PalmNativeError } from '../../native';
import { radius, spacing, typography } from '../../theme';
import { useTheme } from '../../theme/ThemeProvider';
import type { RootStackParamList } from '../../navigation/types';

const DEFAULT_PORT = 47820;

function parseAddress(value: string): { host: string; port: number } | null {
  const text = value.trim();
  if (!text) {
    return null;
  }
  if (text.startsWith('[')) {
    const close = text.indexOf(']');
    if (close < 0) {
      return null;
    }
    const host = text.slice(1, close);
    const rest = text.slice(close + 1);
    if (!rest) {
      return { host, port: DEFAULT_PORT };
    }
    if (!rest.startsWith(':')) {
      return null;
    }
    const port = Number(rest.slice(1));
    return host && port >= 1 && port <= 65535 ? { host, port } : null;
  }
  const parts = text.split(':');
  if (parts.length === 2) {
    const port = Number(parts[1]);
    return parts[0] && port >= 1 && port <= 65535 ? { host: parts[0], port } : null;
  }
  return { host: text, port: DEFAULT_PORT };
}

export function ManualConnectScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { colors } = useTheme();
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsPair, setNeedsPair] = useState(false);

  const connect = useCallback(async () => {
    const parsed = parseAddress(address);
    if (!parsed) {
      setError(strings.manual.invalidAddress);
      return;
    }
    setBusy(true);
    setError(null);
    setNeedsPair(false);
    try {
      await native.connectManual(parsed.host, parsed.port);
      navigation.popToTop();
    } catch (reason) {
      if (reason instanceof PalmNativeError) {
        if (reason.code === 'not_paired') {
          setNeedsPair(true);
          setError(strings.manual.notPaired);
        } else if (reason.code === 'tls_error') {
          setError(strings.manual.tlsFailed);
        } else {
          setError(reason.message);
        }
      } else {
        setError(reason instanceof Error ? reason.message : String(reason));
      }
    } finally {
      setBusy(false);
    }
  }, [address, navigation]);

  return (
    <Screen scroll>
      <View style={styles.container}>
        <Text style={[styles.title, { color: colors.text }]}>{strings.manual.title}</Text>
        <Text style={[styles.body, { color: colors.textDim }]}>{strings.manual.body}</Text>

        <TextInput
          value={address}
          onChangeText={setAddress}
          placeholder={strings.manual.placeholder}
          placeholderTextColor={colors.textDim}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          editable={!busy}
          style={[
            styles.input,
            {
              color: colors.text,
              backgroundColor: colors.surface,
              borderColor: colors.border,
            },
          ]}
        />

        {error ? <Text style={[styles.error, { color: colors.danger }]}>{error}</Text> : null}

        {busy ? (
          <View style={styles.busy}>
            <ActivityIndicator color={colors.accent} />
            <Text style={[styles.body, { color: colors.textDim }]}>{strings.manual.connecting}</Text>
          </View>
        ) : (
          <PrimaryButton
            label={strings.actions.connect}
            onPress={connect}
            disabled={address.trim().length === 0}
          />
        )}

        {needsPair ? (
          <PrimaryButton
            tone="neutral"
            label={strings.laptop.pair}
            onPress={() => navigation.navigate('Pair')}
          />
        ) : null}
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
  input: {
    minHeight: 48,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.row,
    paddingHorizontal: spacing.md,
    fontFamily: typography.family.mono,
    fontSize: typography.size.body,
  },
  error: {
    fontFamily: typography.family.ui,
    fontSize: typography.size.body,
    lineHeight: typography.lineHeight.body,
  },
  busy: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
});
