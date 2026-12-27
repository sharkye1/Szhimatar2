import { createFilter } from './optics';
import { svgBudget, finish, type Material } from './config';

const buttons = 'button,[role="button"],[role="switch"]';
const fields = 'select,textarea,input:not([type=hidden],[type=file],[type=range],[type=color],[type=radio],[type=checkbox]),.trim-slider-duration';
const panels = '.gpu-fallback-notice,.ffmpeg-manager,.drag-handle-btn,.controls,.settings-header,.glass-card,.empty-state,.queue-item,.trim-control,.preview-panel,.stat-card,.recent-video-card,.technical-details-card,.stats-modal,.preset-dialog,.confirm-dialog,.preset-notification,.drag-drop-card,.download-queue-card,.trim-frame-preview';
const sliders = 'input[type=range]:not(.preview-divider-input)';
const selector = [buttons, fields, sliders].join(',');
const ns = 'http://www.w3.org/2000/svg';

export function mountGlass(motion: boolean) {
  const body = document.body;
  const svg = document.createElementNS(ns, 'svg');
  const defs = svg.appendChild(document.createElementNS(ns, 'defs'));
  svg.setAttribute('aria-hidden', 'true');
  svg.style.cssText = 'position:fixed;width:0;height:0;pointer-events:none';
  body.append(svg);
  const filters = new Map<string, Element>();
  const events = new AbortController();
  const options = { signal: events.signal, passive: true, capture: true };
  const paused = () => document.hidden || body.classList.contains('app-paused');
  let seq = 0, timer = 0, scrolling = false;
  let active: HTMLElement | null = null;
  let hover: HTMLElement | null = null;

  // Scrolling must not trigger map creation or filtering on newly visible rows.
  // Retain a small LRU of detached definitions so a return visit is cheap.
  const resize = new ResizeObserver(() => schedule());
  function release() {
    if (!active) return;
    resize.unobserve(active);
    active.style.removeProperty('--lens');
    active.style.removeProperty('--thumb-lens');
    active = null;
    defs.replaceChildren();
  }
  function apply() {
    if (paused() || scrolling) return;
    const focused = document.activeElement;
    const el = hover?.isConnected ? hover :
      focused instanceof HTMLElement && focused.matches(selector) && focused.matches(':focus-visible')
        ? focused : document.querySelector<HTMLElement>('.settings-header .back-button');
    if (!el || !el.closest('.settings-window') || el.matches(':disabled')) return release();
    const thumb = el.matches(sliders);
    const w = thumb ? 16 : el.offsetWidth, h = thumb ? 16 : el.offsetHeight;
    if (w < 2 || h < 2) return release();
    const radius = thumb ? 8 : Math.min(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0, w/2, h/2);
    const kind: Material = el.matches(fields) ? 'field' : 'button';
    const key = [kind,w,h,radius].join('/');
    let node = filters.get(key);
    if (active === el && node && node === defs.firstChild) return;
    release();
    if (!node) {
      try {
        node = createFilter(defs, 'szh-lens-' + ++seq, kind, w, h, radius);
      } catch (error) {
        console.warn('Liquid Glass unavailable', error);
        return destroy();
      }
      if (filters.size >= svgBudget.cacheEntries) filters.delete(filters.keys().next().value!);
    } else {
      filters.delete(key);
      defs.append(node);
    }
    filters.set(key, node);
    active = el;
    resize.observe(el);
    el.style.setProperty(thumb ? '--thumb-lens' : '--lens', 'url(#' + node.id + ')');
  }
  function schedule() {
    if (scrolling || paused()) return;
    clearTimeout(timer);
    timer = window.setTimeout(apply, svgBudget.hoverMs);
  }
  function scroll() {
    scrolling = true;
    hover = null;
    clearTimeout(timer);
    release();
    timer = window.setTimeout(() => {
      scrolling = false;
      hover = document.querySelector<HTMLElement>('.settings-window :is(' + selector + '):hover');
      apply();
    }, svgBudget.settleMs);
  }
  function point(event: PointerEvent) {
    if (scrolling) return;
    const target = event.type === 'pointerout' ? event.relatedTarget : event.target;
    const next = target instanceof Element ? target.closest<HTMLElement>(selector) : null;
    if (next === hover) return;
    hover = next;
    schedule();
  }
  function focus() {
    hover = null;
    schedule();
  }

  // Keep the semantic surface styling even while no live filter is attached.
  function scan(root: Element) {
    if (root instanceof HTMLElement && root.matches(panels)) root.dataset.material = 'panel';
    root.querySelectorAll<HTMLElement>(panels).forEach(el => el.dataset.material = 'panel');
  }
  const app = document.querySelector('.app-root')!;
  const mutations = new MutationObserver(records => {
    let added = false;
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node instanceof HTMLElement) { scan(node); added = true; }
      }
    }
    if (active && !active.isConnected) release();
    if (added && !active) schedule();
  });
  const visibility = new MutationObserver(schedule);
  visibility.observe(body, {attributes:true, attributeFilter:['class']});
  mutations.observe(app, {childList:true, subtree:true});
  scan(app);
  document.addEventListener('pointerover', point, options);
  document.addEventListener('pointerout', point, options);
  document.addEventListener('focusin', focus, options);
  document.addEventListener('focusout', schedule, options);
  document.addEventListener('scroll', scroll, options);
  document.addEventListener('visibilitychange', schedule, options);
  schedule();

  // Sample the upstream damped spring once. The compositor plays it only on press.
  const keyframes = springFrames();
  const presses = new Map<HTMLElement, Animation>();
  function press(event: PointerEvent) {
    const el = event.target instanceof Element && event.target.closest<HTMLElement>(buttons);
    if (!el || el.matches(':disabled') || event.button !== 0 || paused()) return;
    if (!el.animate) return;
    const rect = el.getBoundingClientRect();
    el.style.setProperty('--touch-x', event.clientX - rect.left + 'px');
    el.style.setProperty('--touch-y', event.clientY - rect.top + 'px');
    presses.get(el)?.cancel();
    const animation = el.animate(keyframes, { duration: finish.response * 1600 });
    presses.set(el, animation);
    animation.onfinish = () => presses.delete(el);
  }
  if (motion) document.addEventListener('pointerdown', press, true);
  function destroy() {
    events.abort();
    clearTimeout(timer);
    mutations.disconnect();
    visibility.disconnect();
    resize.disconnect();
    release();
    filters.clear();
    document.removeEventListener('pointerdown', press, true);
    presses.forEach(animation => animation.cancel());
    presses.clear();
    app.querySelectorAll<HTMLElement>('[data-material]').forEach(el => delete el.dataset.material);
    svg.remove();
  }
  return destroy;
}

export function springFrames() {
  const omega = 2 * Math.PI / finish.response;
  let v = 0, velocity = 0;
  return Array.from({length: 33}, (_, index) => {
    const target = index < 6 ? 1 : 0;
    for (let i = 0; i < 4; i++) {
      const dt = finish.response / 80;
      velocity += ((target-v)*omega**2 - 2*finish.damping*omega*velocity)*dt;
      v += velocity*dt;
    }
    return { scale: String(1 - finish.press * v) };
  });
}
