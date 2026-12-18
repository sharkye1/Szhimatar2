import React, { createContext, useContext, useEffect, useLayoutEffect, useMemo, ReactNode } from 'react';
import { convertFileSrc } from '@tauri-apps/api/tauri';
import { useSettings } from './SettingsContext';
import { getRandomThemeName, PROCEDURAL_THEME, ROSEA_THEME_NAME } from '../utils/themeUtils';
export { isLightTheme, getRandomThemeName } from '../utils/themeUtils';
import lightTheme from '../themes/light.json';
import darkRedTheme from '../themes/dark-red.json';
import blueOceanTheme from '../themes/blue-ocean.json';
import darkBlueTheme from '../themes/dark-blue.json';
import darkOrangeTheme from '../themes/dark-orange.json';
import darkGreenTheme from '../themes/dark-green.json';
import purplePinkTheme from '../themes/purple-pink.json';
import darkGrayTheme from '../themes/dark-gray.json';
import pinkTheme from '../themes/pink.json';
import sunnyYellowTheme from '../themes/sunny-yellow.json';
import mintGlassTheme from '../themes/mint-glass.json';
import paperSepiaTheme from '../themes/paper-sepia.json';
import nordSoftTheme from '../themes/nord-soft.json';
import graphiteLightTheme from '../themes/graphite-light.json';
import amoledNightTheme from '../themes/amoled-night.json';
import catppuccinMochaTheme from '../themes/catppuccin-mocha.json';
import everforestTheme from '../themes/everforest.json';
import tokyoNightTheme from '../themes/tokyo-night.json';
import warmAmberTheme from '../themes/warm-amber.json';
import roseaTheme from '../themes/rosea.json';

import { accents, imageScrim, resolveTheme, type Theme, type ResolvedTheme } from '../utils/themePalette';
import { channels, onColor } from '../utils/themeColors';
import { generateTheme, newThemeSeed } from '../utils/proceduralTheme';
export type { Theme } from '../utils/themePalette';

interface ThemeContextType {
  theme: ResolvedTheme;
  regenerate: (seed?: number) => void;
  themeName: string;
  modifiedTheme: boolean;
  randomTheme: boolean;
  setTheme: (name: string) => void;
  setModifiedTheme: (value: boolean) => void;
  setRandomTheme: (value: boolean) => void;
  useImageBackground: boolean;
  backgroundImagePath: string;
  glassOpacity: number;
  glassBlur: number;
  setUseImageBackground: (value: boolean) => void;
  setBackgroundImagePath: (path: string) => void;
  setGlassOpacity: (value: number) => void;
  setGlassBlur: (value: number) => void;
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

const themes: Record<string, Theme> = {
  light: lightTheme,
  'dark-red': darkRedTheme,
  'blue-ocean': blueOceanTheme,
  'dark-blue': darkBlueTheme,
  'dark-orange': darkOrangeTheme,
  'dark-green': darkGreenTheme,
  'purple-pink': purplePinkTheme,
  'dark-gray': darkGrayTheme,
  'pink': pinkTheme,
  'sunny-yellow': sunnyYellowTheme,
  'mint-glass': mintGlassTheme,
  'paper-sepia': paperSepiaTheme,
  'nord-soft': nordSoftTheme,
  'graphite-light': graphiteLightTheme,
  'amoled-night': amoledNightTheme,
  'catppuccin-mocha': catppuccinMochaTheme,
  'everforest': everforestTheme,
  'tokyo-night': tokyoNightTheme,
  'warm-amber': warmAmberTheme,
  [ROSEA_THEME_NAME]: roseaTheme,
};

// Background images mapping for themes (animated gradients)
const themeBackgrounds: Record<string, string> = {
  'light': 'linear-gradient(-45deg, #e8f4f8, #d1e8e2, #c8e6c9, #b2dfdb, #e3f2fd)',
  'dark-red': 'linear-gradient(-45deg, #1a0a0a, #2d1515, #3d1a1a, #2d1010, #1a0505)',
  'blue-ocean': 'linear-gradient(-45deg, #e3f2fd, #d6ebfb, #cce5f7, #e1f3fc, #d4eaf8)',
  'dark-blue': 'linear-gradient(-45deg, #0d1b2a, #1b3a4b, #0f2840, #1a4560, #0a1520)',
  'dark-orange': 'linear-gradient(-45deg, #1a1008, #2d1f0a, #3d2a0f, #2d1a05, #1a0f05)',
  'dark-green': 'linear-gradient(-45deg, #0a1a0a, #152d15, #0d3d0d, #1a4d1a, #051a05)',
  'purple-pink': 'linear-gradient(-45deg, #1a0a1a, #2d152d, #3d1a3d, #2d1040, #1a051a)',
  'dark-gray': 'linear-gradient(-45deg, #151515, #252525, #1a1a1a, #2a2a2a, #101010)',
  'pink': 'linear-gradient(-45deg, #fff0f5, #ffe4ec, #fce8f0, #ffedf4, #ffe6ef)',
  'sunny-yellow': 'linear-gradient(-45deg, #fff8d1, #ffefb5, #ffe694, #fff3bf, #ffe082)',
  'mint-glass': 'linear-gradient(-45deg, #e8fff7, #d9f7ee, #cff3ea, #dcfbf2, #c8efe2)',
  'paper-sepia': 'linear-gradient(-45deg, #f8f1e1, #efe5cc, #f5ebd6, #e9dcc0, #f3e8d0)',
  'nord-soft': 'linear-gradient(-45deg, #2b313c, #323a47, #2f3644, #3a4354, #252b35)',
  'graphite-light': 'linear-gradient(-45deg, #f1f3f6, #e9edf2, #f5f6f8, #e3e7ed, #eef1f5)',
  'amoled-night': 'linear-gradient(-45deg, #050505, #0b0b0b, #121212, #090909, #020202)',
  'catppuccin-mocha': 'linear-gradient(-45deg, #181825, #1e1e2e, #28243d, #1f1d2e, #14141f)',
  'everforest': 'linear-gradient(-45deg, #1a2124, #232a2e, #2d383b, #222e2b, #192022)',
  'tokyo-night': 'linear-gradient(-45deg, #13141f, #1a1b26, #22273e, #1c1d30, #11121c)',
  'warm-amber': 'linear-gradient(-45deg, #1a1715, #24201e, #2e2824, #28211d, #171412)',
  [ROSEA_THEME_NAME]: 'linear-gradient(180deg, #3a0d20 0%, #240814 54%, #1a060f 100%)',
};

const canLoadImage = (url: string): Promise<boolean> => {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(true);
    img.onerror = () => resolve(false);
    img.src = url;
  });
};

