import { createFilter } from './optics';
import { finish, type Material } from './config';

const buttons = 'button,[role="button"],[role="switch"]';
const fields = 'select,textarea,input:not([type=hidden],[type=file],[type=range],[type=color],[type=radio],[type=checkbox]),.trim-slider-duration';
const panels = '.gpu-fallback-notice,.ffmpeg-manager,.drag-handle-btn,.controls,.settings-header,.glass-card,.empty-state,.queue-item,.trim-control,.preview-panel,.stat-card,.recent-video-card,.technical-details-card,.stats-modal,.preset-dialog,.confirm-dialog,.preset-notification,.drag-drop-card,.download-queue-card,.trim-frame-preview';
const sliders = 'input[type=range]:not(.preview-divider-input)';
const selector = [buttons, fields, panels, sliders].join(',');
const ns = 'http://www.w3.org/2000/svg';

export function mountGlass(motion: boolean) {
  const body = document.body;
  const svg = document.createElementNS(ns, 'svg');
  const defs = svg.appendChild(document.createElementNS(ns, 'defs'));
  svg.setAttribute('aria-hidden', 'true');
  svg.style.cssText = 'position:fixed;width:0;height:0;pointer-events:none';
  body.append(svg);
  const filters = new Map<string, { node: Element; refs: number }>();
  const tracked = new Map<HTMLElement, string>();
  const queue = new Set<HTMLElement>();
  const visible = new Set<HTMLElement>();
  let seq = 0, frame = 0, slow = 0, previous = 0;
  let stopped = false;
  const paused = () => document.hidden || body.classList.contains('app-paused');
  const release = (el: HTMLElement) => {
    const key = tracked.get(el);
    if (!key) return;
    const entry = filters.get(key)!;
    if (!--entry.refs) {
      entry.node.remove();
      filters.delete(key);
    }
    tracked.set(el, '');
    el.style.removeProperty('--lens');
    el.style.removeProperty('--thumb-lens');
  };
  function apply(el: HTMLElement) {
    const thumb = el.matches(sliders);
    const size = el.matches('.trim-range') ? 14 : 16;
    const w = thumb ? size : el.offsetWidth, h = thumb ? size : el.offsetHeight;
    if (el.closest('.header-group.is-hidden')) return hide(el);
    if (w < 2 || h < 2) return;
    const radius = thumb ? size / 2 : Math.min(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0, w/2, h/2);
    const kind: Material = thumb ? 'button' : el.dataset.material as Material;
    const key = [kind,w,h,radius].join('/');
    if (tracked.get(el) === key) return;
    release(el);
    let entry = filters.get(key);
    if (!entry) {
      const node = createFilter(defs, 'szh-lens-' + ++seq, kind, w, h, radius);
      entry = { node, refs: 0 };
      filters.set(key, entry);
    }
    entry.refs++;
    tracked.set(el, key);
    el.style.setProperty(thumb ? '--thumb-lens' : '--lens', 'url(#' + entry.node.id + ')');
  }
  function schedule() {
    if (!frame && !stopped && !paused() && queue.size) frame = requestAnimationFrame(flush);
  }
  function flush(now: number) {
    frame = 0;
    if (paused() || stopped) return;
    slow = previous && now - previous > 85 ? slow + 1 : 0;
    if (slow >= 10) return destroy();
    const start = performance.now();
    try {
      for (const el of queue) {
        queue.delete(el);
        apply(el);
        if (performance.now() - start > 5) break;
      }
    } catch (error) {
      console.warn('Liquid Glass unavailable', error);
      return destroy();
    }
    previous = queue.size ? now : 0;
    schedule();
  }
  const timers = new Map<HTMLElement, number>();
  const resize = new ResizeObserver(entries => {
    for (const {target} of entries) {
      const el = target as HTMLElement;
      if (!visible.has(el) || !tracked.get(el)) continue;
      clearTimeout(timers.get(el));
      timers.set(el, window.setTimeout(() => {
        timers.delete(el);
        queue.add(el);
        schedule();
      }, 65));
    }
  });
  function hide(el: HTMLElement) {
    visible.delete(el);
    queue.delete(el);
    clearTimeout(timers.get(el));
    timers.delete(el);
    resize.unobserve(el);
    release(el);
  }
  const intersection = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const el = entry.target as HTMLElement;
      if (stopped || !tracked.has(el)) continue;
      if (!entry.isIntersecting) hide(el);
      else {
        visible.add(el);
        resize.observe(el);
        queue.add(el);
      }
    }
    schedule();
  });
  function scan(root: Element) {
    const add = (el: HTMLElement) => {
      if (tracked.has(el) || !el.isConnected) return;
      if (!el.matches(sliders)) {
        el.dataset.material = el.matches('.dynamic-island') ? 'island' :
          el.matches(fields) ? 'field' : el.matches(panels) ? 'panel' : 'button';
      }
      tracked.set(el, '');
      intersection.observe(el);
    };
    if (root instanceof HTMLElement && root.matches(selector)) add(root);
    root.querySelectorAll<HTMLElement>(selector).forEach(add);
  }
  function forget(el: HTMLElement) {
    hide(el);
    intersection.unobserve(el);
    tracked.delete(el);
    delete el.dataset.material;
    el.style.removeProperty('--touch-x');
    el.style.removeProperty('--touch-y');
  }
  const mutations = new MutationObserver(records => {
    let removed = false;
    for (const record of records) {
      if (svg.contains(record.target)) continue;
      if (record.type === 'attributes' && record.target instanceof HTMLElement && record.target.matches('.header-group')) {
        record.target.querySelectorAll('button').forEach(el => {
          intersection.unobserve(el);
          intersection.observe(el);
        });
      }
      for (const node of record.addedNodes) if (node instanceof HTMLElement) scan(node);
      removed ||= record.removedNodes.length > 0;
    }
    if (removed) for (const el of tracked.keys()) if (!el.isConnected) forget(el);
  });
  // The compositor keeps running after the bake queue is empty. Detect sustained
  // stalls without polling each frame, and keep the fallback local to this mount.
  let monitor: PerformanceObserver | undefined;
  let stalls: number[] = [];
  if (window.PerformanceObserver?.supportedEntryTypes?.includes('long-animation-frame')) {
    monitor = new PerformanceObserver(list => {
      if (paused() || stopped) return;
      for (const entry of list.getEntries()) {
        if (entry.duration < 95) continue;
        stalls = stalls.filter(t => t > entry.startTime - 3000);
        stalls.push(entry.startTime);
        if (stalls.length >= 16) return destroy();
      }
    });
    monitor.observe({type: 'long-animation-frame'});
  }
  const visibility = new MutationObserver(schedule);
  visibility.observe(body, {attributes:true, attributeFilter:['class']});
  document.addEventListener('visibilitychange', schedule);
  mutations.observe(body, {childList:true, subtree:true, attributes:true, attributeFilter:['aria-hidden']});
  scan(body);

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
    if (stopped) return;
    stopped = true;
    monitor?.disconnect();
    delete body.dataset.flow;
    cancelAnimationFrame(frame);
    mutations.disconnect();
    visibility.disconnect();
    document.removeEventListener('visibilitychange', schedule);
    document.removeEventListener('pointerdown', press, true);
    presses.forEach(animation => animation.cancel());
    presses.clear();
    tracked.forEach((_, el) => forget(el));
    resize.disconnect();
    intersection.disconnect();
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
