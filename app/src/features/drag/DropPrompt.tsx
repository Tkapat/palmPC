import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useApi } from '../../api/useApi';
import { Button } from '../../components/ui/Button';
import { FloatingDrawer } from '../../components/ui/FloatingDrawer';
import { showToast } from '../../components/ui/Toast';
import { strings } from '../../i18n/strings';
import { spacing, typography } from '../../theme';
import { useTheme } from '../../theme/ThemeProvider';
import { useDrag } from '../../state/drag';
import { useBrowsers } from '../../state/browsers';
import { useSelection } from '../../state/selection';
import { executeDrop } from './drop';

/**
 * "Move or copy?" sheet shown when a drag is released. The destination is whatever folder the
 * user navigated to (or the folder row under the pointer), so the sheet only asks for the mode.
 */
export function DropPrompt() {
  const { colors } = useTheme();
  const api = useApi();
  const prompt = useDrag(state => state.prompt);
  const close = useDrag(state => state.closePrompt);
  const [busy, setBusy] = useState(false);

  const source = prompt?.source;
  const destination = prompt?.destination;
  const readOnly = destination?.kind === 'laptop' && destination.writable === false;
  const external = source?.kind === 'incoming';

  const run = async (mode: 'copy' | 'move') => {
    if (!source || !destination || busy) {
      return;
    }
    setBusy(true);
    try {
      const result = await executeDrop(api, source, destination, mode);
      showToast(result.message);
      useSelection.getState().clear('laptop');
      useSelection.getState().clear('phone');
      useBrowsers.getState().bumpRefresh();
      close();
    } catch (reason) {
      showToast(
        `${strings.drop.failed}: ${String((reason as Error)?.message ?? reason)}`,
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <FloatingDrawer
      visible={Boolean(prompt)}
      onClose={close}
      title={strings.drop.title}
      scroll={false}
    >
      <View style={styles.body}>
        <Text style={[styles.label, { color: colors.textDim }]}>
          {strings.drop.destination}
        </Text>
        <Text style={[styles.destination, { color: colors.text }]} numberOfLines={2}>
          {destination?.label ?? ''}
        </Text>
        {readOnly ? (
          <Text style={[styles.note, { color: colors.warning }]}>
            {strings.drop.readOnly}
          </Text>
        ) : null}
        {external ? (
          <Text style={[styles.note, { color: colors.textDim }]}>
            {strings.drop.externalNote}
          </Text>
        ) : null}
      </View>
      <Button
        label={strings.drop.copyHere}
        onPress={() => run('copy')}
        disabled={busy || readOnly}
      />
      <Button
        label={strings.drop.moveHere}
        variant="secondary"
        onPress={() => run('move')}
        disabled={busy || readOnly}
      />
      <Button
        label={strings.actions.cancel}
        variant="ghost"
        onPress={close}
        disabled={busy}
      />
    </FloatingDrawer>
  );
}

const styles = StyleSheet.create({
  body: { gap: spacing.xs },
  label: {
    fontFamily: typography.family.ui,
    fontSize: typography.size.caption,
  },
  destination: {
    fontFamily: typography.family.uiSemibold,
    fontSize: typography.size.body,
  },
  note: {
    fontFamily: typography.family.ui,
    fontSize: typography.size.caption,
    lineHeight: typography.lineHeight.caption,
    paddingTop: spacing.xs,
  },
});
