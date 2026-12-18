import { afterEach, describe, expect, it, vi } from 'vitest';
import { converter, wcagContrast } from 'culori';
import { generateTheme, newThemeSeed } from '../proceduralTheme';
import { contrast, oklch, onColor, overlay } from '../themeColors';
import * as palette from '../themePalette';
import { ALL_THEME_NAMES, isLightTheme } from '../themeUtils';

const { accents, monochrome, resolveTheme } = palette;

describe('procedural themes', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('only restricts fresh seeds at night, never replay', () => {
    vi.useFakeTimers();
    vi.spyOn(crypto, 'getRandomValues').mockImplementation(array => {
      (array as Uint32Array)[0] = 0xffffffff;
      return array;
    });
    for (const hour of [0, 6, 7, 16, 17, 23]) {
      vi.setSystemTime(new Date(2026, 8, 1, hour));
      expect(newThemeSeed()).toBe(hour < 7 || hour >= 17 ? 0xfffffffe : 0xffffffff);
    }
    const before = generateTheme(1);
    expect(isLightTheme(before)).toBe(true);
    vi.setSystemTime(new Date(2026, 8, 1, 10));
    expect(generateTheme(1)).toEqual(before);
    for (let seed = 0; seed < 1000; seed += 2) expect(generateTheme(seed).isLight).toBe(false);
  });

  it('maps out-of-gamut colors along constant OKLCH hue and lightness', () => {
    const convert = converter('oklch');
    for (let h = 0; h < 360; h += 5) {
      const color = convert(oklch(0.65, 0.45, h))!;
      expect(Math.abs((color.h! - h + 540) % 360 - 180)).toBeLessThan(1.5);
      expect(color.l).toBeCloseTo(0.65, 2);
      expect(color.c).toBeGreaterThan(0.09);
    }
    expect(oklch(0.627955, 0.25768, 29.234)).toBe('#ff0000');
    expect(contrast('#ffffff', '#000000')).toBe(21);
  });

  it('checks HEX, glass, status overlays and visual diversity over 4096 seeds', () => {
    const styles = new Set(), harmonies = new Set(), unique = new Set();
    let lights = 0;
    for (let i = 0; i < 4096; i++) {
      const seed = Math.imul(i, 2654435761) >>> 0;
      const theme = generateTheme(seed);
      const { colors, fills, stops, isLight } = theme;
      if (theme.style === 'fallback' || !palette.validPalette(theme)) throw Error('Invalid seed ' + seed);
      styles.add(theme.style);
      harmonies.add(theme.harmony);
      unique.add([fills.primary, fills.secondary, fills.tertiary, colors.surface].join());
      if (isLight) lights++;
      const backdrops = [...stops, colors.surface, colors.hover, colors.surfaceRaised, colors.accentMuted,
        ...stops.map(stop => overlay(overlay(stop, colors.background, isLight ? 0.3 : 0.4), fills.primary, 0.07)),
        overlay(colors.background, isLight ? '#000000' : '#ffffff', isLight ? 0.16 : 0.09)];
      for (const bg of backdrops) {
        if (!/^#[a-f0-9]{6}$/.test(bg) || contrast(colors.text, bg) < 7
          || contrast(colors.textSecondary, bg) < 4.5 || contrast(colors.focus, bg) < 3
          || contrast(colors.borderStrong, bg) < 3) throw Error('Surface ' + seed);
        for (const role of accents) {
          if (contrast(colors[role], overlay(bg, colors[role], 25 / 255)) < 4.5)
            throw Error(role + ' on hover ' + seed);
        }
      }
      for (const role of ['active', 'warning', 'primary'] as const) {
        if (contrast(colors[role], colors.border) < 3) throw Error('Progress indicator ' + seed);
      }
      for (const fill of Object.values(fills)) {
        if (wcagContrast(fill, onColor(fill)) < 4.5) throw Error('Unreadable button ' + seed);
      }
    }
    expect(styles.size).toBe(8);
    expect(harmonies.size).toBe(7);
    expect(unique.size).toBeGreaterThan(4050);
    expect(lights).toBeGreaterThan(1500);
  }, 15000);

  it('varies the traffic lights by style while retaining their meanings', () => {
    const convert = converter('oklch');
    const lights = new Set();
    for (let i = 0; i < 256; i++) {
      const { fills } = generateTheme(i);
      const green = convert(fills.start)!.h!;
      const amber = convert(fills.warning)!.h!;
      const red = convert(fills.error)!.h!;
      expect(green >= 137 && green <= 159).toBe(true);
      expect(amber >= 71 && amber <= 91).toBe(true);
      expect(red >= 17 && red <= 33).toBe(true);
      lights.add(fills.start);
    }
    expect(lights.size).toBeGreaterThan(220);
  });

  it('keeps monochrome actions in one family and does not mutate the source', () => {
    const convert = converter('oklch');
    for (let seed = 0; seed < 128; seed++) {
      const theme = generateTheme(seed);
      const mono = monochrome(theme);
      expect(mono.fills.start).toBe(theme.fills.primary);
      expect(mono.fills.error).toBe(mono.fills.primary);
      expect(mono.fills.warning).not.toBe(mono.fills.start);
      const hue = convert(mono.fills.start)!.h!;
      expect(Math.abs((convert(mono.fills.warning)!.h! - hue + 540) % 360 - 180)).toBeLessThan(6);
      expect(palette.validPalette(mono)).toBe(true);
      expect(theme.fills.start).toBe(theme.fills.success);
    }
  });

  it('preserves all JSON fills and special Rosea roles', () => {
    const modules = import.meta.glob<palette.Theme>('../../themes/*.json', { eager: true, import: 'default' });
    for (const name of ALL_THEME_NAMES) {
      const json = modules['../../themes/' + name + '.json'];
      const resolved = resolveTheme(json, [json.colors.background]);
      expect(resolved.isLight).toBe(isLightTheme(name));
      expect(resolved.fills.start).toBe(json.colors.active ?? json.colors.success);
      expect(resolved.fills.primary).toBe(json.colors.primary);
      expect(resolved.fills.tertiary).toBe(json.colors.success);
      expect(contrast(resolved.colors.textSecondary, json.colors.surface)).toBeGreaterThanOrEqual(4.5);
      expect(monochrome(resolved).fills.active).toBe(json.colors.primary);
    }
  });

  it('falls back after one failed validation without retrying', () => {
    const check = vi.spyOn(palette, 'validPalette').mockReturnValueOnce(false);
    const result = generateTheme(72);
    expect(check).toHaveBeenCalledTimes(1);
    expect(result.isLight).toBe(false);
    expect(result.style).toBe('fallback');
    expect(palette.validPalette(result)).toBe(true);
  });
});
