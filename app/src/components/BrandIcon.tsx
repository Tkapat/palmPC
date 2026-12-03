import React, { useMemo } from 'react';
import { SvgXml } from 'react-native-svg';
import { brandIcons, type BrandIconName } from '../assets/brand';

interface BrandIconProps {
  name: BrandIconName;
  size?: number;
  color?: string;
}

/**
 * Monoline icon from the palmPC brand kit. The kit strokes use `currentColor`,
 * which we resolve to an explicit tint so SvgXml needs no CSS inheritance.
 */
export function BrandIcon({ name, size = 24, color = '#F4EEDF' }: BrandIconProps) {
  const xml = useMemo(
    () => brandIcons[name].split('currentColor').join(color),
    [color, name],
  );
  return <SvgXml xml={xml} width={size} height={size} />;
}
