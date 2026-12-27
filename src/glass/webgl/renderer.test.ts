import { afterEach, expect, it, vi } from 'vitest';
import { getRenderer, prepareMain, shutdownMain } from './renderer';

afterEach(() => {
  shutdownMain();
  vi.unstubAllGlobals();
});

function mockSurface() {
  const surface = {};
  const canvas = {
    setAttribute: vi.fn(), remove: vi.fn(), transferControlToOffscreen: vi.fn(() => surface),
  };
  const worker = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: (_: {data:string}) => {} };
  vi.stubGlobal('document', {createElement: () => canvas});
  vi.stubGlobal('Worker', class { constructor() { return worker; } });
  return {surface,canvas,worker};
}

it('keeps one offscreen surface across visits and releases it on shutdown', () => {
  const {surface,canvas,worker} = mockSurface();
  const first = getRenderer();
  first.backgroundKey = 'gradient';
  expect(getRenderer()).toBe(first);
  expect(getRenderer().backgroundKey).toBe('gradient');
  expect(canvas.transferControlToOffscreen).toHaveBeenCalledOnce();
  expect(worker.postMessage).toHaveBeenCalledWith(surface, [surface]);
  shutdownMain();
  shutdownMain();
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(getRenderer()).not.toBe(first);
  expect(getRenderer().backgroundKey).toBe('');
});

it('acknowledges one submitted frame without starting a worker animation loop', () => {
  const {worker} = mockSurface();
  const renderer = getRenderer();
  const ready = vi.fn();
  renderer.draw({uniforms:[1,0,0],light:false}, ready);
  expect(renderer.busy).toBe(true);
  expect(ready).not.toHaveBeenCalled();
  worker.onmessage({data:'done'});
  expect(renderer.busy).toBe(false);
  expect(ready).toHaveBeenCalledOnce();
  expect(worker.postMessage).toHaveBeenCalledTimes(2);
});

it('skips warmup with reduced transparency and reuses a warmed worker', () => {
  const {canvas,worker} = mockSurface();
  const media = {matches:true};
  vi.stubGlobal('window',{matchMedia: () => media});
  vi.stubGlobal('HTMLCanvasElement',{prototype:canvas});
  prepareMain();
  expect(worker.postMessage).not.toHaveBeenCalled();
  media.matches = false;
  prepareMain();
  expect(worker.postMessage).toHaveBeenCalledOnce();
  getRenderer();
  expect(canvas.transferControlToOffscreen).toHaveBeenCalledOnce();
});
