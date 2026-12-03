import React, { useEffect, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BrandIcon } from '../BrandIcon';
import { GlassView } from './GlassView';
import { radius, spacing, typography } from '../../theme';
import { useTheme } from '../../theme/ThemeProvider';
import { useReduceMotion } from '../../motion/reduceMotion';

export interface FloatingDrawerProps {
  visible: boolean;
  onClose: () => void;
  title?: string;
  children: React.ReactNode;
  contentStyle?: StyleProp<ViewStyle>;
  scroll?: boolean;
}

/**
 * Detached "floating" drawer: a glass card that springs up from the bottom with
 * margins on every side and its own rounded corners, instead of a full-bleed
 * sheet glued to the screen edge. Backdrop fades; the panel uses the native
 * backdrop blur from GlassView. Falls back to instant states under reduce-motion.
 */
export function FloatingDrawer({
  visible,
  onClose,
  title,
  children,
  contentStyle,
  scroll = true,
}: FloatingDrawerProps) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const reduceMotion = useReduceMotion();
  const [mounted, setMounted] = useState(visible);
  const progress = useSharedValue(0);

  useEffect(() => {
    if (visible) {
      setMounted(true);
      progress.value = reduceMotion
        ? 1
        : withSpring(1, { damping: 22, stiffness: 240, mass: 0.85 });
      return;
    }
    if (!mounted) {
      return;
    }
    if (reduceMotion) {
      progress.value = 0;
      setMounted(false);
      return;
    }
    progress.value = withTiming(0, { duration: 180 }, finished => {
      if (finished) {
        runOnJS(setMounted)(false);
      }
    });
  }, [visible, mounted, progress, reduceMotion]);

  const backdropStyle = useAnimatedStyle(() => ({ opacity: progress.value }));
  const drawerStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ translateY: (1 - progress.value) * 120 }],
  }));

  if (!mounted) {
    return null;
  }

  return (
    <Modal
      visible={mounted}
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        style={styles.fill}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <View style={styles.root} pointerEvents="box-none">
          <Animated.View
            pointerEvents="none"
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: colors.scrim },
              backdropStyle,
            ]}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close"
            onPress={onClose}
            style={StyleSheet.absoluteFill}
          />
          <Animated.View
            style={[
              styles.wrap,
              { bottom: Math.max(insets.bottom, spacing.sm) + spacing.sm },
              drawerStyle,
            ]}
            pointerEvents="box-none"
          >
            <GlassView
              variant="surface"
              radius={radius.sheet}
              style={styles.glass}
            >
              <View style={styles.handleTrack}>
                <View
                  style={[styles.handle, { backgroundColor: colors.border }]}
                />
              </View>
              {title ? (
                <View style={styles.header}>
                  <Text style={[styles.title, { color: colors.text }]}>
                    {title}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Close"
                    hitSlop={8}
                    onPress={onClose}
                    style={styles.close}
                  >
                    <BrandIcon name="close" color={colors.textDim} size={20} />
                  </Pressable>
                </View>
              ) : null}
              {scroll ? (
                <ScrollView
                  bounces={false}
                  showsVerticalScrollIndicator={false}
                  contentContainerStyle={[styles.body, contentStyle]}
                >
                  {children}
                </ScrollView>
              ) : (
                <View style={[styles.body, contentStyle]}>{children}</View>
              )}
            </GlassView>
          </Animated.View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  root: { flex: 1, justifyContent: 'flex-end' },
  wrap: {
    position: 'absolute',
    left: spacing.md,
    right: spacing.md,
  },
  glass: {
    maxHeight: 560,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.lg,
  },
  handleTrack: { alignItems: 'center', paddingTop: spacing.sm },
  handle: {
    width: 40,
    height: 4,
    borderRadius: radius.pill,
    marginBottom: spacing.sm,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.md,
  },
  title: {
    flex: 1,
    fontFamily: typography.family.uiSemibold,
    fontSize: typography.size.heading,
  },
  close: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: { gap: spacing.md, paddingBottom: spacing.sm },
});
