import { useLayoutEffect } from 'react';
import { finish } from './config';

export function useGlass(eco: boolean, animate: boolean) {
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
      const motion = animate && !reduced.matches && !transparent.matches;
      body.toggleAttribute('data-flow', motion);
      body.toggleAttribute('data-glass', !transparent.matches);
      // WebKit can parse url() without compositing SVG backdrop filters.
      if (transparent.matches || !window.CSS?.supports('backdrop-filter', 'url(#lens)') ||
          !/Chrom(e|ium)\//.test(navigator.userAgent) || !window.ResizeObserver ||
          !window.IntersectionObserver || !window.SVGFEDisplacementMapElement) return;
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
      delete body.dataset.flow;
      delete body.dataset.glass;
    };
  }, [eco, animate]);
}
