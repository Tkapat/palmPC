import React, { forwardRef, useEffect, useRef } from 'react';
import { Keyboard, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { BrandIcon } from './BrandIcon';
import { radius, spacing, typography } from '../theme';
import { useTheme } from '../theme/ThemeProvider';

type TextInputHandle = React.ComponentRef<typeof TextInput>;

interface SearchBarProps {
  value: string;
  onChangeText: (text: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
}

/**
 * Search field shared by every browser.
 *
 * It blurs itself when the keyboard goes away. Without this, dismissing the keyboard leaves the
 * field focused and the caret keeps blinking until the screen is left and re-entered.
 */
export const SearchBar = forwardRef<TextInputHandle, SearchBarProps>(function SearchBar(
  { value, onChangeText, placeholder, autoFocus },
  ref,
) {
  const { colors } = useTheme();
  const inputRef = useRef<TextInputHandle | null>(null);

  useEffect(() => {
    const subscription = Keyboard.addListener('keyboardDidHide', () => {
      inputRef.current?.blur();
    });
    return () => subscription.remove();
  }, []);

  const assignRef = (node: TextInputHandle | null) => {
    inputRef.current = node;
    if (typeof ref === 'function') {
      ref(node);
    } else if (ref) {
      ref.current = node;
    }
  };

  return (
    <View
      style={[styles.box, { backgroundColor: colors.surface2, borderColor: colors.border }]}
    >
      <BrandIcon name="search" color={colors.textDim} size={18} />
      <TextInput
        ref={assignRef}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.textDim}
        autoCapitalize="none"
        autoCorrect={false}
        autoFocus={autoFocus}
        returnKeyType="search"
        blurOnSubmit
        onSubmitEditing={() => inputRef.current?.blur()}
        style={[styles.input, { color: colors.text }]}
      />
      {value.length > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Clear search"
          hitSlop={8}
          onPress={() => {
            onChangeText('');
            inputRef.current?.blur();
          }}
        >
          <BrandIcon name="close" color={colors.textDim} size={18} />
        </Pressable>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  box: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    height: 44,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.lg,
  },
  input: {
    flex: 1,
    fontFamily: typography.family.ui,
    fontSize: typography.size.body,
    paddingVertical: spacing.sm,
  },
});
