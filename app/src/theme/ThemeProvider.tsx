import React, { createContext, useContext, useMemo } from 'react';
import { useColorScheme } from 'react-native';
import { useSettings } from '../state/settings';
import type { ColorScheme, ThemeColors } from './tokens';
import { palettes } from './tokens';

export interface Theme {
  scheme: ColorScheme;
  colors: ThemeColors;
}

const fallback: Theme = { scheme: 'dark', colors: palettes.dark };
const ThemeContext = createContext<Theme>(fallback);

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const system = useColorScheme();
  const mode = useSettings(state => state.themeMode);
  const scheme: ColorScheme =
    mode === 'system' ? (system === 'light' ? 'light' : 'dark') : mode;
  const theme = useMemo<Theme>(() => ({ scheme, colors: palettes[scheme] }), [scheme]);

  return <ThemeContext.Provider value={theme}>{children}</ThemeContext.Provider>;
}

export function useTheme(): Theme {
  return useContext(ThemeContext);
}
