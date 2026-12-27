import { asOklch, contrast, luminance, oklch, onColor, overlay, readable } from './themeColors';
import { isLightTheme, PROCEDURAL_THEME } from './themeUtils';

export interface Theme {
  name: string;
  isLight?: boolean;
  colors: {
    background: string;
    surface: string;
    primary: string;
    secondary: string;
    text: string;
    textSecondary: string;
    border: string;
    success: string;
    warning: string;
    error: string;
    hover: string;
    active?: string;
    pending?: string;
    tertiary?: string;
    surfaceRaised?: string;
    borderStrong?: string;
    accentMuted?: string;
    focus?: string;
  };
}

export const imageScrim = { light: 0.84, dark: 0.91 };
export const accents = ['primary', 'secondary', 'tertiary', 'success', 'warning', 'error', 'active', 'pending'] as const;

// Bound the visible backdrop including the global tint, radial highlight,
// cursor glow, image scrim and the translucent hover/badge layer.
function contrastSurface(colors: Theme['colors'], stops: string[], light: boolean) {
  const { background, primary, surface, hover } = colors;
  const extreme = light ? '#000000' : '#ffffff';
  const glass = stops.map(stop => overlay(overlay(stop, background, light ? 0.3 : 0.4), primary, 0.07));
  const image = overlay(background, extreme, 1 - (light ? imageScrim.light : imageScrim.dark));
  const candidates = [
    background, surface, hover, colors.surfaceRaised ?? surface, colors.accentMuted ?? surface,
    ...stops, ...glass, ...[...glass, image].map(base => overlay(base, extreme, light ? 0 : 0.06)),
  ];
  const limit = candidates.reduce((a, b) => (luminance(a) < luminance(b)) === light ? a : b);
  return overlay(limit, extreme, 0.10);
}

// Keep original solid fills (including legacy JSON palettes) independent
// of their darker/lighter counterparts used for small text and icons.
export function resolveTheme(theme: Theme, stops: string[]) {
  const light = isLightTheme(theme);
  const c = theme.colors;
  const surfaceRaised = c.surfaceRaised ?? c.hover;
  const accentMuted = c.accentMuted ?? overlay(c.surface, c.primary, 0.10);
  const limit = contrastSurface({ ...c, surfaceRaised, accentMuted }, stops, light);
  const fills = {
    primary: c.primary, secondary: c.secondary, tertiary: c.tertiary ?? c.success,
    success: c.success, warning: c.warning, error: c.error,
    active: c.active ?? c.primary, pending: c.pending ?? c.textSecondary,
    start: c.active ?? c.success, border: c.border,
  };
  const inks = { ...c, tertiary: fills.tertiary, active: fills.active, pending: fills.pending };
  for (const role of accents) inks[role] = readable(fills[role], limit);
  const colors = {
    ...inks, surfaceRaised, accentMuted,
    text: readable(c.text, limit, 7),
    textSecondary: readable(c.textSecondary, limit, 4.8),
    focus: readable(c.focus ?? c.primary, limit, 3.1),
    borderStrong: readable(c.borderStrong ?? c.border, limit, 3.1),
  };
  return { ...theme, isLight: light, colors, fills, limit, stops };
}

export type ResolvedTheme = ReturnType<typeof resolveTheme>;

export function monochrome(theme: ResolvedTheme): ResolvedTheme {
  const { colors, fills, isLight, limit } = theme;
  const { primary } = fills;
  const { l, h, c } = asOklch(primary);
  const soft = oklch(isLight ? Math.min(0.78, l + 0.15) : Math.max(0.5, l - 0.15), c * 0.55, h);
  const procedural = theme.name === PROCEDURAL_THEME;
  const mono = {
    ...fills, start: primary, success: primary, error: primary, active: primary, tertiary: primary,
    secondary: procedural ? soft : fills.secondary,
    warning: procedural ? soft : primary,
    pending: procedural ? soft : primary,
  };
  const inks = { ...colors };
  for (const role of accents) inks[role] = readable(mono[role], limit);
  return { ...theme, fills: mono, colors: inks };
}

export function validPalette({ colors, fills, limit }: ResolvedTheme) {
  return Object.values(colors).every(value => /^#[0-9a-f]{6}$/i.test(value))
    && contrast(colors.text, limit) >= 7 && contrast(colors.textSecondary, limit) >= 4.5
    && contrast(colors.borderStrong, limit) >= 3 && contrast(colors.focus, limit) >= 3
    && accents.every(role => contrast(colors[role], limit) >= 4.5
      && contrast(fills[role], onColor(fills[role])) >= 4.5);
}