const resolveBackgroundImageUrl = async (filePath: string): Promise<string | null> => {
  const normalizedPath = filePath.replace(/\\/g, '/');

  const candidates = [
    convertFileSrc(filePath),
    convertFileSrc(normalizedPath),
    encodeURI(convertFileSrc(normalizedPath)),
  ];

  for (const url of candidates) {
    try {
      const ok = await canLoadImage(url);
      if (ok) {
        return url;
      }
    } catch {
      // Continue trying fallback URLs
    }
  }

  return null;
};

export const ThemeProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const { settings, updateSettings } = useSettings();

  const themeName = settings.theme || 'light';
  const preset = themes[themeName] ?? themes.light;
  const gradient = themeBackgrounds[themeName] ?? themeBackgrounds.light;
  const baseTheme = useMemo(() => settings.sessionTheme ??
    resolveTheme(preset, gradient.match(/#[a-f0-9]{6}/gi) ?? []),
    [settings.sessionTheme, preset, gradient]);
  const modifiedTheme = settings.modifiedTheme;
  const randomTheme = !!settings.randomTheme;
  const useImageBackground = settings.use_background_image;
  const backgroundImagePath = settings.background_image_path;
  const glassOpacity = settings.glassOpacity;
  const glassBlur = settings.glassBlur;

  // Keep the legacy serialized preference, but never recolor semantic roles.
  const seed = settings.sessionTheme?.seed ?? 0;

  useLayoutEffect(() => {
    const root = document.documentElement;
    if (themeName === ROSEA_THEME_NAME) {
      root.dataset.rosea = 'color';
    } else {
      delete root.dataset.rosea;
    }
    const { colors, fills, isLight } = baseTheme;
    root.dataset.theme = isLight ? 'light' : 'dark';
    root.style.colorScheme = root.dataset.theme;
    root.toggleAttribute('data-procedural', themeName === PROCEDURAL_THEME);
    root.toggleAttribute('data-clear-glass', modifiedTheme);
    for (const [key, value] of Object.entries(colors)) {
      root.style.setProperty(`--color-${key}`, value);
    }
    for (const role of [...accents, 'start', 'border'] as const) {
      root.style.setProperty(`--fill-${role}`, fills[role]);
      root.style.setProperty(`--color-on-${role}`, onColor(fills[role]));
    }

    root.style.setProperty('--theme-bg-rgb', channels(colors.background).join(', '));
    root.style.setProperty('--primary-rgb', channels(fills.primary).join(', '));
    root.style.setProperty('--secondary-rgb', channels(fills.secondary).join(', '));
    root.style.setProperty('--surface-rgb', channels(colors.surface).join(', '));
    root.style.setProperty('--theme-gradient', themeName === PROCEDURAL_THEME
      ? `linear-gradient(-45deg, ${baseTheme.stops.join(', ')})` : gradient);
    root.style.setProperty('--flow-origin', (12 + seed % 58) + '%');
    root.style.setProperty('--flow-time', (32 + seed % 17) + 's');
    root.style.setProperty('--image-scrim', String(isLight ? imageScrim.light : imageScrim.dark));
    root.style.setProperty('--bg-brightness', isLight ? '1.0' : '0.7');
    root.style.setProperty('--bg-overlay-opacity', isLight ? '0.3' : '0.4');

    // UI Glass variables
    root.style.setProperty('--glass-opacity', isLight ? '0.25' : '0.15');
    root.style.setProperty('--glass-border-color', isLight ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.1)');
    root.style.setProperty('--glass-opacity-light', isLight ? '0.15' : '0.08');
  }, [baseTheme, seed, gradient, themeName, modifiedTheme]);

  useLayoutEffect(() => {
    const root = document.documentElement;
    const isEcoMode = !!settings.ecoMode;
    const effectiveGlassBlur = isEcoMode ? 0 : glassBlur;
    root.style.setProperty('--glass-blur', isEcoMode ? '0px' : '12px');
    root.style.setProperty('--glass-blur-light', isEcoMode ? '0px' : '8px');

    // Background Image variables based on user sliders
    const imgBrightness = Math.max(0, 100 - glassOpacity);
    root.style.setProperty('--bg-image-brightness', `${imgBrightness}%`);
    root.style.setProperty('--bg-image-blur', `${effectiveGlassBlur}px`);
    const scale = 1 + (effectiveGlassBlur * 0.003);
    root.style.setProperty('--bg-image-scale', `${scale}`);
  }, [glassOpacity, glassBlur, settings.ecoMode]);

  useEffect(() => {
    const background = document.querySelector<HTMLElement>('.app-background');
    if (!background || !useImageBackground || !backgroundImagePath) return;
    let cancelled = false;
    void resolveBackgroundImageUrl(backgroundImagePath).then(url => {
      if (cancelled || !url) return;
      background.style.backgroundImage = `url("${url}")`;
      background.classList.add('has-image-background');
    }).catch(error => console.warn('[ThemeContext] Background image failed to load:', error));

    return () => {
      cancelled = true;
      background.classList.remove('has-image-background');
      background.style.backgroundImage = '';
    };
  }, [useImageBackground, backgroundImagePath]);

  const regenerate = (seed = newThemeSeed()) => {
    updateSettings({ theme: PROCEDURAL_THEME, randomTheme: false, sessionTheme: generateTheme(seed) }, true);
  };

  const setTheme = (name: string) => {
    if (name === PROCEDURAL_THEME) regenerate();
    else if (themes[name]) updateSettings({ theme: name, randomTheme: false, sessionTheme: undefined }, true);
  };

  const setModifiedTheme = (value: boolean) => {
    updateSettings({ modifiedTheme: value }, true);
  };

  const setRandomTheme = (value: boolean) => {
    if (value) {
      const nextTheme = getRandomThemeName(themeName);
      updateSettings({ randomTheme: true, theme: nextTheme, sessionTheme: undefined }, true);
    } else {
      updateSettings({ randomTheme: false }, true);
    }
  };

  const setUseImageBackground = (value: boolean) => {
    updateSettings({ use_background_image: value }, true);
  };

  const setBackgroundImagePath = (path: string) => {
    updateSettings({ background_image_path: path }, true);
  };

  const setGlassOpacity = (value: number) => {
    updateSettings({ glassOpacity: value });
  };

  const setGlassBlur = (value: number) => {
    updateSettings({ glassBlur: value });
  };

  return (
    <ThemeContext.Provider
      value={{
        theme: baseTheme,
        themeName,
        modifiedTheme,
        randomTheme,
        setTheme,
        regenerate,
        setModifiedTheme,
        setRandomTheme,
        useImageBackground,
        backgroundImagePath,
        setUseImageBackground,
        setBackgroundImagePath,
        glassOpacity,
        setGlassOpacity,
        glassBlur,
        setGlassBlur,
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
};

export const useTheme = () => {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used within ThemeProvider');
  }
  return context;
};

export default ThemeContext;
