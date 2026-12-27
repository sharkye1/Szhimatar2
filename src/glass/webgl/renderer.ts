import type { Frame } from './worker';

// Keep a single compiled program and its last background between visits.
// Only the active mount owns DOM listeners and can request more frames.
class Renderer {
  readonly canvas = document.createElement('canvas');
  private worker: Worker;
  private complete?: (inks?: string[]) => void;
  busy = false;
  backgroundKey = '';
  resume?: () => void;
  onFailure?: () => void;

  constructor() {
    this.canvas.className = 'main-gl-scene';
    this.canvas.setAttribute('aria-hidden','true');
    const surface = this.canvas.transferControlToOffscreen();
    this.worker = new Worker(new URL('./worker.ts', import.meta.url), {type:'module'});
    this.worker.onerror = event => this.fail(event.message);
    this.worker.onmessage = ({data}) => {
      if (data === 'lost') return this.fail('context lost');
      this.busy = false;
      this.complete?.(Array.isArray(data) ? data : undefined);
      this.complete = undefined;
      this.resume?.();
    };
    this.worker.postMessage(surface, [surface]);
  }

  draw(frame: Frame, complete: (inks?: string[]) => void) {
    this.busy = true;
    this.complete = complete;
    const image = frame.background?.image;
    this.worker.postMessage(frame, image ? [image] : []);
  }

  private fail(reason: string) {
    if (renderer !== this) return;
    console.warn('Main glass unavailable',reason);
    this.onFailure?.();
    shutdownMain();
  }

  dispose() {
    this.worker.terminate();
    this.canvas.remove();
  }
}

let renderer: Renderer | undefined;
export function getRenderer() {
  return renderer ??= new Renderer();
}
export function prepareMain() {
  if (!window.matchMedia || window.matchMedia('(prefers-reduced-transparency: reduce)').matches ||
      !HTMLCanvasElement.prototype.transferControlToOffscreen) return;
  // A failed optional warmup must never prevent settings from loading.
  try { getRenderer(); }
  catch { /* mountMain will retry with the usual CSS fallback. */ }
}
export function shutdownMain() {
  renderer?.dispose();
  renderer = undefined;
}
