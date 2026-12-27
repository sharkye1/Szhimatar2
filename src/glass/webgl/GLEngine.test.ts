import { expect, it, vi } from 'vitest';
import { webgl } from '../config';
import { GLEngine, type Lens } from './GLEngine';

it('batches more than ten lenses and reuses the scene during scrolling and animation', () => {
  const drawArraysInstanced = vi.fn();
  const texImage2D = vi.fn();
  const bufferData = vi.fn();
  const uniform4f = vi.fn();
  // Only test GL submission here. Shader compilation needs a real WebView.
  const gl = new Proxy({
    canvas: {}, TRIANGLE_STRIP: 5, getShaderParameter: () => true,
    LINK_STATUS: 1, getProgramParameter: (_program: unknown, key: number) => key === 1 ? true : 0,
    texImage2D, drawArraysInstanced, bufferData, uniform4f,
  }, { get: (target, key) => Reflect.get(target, key) ?? (() => ({})) });
  const engine = new GLEngine(gl as unknown as WebGL2RenderingContext);
  engine.setBackground({width:1200,height:900} as OffscreenCanvas, 1.5);
  const lens: Lens = {
    x:100,y:50,w:80,h:40,kind:'button',opacity:1,alpha:.15,
    rgb:[1,0,0],radius:20,clip:[0,0,800,600],
  };
  engine.uploadShapes(Array(48).fill(lens),true);
  engine.render(1,0,0);
  expect(drawArraysInstanced).toHaveBeenCalledWith(5,0,4,49);
  expect(bufferData.mock.calls[0][1].slice(28,32)).toEqual(new Float32Array([150,75,60,30]));
  // Each instance occupies 28 floats. The first four optics values
  // control neutral reflection, rim strength, bevel width and thickness.
  const optics = 28 + 20;
  const button = webgl.surfaces.button;
  const records = bufferData.mock.calls[0][1] as Float32Array;
  expect(records[optics - 4]).toBeCloseTo(button.blur * 1.5);
  expect(records[optics - 3]).toBeCloseTo(button.zoom);
  expect(records[optics - 1]).toBeCloseTo(button.volume);
  expect(records[optics]).toBeCloseTo(button.veil);
  expect(records[optics + 1]).toBeCloseTo(button.rim * webgl.lightRimGain);
  const band = Math.min(button.bezel, lens.h/2 * webgl.maxBezelFraction);
  expect(records[optics + 2]).toBeCloseTo(band * 1.5);
  // Even the smallest buttons retain a clear center between the shoulders.
  expect(button.zoom).toBe(1);
  expect(records[optics + 2]).toBeLessThan(lens.h * 1.5 / 2);
  engine.uploadShapes([{...lens,h:120}],false);
  expect(records[optics + 1]).toBeCloseTo(button.rim);
  expect(records[optics + 2]).toBeCloseTo(button.bezel * 1.5);
  engine.uploadShapes([{...lens,h:12}],false);
  expect(records[optics + 2]).toBeCloseTo(6 * 1.5 * webgl.maxBezelFraction);
  engine.render(1,0,0);
  engine.render(.9,.05,.05, {
    hover:1, amount:.75, x:30, y:60, pressed:1, pressure:1, downX:28, downY:56,
  });
  expect(uniform4f.mock.calls.slice(-2).map(call => call.slice(1))).toEqual([
    [1,.75,45,90], [1,1,42,84],
  ]);
  expect(drawArraysInstanced).toHaveBeenLastCalledWith(5,0,4,2);
  expect(drawArraysInstanced).toHaveBeenCalledTimes(3);
  expect(texImage2D).toHaveBeenCalledTimes(1);
  expect(bufferData).toHaveBeenCalledTimes(3);

  // The calibration page can sweep refraction without mutating app defaults.
  const probe = structuredClone(webgl);
  const lab = new GLEngine(gl as unknown as WebGL2RenderingContext, probe);
  lab.setBackground({width:1200,height:900} as OffscreenCanvas, 1);
  for (const gain of [0, 2, 6]) {
    Object.assign(probe.surfaces.button, {refr:gain, blur:0, zoom:1, volume:0});
    lab.uploadShapes([{...lens,alpha:0}],false);
    const data = bufferData.mock.calls[bufferData.mock.calls.length-1][1] as Float32Array;
    expect(data[28 + 11]).toBe(gain);
    expect(data.slice(28+15, 28+20)).toEqual(new Float32Array([0,0,1,0,0]));
  }
  expect(webgl.surfaces.button.blur).toBeGreaterThan(0);
});
