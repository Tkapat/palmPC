import { create } from 'zustand';
import type { ColorScheme } from '../theme/tokens';

export type ThemeMode = 'system' | ColorScheme;
export type ReduceMotionMode = 'system' | 'on' | 'off';
export type HapticsMode = 'off' | 'subtle' | 'strong';
export type DropAction = 'copy' | 'move' | 'ask';

interface SettingsState {
  themeMode: ThemeMode;
  reduceMotion: ReduceMotionMode;
  hapticsMode: HapticsMode;
  dropAction: DropAction;
  transfersParallel: number;
  askOnConflict: boolean;
  autoResume: boolean;
  reduceTransparency: boolean;
  alwaysShowTabLabels: boolean;
  setThemeMode: (mode: ThemeMode) => void;
  setReduceMotion: (mode: ReduceMotionMode) => void;
  setHapticsMode: (mode: HapticsMode) => void;
  setDropAction: (action: DropAction) => void;
  setTransfersParallel: (count: number) => void;
  setAskOnConflict: (ask: boolean) => void;
  setAutoResume: (resume: boolean) => void;
  setReduceTransparency: (value: boolean) => void;
  setAlwaysShowTabLabels: (value: boolean) => void;
}

export const useSettings = create<SettingsState>(set => ({
  themeMode: 'system',
  reduceMotion: 'system',
  hapticsMode: 'strong',
  dropAction: 'copy',
  transfersParallel: 2,
  askOnConflict: true,
  autoResume: true,
  reduceTransparency: false,
  alwaysShowTabLabels: false,
  setThemeMode: themeMode => set({ themeMode }),
  setReduceMotion: reduceMotion => set({ reduceMotion }),
  setHapticsMode: hapticsMode => set({ hapticsMode }),
  setDropAction: dropAction => set({ dropAction }),
  setTransfersParallel: transfersParallel => set({ transfersParallel }),
  setAskOnConflict: askOnConflict => set({ askOnConflict }),
  setAutoResume: autoResume => set({ autoResume }),
  setReduceTransparency: reduceTransparency => set({ reduceTransparency }),
  setAlwaysShowTabLabels: alwaysShowTabLabels => set({ alwaysShowTabLabels }),
}));
