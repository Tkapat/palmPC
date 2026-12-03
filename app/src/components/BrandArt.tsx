import React, { useMemo } from 'react';
import { SvgXml } from 'react-native-svg';
import {
  brandIllustrations,
  brandLogos,
  type BrandArtName,
  type BrandLogoName,
} from '../assets/brand';
import { useTheme } from '../theme/ThemeProvider';

const LIGHT_SWAPS: [string, string][] = [
  ['#F4EEDF', '#16150F'],
  ['#6F6B5F', '#9A937F'],
  ['#141416', '#FFFBF0'],
  ['#FF8A4C', '#F26A2E'],
];

function applyTheme(xml: string, light: boolean): string {
  if (!light) {
    return xml;
  }
  return LIGHT_SWAPS.reduce((acc, [from, to]) => acc.split(from).join(to), xml);
}

interface BrandArtProps {
  name: BrandArtName;
  width?: number;
}

/** Line-art illustration from the brand kit (240x180 canvas). */
export function BrandArt({ name, width = 200 }: BrandArtProps) {
  const { scheme } = useTheme();
  const xml = useMemo(
    () => applyTheme(brandIllustrations[name], scheme === 'light'),
    [name, scheme],
  );
  return <SvgXml xml={xml} width={width} height={(width * 3) / 4} />;
}

interface BrandLogoProps {
  name?: BrandLogoName;
  width?: number;
}

/** Brand mark / lockup from the kit, transparent background. */
export function BrandLogo({
  name = 'palmpc-mark-on-dark',
  width = 48,
}: BrandLogoProps) {
  const { scheme } = useTheme();
  const source = name.endsWith('-on-dark') && scheme === 'light'
    ? (name.replace('-on-dark', '-on-light') as BrandLogoName)
    : name;
  const xml = useMemo(() => brandLogos[source], [source]);
  return <SvgXml xml={xml} width={width} height={width} />;
}
