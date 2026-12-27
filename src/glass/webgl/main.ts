import { webgl, type Material } from '../config';
import type { Lens } from './GLEngine';
import { LensInteraction } from './interaction';
import type { Scene, Background } from './scene';
import { loadPhoto } from './photo';
import { getRenderer, shutdownMain } from './renderer';
import { channels } from '../../utils/themeColors';

const panels = '.controls,.empty-state,.queue-item,.trim-control,.gpu-fallback-notice,.empty-state-url-row,.queue-url-row,.recent-video-card';
const fields = 'select,textarea,input:not([type=hidden],[type=file],[type=range],[type=checkbox],[type=radio]),.trim-slider-duration';
const selector = [panels,fields,'button,.drag-handle-btn'].join(',');

export function mountMain(scene: Scene, motion: boolean) {
  const body = document.body;
  const renderer = getRenderer();
  const { canvas } = renderer;
  document.querySelector('.app-background')!.after(canvas);
  let resizeTimer = 0, pendingScan = false;
  let idleTimer = 0;
  let frame = 0, stopped = false, dirty = true, textureDirty = true;
  let transitionUntil = 0;
  const wantsPhoto = scene.useImageBackground && !!scene.backgroundImagePath;
  let photo: ImageBitmap | undefined;
  let loading = false, waiting = false;
  function resume() {
    if (waiting) schedule();
  }
  function reveal(inks?: string[]) {
    // The renderer allows only one frame in flight. Indices still refer to
    // exactly the layout which produced these foreground choices.
    if (stopped) return;
    if (inks) indices.forEach((index, el) => {
      const ink = inks[index-1];
      if (ink) {
        if (el.dataset.photoInk !== ink) el.dataset.photoInk = ink;
      } else if (el.dataset.photoInk) delete el.dataset.photoInk;
    });
    if (visible.size && !body.hasAttribute('data-gl-ready')) body.setAttribute('data-gl-ready','');
  }
  renderer.resume = resume;
  renderer.onFailure = destroy;
  // Instance zero draws the scene. Keep the order in sync with uploadShapes.
  const indices = new Map<HTMLElement, number>();
  const interaction = new LensInteraction();
  let dpr = devicePixelRatio;
  const start = performance.now();
  const speed = parseFloat(document.documentElement.style.getPropertyValue('--flow-time')) || 40;
  const elements = new Set<HTMLElement>();
  const visible = new Set<HTMLElement>();
  const events = new AbortController();
  const options = {signal:events.signal, capture:true, passive:true};
  const paused = () => document.hidden || body.classList.contains('app-paused');
  function schedule() {
    clearTimeout(idleTimer);
    if (!stopped && !frame && !paused()) frame = requestAnimationFrame(draw);
  }
  function invalidate() {
    dirty = true;
    schedule();
  }
  function transition(event?: Event) {
    if (event) {
      const target = event.target;
      if (!(target instanceof HTMLElement) || !target.closest('.main-window')) return;
      if (!elements.has(target) && !target.matches('.main-window,.header,.header-group,.content,.recent-videos')) return;
      if (event instanceof TransitionEvent &&
          !['transform','height','width','padding-top','opacity'].includes(event.propertyName)) return;
    }
    if (motion) transitionUntil = performance.now() + 480;
    invalidate();
  }
  function resize() {
    textureDirty = true;
    invalidate();
  }
  const sizes = new ResizeObserver(invalidate);
  const visibility = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const el = entry.target as HTMLElement;
      if (entry.isIntersecting && elements.has(el)) visible.add(el);
      else visible.delete(el);
    }
    invalidate();
  });
  function scan() {
    pendingScan = false;
    for (const el of elements) {
      if (el.isConnected) continue;
      delete el.dataset.photoInk;
      elements.delete(el);
      visible.delete(el);
      sizes.unobserve(el);
      visibility.unobserve(el);
    }
    document.querySelectorAll<HTMLElement>('.main-window :is(' + selector + ')').forEach(el => {
      // Dialogs and statistics are separate layers and keep their own DOM surfaces.
      if (elements.has(el) || el.closest('.stats-overlay,.preset-dialog-overlay,.technical-details-card')) return;
      const kind: Material = el.matches('.dynamic-island') ? 'island' : el.matches(fields) ? 'field' :
        el.matches(panels) ? 'panel' : 'button';
      el.dataset.material = kind;
      elements.add(el);
      // Include new controls immediately, before the first observer delivery.
      visible.add(el);
      visibility.observe(el);
      sizes.observe(el);
    });
  }
  function layout() {
    const shapes: Lens[] = [];
    const queue = document.querySelector('.queue-list')?.getBoundingClientRect();
    const screen = [0,0,innerWidth,innerHeight];
    indices.clear();
    // DOM order keeps child lenses above their parent panel.
    let island: HTMLElement | undefined;
    for (const el of elements) {
      if (!visible.has(el)) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || r.bottom < 0 || r.top > innerHeight) continue;
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden') continue;
      const group = el.closest('.header-group');
      const opacity = Number(style.opacity) * (group ? Number(getComputedStyle(group).opacity) : 1);
      if (opacity < .005) continue;
      const kind = el.dataset.material as Material;
      const pigment = style.getPropertyValue('--pigment').trim();
      const color = /^#[a-f\d]{6}$/i.test(pigment) ? pigment : scene.theme.fills.primary;
      if (kind === 'island') island = el;
      else indices.set(el,indices.size+1);
      const lens: Lens = {
        x:r.left+r.width/2, y:r.top+r.height/2, w:r.width, h:r.height,
        radius:parseFloat(style.borderTopLeftRadius) || 0, kind, opacity,
        rgb:channels(color).map(c => c/255),
        alpha:scene.modifiedTheme ? 0 : webgl.surfaces[kind].tint,
        clip:queue && el.closest('.queue-list') ? [queue.left,queue.top,queue.right,queue.bottom] : screen,
      };
      if (wantsPhoto) lens.autoInk = kind !== 'panel' ||
        el.matches('.empty-state,.gpu-fallback-notice,.controls,.empty-state-url-row,.queue-url-row');
      if (wantsPhoto && el.matches('.empty-state')) {
        // Only the invitation needs backing, not the entire drop target.
        const icon = el.querySelector('.empty-state-icon')?.getBoundingClientRect();
        const title = el.querySelector('.empty-state-title')?.getBoundingClientRect();
        const hint = el.querySelector('.empty-state-subtitle')?.getBoundingClientRect();
        const divider = el.querySelector('.empty-state-divider')?.getBoundingClientRect();
        if (icon && title && hint && divider) {
          lens.caption = {
            x: lens.x, y: (icon.top + divider.bottom)/2,
            w: Math.max(title.width, hint.width, icon.width), h: divider.bottom - icon.top,
          };
        }
      }
      shapes.push(lens);
    }
    // The floating header is earlier than the content in the DOM.
    shapes.sort((a,b) => Number(a.kind === 'island') - Number(b.kind === 'island'));
    if (island) indices.set(island,shapes.length);
    return shapes;
  }

  function draw(now: number) {
    frame = 0;
    if (stopped || paused() || loading) return;
    // At most one in-flight frame. If the GPU is busy, measure fresh DOM
    // geometry on the next opportunity instead of queueing stale snapshots.
    waiting = renderer.busy;
    if (waiting) return;
    try {
      if (pendingScan) scan();
      if (!elements.size) return;
      let background: Background | undefined;
      if (textureDirty || dpr !== devicePixelRatio) {
        dpr = devicePixelRatio;
        const origin = parseFloat(document.documentElement.style.getPropertyValue('--flow-origin')) / 100;
        const options = {scene, width:innerWidth, height:innerHeight, dpr, origin};
        // Changing theme or returning from settings does not change the photo.
        const key = JSON.stringify(wantsPhoto
          ? [scene.backgroundImagePath, scene.glassBlur, scene.glassOpacity, innerWidth, innerHeight, dpr]
          : options);
        if (renderer.backgroundKey !== key) {
          if (wantsPhoto && !photo) {
            loading = true;
            void loadPhoto(scene.backgroundImagePath).then(image => {
              if (stopped) return image.close();
              photo = image;
              loading = false;
              resize();
            }).catch(error => {
              if (!stopped) { console.warn('Keeping CSS background',error); destroy(); }
            });
            return;
          }
          background = {...options, image:photo};
          photo = undefined;
          renderer.backgroundKey = key;
        }
        textureDirty = false;
        dirty = true;
      }
      const shapes = dirty ? layout() : undefined;
      dirty = now < transitionUntil;
      const moving = motion && !wantsPhoto && scene.themeName === 'procedural';
      const span = moving ? webgl.gradientOverscan : 0;
      const phase = (now-start)/1000/speed*Math.PI;
      const pointer = interaction.sample(now, indices);
      renderer.draw({background, shapes, light:scene.theme.isLight, uniforms:[
        1-span, span*(.5+.5*Math.sin(phase)), span*(.5+.5*Math.cos(phase)),
        pointer,
      ]}, reveal);
      // The slow background drift needs much less work than input. Events
      // always bypass this timer and request the next display opportunity.
      if (dirty || interaction.moving) schedule();
      else if (moving) idleTimer = window.setTimeout(schedule,webgl.idleFlowMs);
    } catch (error) {
      console.warn('Main glass fallback',error);
      destroy();
      shutdownMain();
    }
  }

  const mutations = new MutationObserver(records => {
    if (records.some(r => r.type === 'attributes' && r.target instanceof Element &&
      r.target.matches('.header,.dynamic-island,.header-group'))) transition();
    if (!pendingScan) pendingScan = records.some(r => r.type === 'childList' &&
      [...r.addedNodes,...r.removedNodes].some(n => n instanceof HTMLElement));
    invalidate();
  });
  mutations.observe(document.querySelector('.app-root')!, {subtree:true, childList:true,
    attributes:true, attributeFilter:['class','disabled','aria-pressed']});
  const focus = new MutationObserver(invalidate);
  focus.observe(body,{attributes:true,attributeFilter:['class']});
  // Stretch the existing scene during live resize, then bake once at final resolution.
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(resize, 90);
  },options);
  document.addEventListener('visibilitychange',invalidate,options);
  document.addEventListener('scroll',invalidate,options);
  document.addEventListener('transitionrun',transition,options);
  document.addEventListener('animationstart',transition,options);
  if (motion) {
    const buttonAt = (target: EventTarget | null) => {
      const el = target instanceof Element && target.closest<HTMLElement>('button:enabled');
      return el && elements.has(el) ? el : null;
    };
    const hover = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const el = buttonAt(e.type === 'pointerout' ? e.relatedTarget : e.target);
      if (interaction.hover(el, e.clientX, e.clientY)) schedule();
    };
    document.addEventListener('pointermove', hover, options);
    document.addEventListener('pointerover', hover, options);
    document.addEventListener('pointerout', hover, options);
    document.addEventListener('pointerdown', e => {
      const el = buttonAt(e.target);
      if (!el || e.button !== 0 || !e.isPrimary) return;
      interaction.press(el, e.clientX, e.clientY);
      schedule();
    },options);
    document.addEventListener('pointerup', e => {
      if (e.isPrimary && interaction.release(performance.now())) schedule();
    },options);
    const reset = () => { interaction.reset(); schedule(); };
    document.addEventListener('pointercancel',reset,options);
    window.addEventListener('blur',reset,{signal:events.signal});
    document.addEventListener('visibilitychange',reset,options);
  }
  scan();
  transition();
  function destroy() {
    if (stopped) return;
    stopped = true;
    clearTimeout(resizeTimer);
    clearTimeout(idleTimer);
    cancelAnimationFrame(frame);
    events.abort();
    mutations.disconnect();
    sizes.disconnect();
    visibility.disconnect();
    focus.disconnect();
    elements.forEach(el => {
      delete el.dataset.material;
      delete el.dataset.photoInk;
    });
    delete body.dataset.glReady;
    canvas.remove();
    renderer.resume = undefined;
    renderer.onFailure = undefined;
    photo?.close();
  }
  return destroy;
}
