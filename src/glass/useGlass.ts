import { useTheme } from '../contexts/ThemeContext';
import { useLayoutEffect, useMemo } from 'react';
import { mountMain } from './webgl/main';
import { shutdownMain } from './webgl/renderer';
import { finish } from './config';

export function useGlass(eco: boolean, animate: boolean, main: boolean) {
  const { theme, themeName, modifiedTheme, glassBlur, glassOpacity, backgroundImagePath, useImageBackground } = useTheme();
  const scene = useMemo(() => main ? {
    theme, themeName, modifiedTheme, glassBlur, glassOpacity, backgroundImagePath, useImageBackground,
  } : null, [main, theme, themeName, modifiedTheme, glassBlur, glassOpacity, backgroundImagePath, useImageBackground]);
  // Screen changes only detach the view. ECO and unmount release the worker too.
  useLayoutEffect(() => () => shutdownMain(), [eco]);
  useLayoutEffect(() => {
    if (eco) return;
    const body = document.body;
    if (!window.matchMedia) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    const transparent = window.matchMedia('(prefers-reduced-transparency: reduce)');
    let dispose: (() => void) | undefined;
    let version = 0;
    let timer = 0;
    function start() {
      const current = ++version;
      dispose?.();
      clearTimeout(timer);
      if (transparent.matches) shutdownMain();
      const motion = animate && !reduced.matches && !transparent.matches;
      body.toggleAttribute('data-flow', motion);
      body.toggleAttribute('data-glass', !transparent.matches);
      body.toggleAttribute('data-main-gl', !!scene && !transparent.matches);
      if (scene) {
        if (!transparent.matches) {
          // Read the theme after layout effects, without another network round trip.
          queueMicrotask(() => {
            if (current !== version) return;
            try { dispose = mountMain(scene, motion); }
            catch (error) { console.warn('Using lightweight main screen', error); }
          });
        }
        return;
      }
      // WebKit can parse url() without compositing SVG backdrop filters.
      if (transparent.matches || !window.CSS?.supports('backdrop-filter', 'url(#lens)') ||
          !/Chrom(e|ium)\//.test(navigator.userAgent) || !window.ResizeObserver ||
          !window.SVGFEDisplacementMapElement) return;
      timer = window.setTimeout(() => {
        void import('./runtime').then(({ mountGlass }) => {
          if (current === version) dispose = mountGlass(motion);
        }).catch(error => console.warn('Using lightweight glass', error));
      }, 50);
    }
    body.style.setProperty('--glass-tint', finish.tint);
    body.style.setProperty('--neutral-tint', finish.neutral);
    body.style.setProperty('--panel-tint', finish.panelTint);
    reduced.addEventListener('change', start);
    transparent.addEventListener('change', start);
    start();
    return () => {
      version++;
      clearTimeout(timer);
      dispose?.();
      reduced.removeEventListener('change', start);
      transparent.removeEventListener('change', start);
      delete body.dataset.mainGl;
      delete body.dataset.flow;
      delete body.dataset.glass;
    };
  }, [eco, animate, scene]);
}
