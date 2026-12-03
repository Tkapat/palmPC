export type ColorScheme = 'dark' | 'light';

export interface ThemeColors {
  bg: string;
  surface: string;
  surface2: string;
  surface3: string;
  border: string;
  text: string;
  textDim: string;
  textFaint: string;
  accent: string;
  accentText: string;
  accentSoft: string;
  onAccent: string;
  success: string;
  warning: string;
  danger: string;
  scrim: string;
}

/**
 * palmPC 2.0 palette: black by default, cream for light. Pure white is never used;
 * cream is the "white". Verify contrast with the theme test + CI script.
 */
export const palettes: Record<ColorScheme, ThemeColors> = {
  dark: {
    bg: '#0B0B0C',
    surface: '#141416',
    surface2: '#1D1D20',
    surface3: '#26262A',
    border: '#2B2B30',
    text: '#F4EEDF',
    textDim: '#A8A291',
    textFaint: '#6F6B5F',
    accent: '#FF8A4C',
    accentText: '#FF8A4C',
    accentSoft: 'rgba(255,138,76,0.14)',
    onAccent: '#0B0B0C',
    success: '#8FD6A0',
    warning: '#FFC857',
    danger: '#FF7B7B',
    scrim: 'rgba(0,0,0,0.6)',
  },
  light: {
    bg: '#F6F0E1',
    surface: '#FFFBF0',
    surface2: '#EFE7D3',
    surface3: '#E7DDC4',
    border: '#DDD3BA',
    text: '#16150F',
    textDim: '#655F4F',
    textFaint: '#9A937F',
    accent: '#F26A2E',
    accentText: '#B8420C',
    accentSoft: 'rgba(242,106,46,0.14)',
    onAccent: '#16150F',
    success: '#2E7D4F',
    warning: '#9A6700',
    danger: '#C23B3B',
    scrim: 'rgba(22,21,15,0.4)',
  },
};

export const spacing = {
  xxs: 2,
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
} as const;

export const radius = {
  thumb: 12,
  row: 16,
  card: 20,
  sheet: 28,
  tabBar: 32,
  chip: 999,
  pill: 999,
} as const;

export const layout = {
  rowHeight: 60,
  gridTile: 96,
  touchTarget: 48,
  pagePadding: 16,
  icon: 24,
  iconSmall: 20,
  buttonHeight: 40,
  iconButton: 40,
  chipHeight: 32,
  fab: 56,
  tabBarHeight: 64,
  miniBarHeight: 56,
} as const;

export const typography = {
  family: {
    ui: 'InterVariable',
    uiMedium: 'InterVariable',
    uiSemibold: 'InterVariable',
    mono: 'JetBrainsMono-Regular',
  },
  weight: {
    regular: '400',
    medium: '500',
    bold: '700',
    heavy: '800',
  },
  size: {
    caption: 12,
    body: 14,
    callout: 16,
    title: 18,
    heading: 22,
    hero: 30,
  },
  lineHeight: {
    caption: 16,
    body: 20,
    callout: 22,
    title: 26,
    heading: 30,
    hero: 38,
  },
} as const;

export type FileKind =
  | 'folder'
  | 'image'
  | 'video'
  | 'audio'
  | 'doc'
  | 'archive'
  | 'code'
  | 'other';

export const fileTypeTint: Record<FileKind, string> = {
  folder: '#FF8A4C',
  image: '#8FD6A0',
  video: '#FFC857',
  audio: '#C9A0FF',
  doc: '#7FB2FF',
  archive: '#F2994A',
  code: '#5BD6D6',
  other: '#A8A291',
};

/**
 * Glass surfaces from the 2026 redesign. Only four surfaces may be glass:
 * header, floating dock, floating action buttons and the transfer mini-bar.
 */
export const glass = {
  dark: {
    header: { fill: 'rgba(18,18,21,0.54)', blur: 24 },
    surface: { fill: 'rgba(26,26,30,0.58)', blur: 24 },
    border: 'rgba(255,255,255,0.10)',
    hairlineTop: 'rgba(255,255,255,0.06)',
    solid: '#16161A',
    shadow: 'rgba(0,0,0,0.55)',
    glow: 'rgba(255,138,76,0.45)',
  },
  light: {
    header: { fill: 'rgba(255,251,240,0.62)', blur: 24 },
    surface: { fill: 'rgba(255,251,240,0.66)', blur: 24 },
    border: 'rgba(22,21,15,0.08)',
    hairlineTop: 'rgba(255,255,255,0.5)',
    solid: '#FFFBF0',
    shadow: 'rgba(22,21,15,0.18)',
    glow: 'rgba(242,106,46,0.35)',
  },
} as const;

export type GlassTokens = (typeof glass)['dark'];
