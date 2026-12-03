import { fileTypeTint, layout, palettes, spacing, typography } from '../src/theme/tokens';
import { durations, easings, limits, springs } from '../src/theme/motion';

describe('theme tokens', () => {
  test('dark and light define the same complete palette', () => {
    expect(Object.keys(palettes.dark).sort()).toEqual(Object.keys(palettes.light).sort());
    expect(palettes.dark.bg).toBe('#0B0B0C');
    expect(palettes.light.bg).toBe('#F6F0E1');
    expect(palettes.dark.accent).not.toBe(palettes.light.accent);
  });

  test('v2 palette exposes the extended tokens', () => {
    for (const colors of [palettes.dark, palettes.light]) {
      expect(colors.surface3).toMatch(/^#|rgba/);
      expect(colors.textFaint).toMatch(/^#/);
      expect(colors.accentText).toMatch(/^#/);
      expect(colors.accentSoft).toMatch(/^rgba/);
      expect(colors.scrim).toMatch(/^rgba/);
    }
    // pure white is never the "white"; cream is.
    expect(Object.values(palettes.dark)).not.toContain('#FFFFFF');
  });

  test('spacing is the 4-pt grid', () => {
    expect(spacing.xs).toBe(4);
    expect(spacing.xl).toBe(24);
    expect(layout.rowHeight).toBe(60);
    expect(layout.touchTarget).toBeGreaterThanOrEqual(48);
  });

  test('typography and file tints cover their contracts', () => {
    expect(typography.family.mono).toContain('JetBrainsMono');
    expect(Object.keys(fileTypeTint)).toEqual([
      'folder',
      'image',
      'video',
      'audio',
      'doc',
      'archive',
      'code',
      'other',
    ]);
  });

  test('motion tokens obey the no-more-than-600ms rule', () => {
    expect(Math.max(...Object.values(durations))).toBeLessThanOrEqual(limits.maxDuration);
    expect(limits.reducedMotionMax).toBeLessThanOrEqual(120);
    expect(easings.enter).toBe('power3.out');
    expect(springs.stiff.stiffness).toBeGreaterThan(springs.soft.stiffness);
  });
});
