import { oklch } from './themeColors';
import { isDarkThemeOnlyTime, PROCEDURAL_THEME } from './themeUtils';
import { resolveTheme, validPalette } from './themePalette';
import fallback from '../themes/catppuccin-mocha.json';

// Style sets the OKLCH envelope, independently of the hue geometry.
const styles = {
  pastel:    { dark: 0.215, light: 0.955, tint: 0.035, accent: 0.85, chroma: 0.105 },
  neon:      { dark: 0.145, light: 0.965, tint: 0.045, accent: 0.78, chroma: 0.30 },
  muted:     { dark: 0.215, light: 0.930, tint: 0.018, accent: 0.71, chroma: 0.075 },
  retro:     { dark: 0.190, light: 0.930, tint: 0.055, accent: 0.73, chroma: 0.14 },
  deep:      { dark: 0.170, light: 0.935, tint: 0.075, accent: 0.67, chroma: 0.205 },
  candy:     { dark: 0.205, light: 0.955, tint: 0.060, accent: 0.78, chroma: 0.215 },
  editorial: { dark: 0.185, light: 0.970, tint: 0.006, accent: 0.69, chroma: 0.19 },
  amoled:    { dark: 0.035, light: 0,     tint: 0.012, accent: 0.77, chroma: 0.22 },
};

// Angles for background, primary, secondary and tertiary.
const harmonies = {
  complementary: [0, 180, 0, 165],
  split: [0, 150, 210, 0],
  triadic: [0, 120, 240, 0],
  tetradic: [0, 180, 70, 250],
  analogous: [0, 30, -30, 0],
  accentedAnalogous: [0, 180, -30, 30],
  monochromatic: [0, 0, 0, 0],
};

const styleNames = Object.keys(styles) as (keyof typeof styles)[];
const harmonyNames = Object.keys(harmonies) as (keyof typeof harmonies)[];

// The low bit records the daylight choice. Replaying a seed never reads a clock.
export function newThemeSeed(date = new Date()) {
  const seed = crypto.getRandomValues(new Uint32Array(1))[0];
  return isDarkThemeOnlyTime(date) ? (seed & ~1) >>> 0 : seed;
}

function buildPalette(seed: number) {
  // Mulberry32, with an independent stream for each pair of light/dark seeds.
  let state = seed >>> 1;
  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let n = Math.imul(state ^ (state >>> 15), state | 1);
    n ^= n + Math.imul(n ^ (n >>> 7), n | 61);
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
  };
  const vary = (range: number) => range * (2 * random() - 1);
  const style = styleNames[Math.floor(random() * styleNames.length)];
  const harmony = harmonyNames[Math.floor(random() * harmonyNames.length)];
  const profile = styles[style];
  const isLight = !!(seed & 1) && style !== 'amoled';
  const baseHue = 360 * random();
  const direction = random() < 0.5 ? 1 : -1;
  const [bg, main, second, third] = harmonies[harmony].map(angle =>
    baseHue + direction * angle + (harmony === 'monochromatic' ? 0 : vary(8)));
  const base = (isLight ? profile.light : profile.dark) + vary(0.012);
  const tint = profile.tint * (1 + vary(0.22)) * (isLight ? 0.68 : 1);
  const step = isLight ? -0.035 : style === 'amoled' ? 0.065 : 0.045;
  const surface = (offset: number, hue = bg, scale = 1) =>
    oklch(base + step * offset, tint * scale, hue);
  const stops = [surface(0), surface(2.1, bg + 42, 1.65), surface(0.32, second, 1.45),
    surface(2.35, bg - 55, 1.8), surface(-0.2)];
  const strength = profile.chroma * (1 + vary(0.13));
  const level = profile.accent + vary(0.035);
  const accent = (hue: number, scale = 1, delta = 0) =>
    oklch((isLight ? level - 0.15 : level) + delta, strength * scale, hue);
  const primary = accent(main);
  const secondary = accent(second, 0.70, -0.08);
  const tertiary = accent(third, 0.90, 0.065);
  const colors = {
    background: stops[0], surface: surface(1), surfaceRaised: surface(1.8, bg, 0.8),
    hover: surface(2, bg, 0.8), accentMuted: surface(1.8, main, 1.2),
    border: surface(3.3, bg, 0.75),
    text: oklch(isLight ? 0.21 : 0.975, 0.012, bg),
    textSecondary: oklch(isLight ? 0.41 : 0.80, 0.032, bg),
    primary, secondary, tertiary, focus: tertiary,
    success: accent(148 + vary(9), 0.86, 0.015),
    warning: accent(81 + vary(8), 0.94, 0.09),
    error: accent(25 + vary(6), 1.02, -0.025),
  };
  return { ...resolveTheme({ name: PROCEDURAL_THEME, isLight, colors }, stops), seed, style, harmony };
}

export function generateTheme(seed: number) {
  const palette = buildPalette(seed >>> 0);
  // One bounded pass. Fail closed to a readable dark palette on invalid output.
  if (validPalette(palette)) return palette;
  return { ...resolveTheme({ ...fallback, name: PROCEDURAL_THEME, isLight: false },
    [fallback.colors.background, fallback.colors.surface]), seed, style: 'fallback', harmony: 'fallback' };
}
