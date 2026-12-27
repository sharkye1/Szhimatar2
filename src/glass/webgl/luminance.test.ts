import { expect, it, vi } from 'vitest';
import { indexLuminance, cacheLuminance } from './luminance';

function gray(width: number, ...values: number[]) {
  return {
    data: new Uint8ClampedArray(values.flatMap(l => [l, l, l, 255])),
    width, height: values.length / width,
  } as ImageData;
}

it('keeps both extremes intact by choosing a local foreground independent of theme', () => {
  const query = indexLuminance(gray(2, 0, 255, 255, 0), 80, 60);
  const area = { x:20, y:15, w:40, h:30 };
  for (const theme of [false, true]) {
    expect(query(area, theme, true)).toEqual({ light:false, backing:0 });
    expect(query({...area, x:60}, theme, true)).toEqual({ light:true, backing:0 });
    expect(query({...area, y:45}, theme, true)).toEqual({ light:true, backing:0 });
    expect(query({...area, x:60, y:45}, theme, true)).toEqual({ light:false, backing:0 });
  }
  expect(query({...area, x:-100}, false, true).backing).toBe(0);
  expect(query({...area, x:80}, false, false).backing).toBeGreaterThan(.5);
});

it('accounts for contrast at equal mean brightness', () => {
  const query = indexLuminance(gray(2, 120, 120, 0, 240), 20, 20);
  const top = {x:10, y:5, w:20, h:10};
  expect(query({...top, y:15}, false, true).backing).toBeGreaterThan(query(top, false, true).backing);
});

it('reads one small thumbnail per background regardless of lens count', () => {
  const getImageData = vi.fn(() => gray(2, 0, 255));
  const drawImage = vi.fn();
  vi.stubGlobal('OffscreenCanvas', class {
    getContext() { return { getImageData, drawImage }; }
  });
  try {
    const source = { width:24, height:12 } as OffscreenCanvas;
    const query = cacheLuminance(source, 2);
    for (let x = 0; x < 12; x++) query({ x, y:3, w:3, h:6 }, true, true);
    expect(drawImage).toHaveBeenCalledWith(source, 0, 0, 2, 1);
    expect(getImageData).toHaveBeenCalledOnce();
    cacheLuminance({width:48,height:24} as OffscreenCanvas, 2);
    expect(getImageData).toHaveBeenLastCalledWith(0, 0, 4, 2);
  } finally {
    vi.unstubAllGlobals();
  }
});
