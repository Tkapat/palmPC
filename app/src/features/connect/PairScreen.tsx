import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { BrandIcon } from '../../components/BrandIcon';
import { PrimaryButton } from '../../components/PrimaryButton';
import { Screen } from '../../components/Screen';
import { strings } from '../../i18n/strings';
import { native, PalmNativeError, type PairingPrepared } from '../../native';
import { useConnection } from '../../state/connection';
import { radius, spacing, typography } from '../../theme';
import { useTheme } from '../../theme/ThemeProvider';
import type { RootStackParamList } from '../../navigation/types';

type Phase = 'input' | 'waiting' | 'error';

function deviceName(): string {
  const model = (Platform.constants as { Model?: string } | undefined)?.Model;
  return model ? `Android ${model}` : 'Android phone';
}

function pairingError(reason: unknown): string {
  if (reason instanceof PalmNativeError) {
    switch (reason.code) {
      case 'pairing_expired':
        return strings.pair.expired;
      case 'pairing_rejected':
        return strings.pair.rejected;
      case 'pairing_locked':
        return strings.pair.locked;
      case 'pairing_bad_proof':
      case 'pairing_bad_cert':
        return strings.pair.badProof;
      case 'tls_error':
        return strings.pair.pinFailed;
      default:
        return reason.message;
    }
  }
  return reason instanceof Error ? reason.message : String(reason);
}

export function PairScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { colors } = useTheme();
  const setConnected = useConnection(value => value.setConnected);
  const [link, setLink] = useState('');
  const [phase, setPhase] = useState<Phase>('input');
  const [prepared, setPrepared] = useState<PairingPrepared | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    native.setSecureScreen(true).catch(() => undefined);
    return () => {
      mounted.current = false;
      native.setSecureScreen(false).catch(() => undefined);
    };
  }, []);

  const start = useCallback(async () => {
    setError(null);
    let preparedLink: PairingPrepared;
    try {
      preparedLink = await native.preparePairing(link.trim());
    } catch (reason) {
      setError(pairingError(reason));
      setPhase('error');
      return;
    }
    if (!mounted.current) {
      return;
    }
    setPrepared(preparedLink);
    setPhase('waiting');
    try {
      const result = await native.completePairing(deviceName());
      if (!mounted.current) {
        return;
      }
      setConnected(
        {
          agent_id: result.agent_id,
          agent_name: result.agent_name,
          proto: result.proto,
          server_time: new Date().toISOString(),
        },
        'manual',
        { host: result.host, port: result.port },
        result.fp,
      );
      navigation.popToTop();
    } catch (reason) {
      if (!mounted.current) {
        return;
      }
      setError(pairingError(reason));
      setPhase('error');
    }
  }, [link, navigation, setConnected]);

  const reset = () => {
    setPrepared(null);
    setError(null);
    setPhase('input');
  };

  return (
    <Screen scroll>
      <View style={styles.container}>
        <View style={[styles.badge, { backgroundColor: colors.surface2 }]}>
          <BrandIcon name="shield" color={colors.accent} size={22} />
        </View>
        <Text style={[styles.title, { color: colors.text }]}>{strings.pair.title}</Text>
        <Text style={[styles.body, { color: colors.textDim }]}>{strings.pair.body}</Text>

        {phase === 'input' ? (
          <View style={styles.section}>
            <Text style={[styles.label, { color: colors.textDim }]}>{strings.pair.linkLabel}</Text>
            <TextInput
              value={link}
              onChangeText={setLink}
              placeholder={strings.pair.linkPlaceholder}
              placeholderTextColor={colors.textDim}
              autoCapitalize="none"
              autoCorrect={false}
              multiline
              style={[
                styles.input,
                {
                  color: colors.text,
                  backgroundColor: colors.surface,
                  borderColor: colors.border,
                },
              ]}
            />
            <PrimaryButton
              label={strings.pair.start}
              onPress={start}
              disabled={link.trim().length === 0}
            />
          </View>
        ) : null}

        {phase === 'waiting' && prepared ? (
          <View style={styles.section}>
            <Text style={[styles.label, { color: colors.textDim }]}>{strings.pair.sasLabel}</Text>
            <View style={[styles.sasCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
              <Text
                accessibilityLabel={`${strings.pair.sasLabel} ${prepared.sas_display}`}
                style={[styles.sas, { color: colors.text }]}
              >
                {prepared.sas_display}
              </Text>
              <Text style={[styles.agent, { color: colors.textDim }]}>
                {prepared.agent_name || strings.pair.unknownAgent}
              </Text>
            </View>
            <Text style={[styles.body, { color: colors.textDim }]}>{strings.pair.sasBody}</Text>
            <View style={styles.waiting}>
              <ActivityIndicator color={colors.accent} />
              <Text style={[styles.waitingText, { color: colors.textDim }]}>
                {strings.pair.waiting}
              </Text>
            </View>
          </View>
        ) : null}

        {phase === 'error' ? (
          <View style={styles.section}>
            <Text style={[styles.error, { color: colors.danger }]}>{error}</Text>
            <PrimaryButton label={strings.actions.retry} onPress={reset} />
          </View>
        ) : null}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  container: { paddingTop: spacing.xl, gap: spacing.md, paddingBottom: spacing.xxl },
  badge: {
    width: 48,
    height: 48,
    borderRadius: radius.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontFamily: typography.family.uiSemibold,
    fontSize: typography.size.title,
  },
  body: {
    fontFamily: typography.family.ui,
    fontSize: typography.size.body,
    lineHeight: typography.lineHeight.body,
  },
  section: { gap: spacing.md, paddingTop: spacing.sm },
  label: {
    fontFamily: typography.family.uiMedium,
    fontSize: typography.size.caption,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  input: {
    minHeight: 96,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.row,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    fontFamily: typography.family.mono,
    fontSize: typography.size.caption,
    textAlignVertical: 'top',
  },
  sasCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.card,
    paddingVertical: spacing.xl,
    paddingHorizontal: spacing.lg,
    alignItems: 'center',
    gap: spacing.sm,
  },
  sas: {
    fontFamily: typography.family.mono,
    fontSize: 44,
    letterSpacing: 6,
  },
  agent: {
    fontFamily: typography.family.uiMedium,
    fontSize: typography.size.caption,
  },
  waiting: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  waitingText: {
    fontFamily: typography.family.ui,
    fontSize: typography.size.caption,
  },
  error: {
    fontFamily: typography.family.ui,
    fontSize: typography.size.body,
    lineHeight: typography.lineHeight.body,
  },
});
