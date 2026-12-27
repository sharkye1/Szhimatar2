import { expect, it } from 'vitest';
import { materials } from './config';
import { spectral } from './optics';
import { springFrames } from './runtime';

it('conserves a neutral backdrop across the island spectrum', () => {
  const { N, dw } = spectral(materials.island);
  expect(N).toBeGreaterThan(3);
  for (const channel of [0,1,2]) {
    const weights = Array.from({length: N}, (_, i) => dw[4*i + channel]);
    expect(weights.reduce((a,b) => a+b)).toBeCloseTo(1, 5);
  }
  expect(dw[0]).toBeGreaterThan(dw[2]);
  expect(dw[4*N-2]).toBeGreaterThan(dw[4*N-4]);
});

it('bounds press deformation and settles back to the original size', () => {
  const scales = springFrames().map(frame => Number(frame.scale));
  expect(Math.min(...scales)).toBeGreaterThan(.95);
  expect(Math.min(...scales)).toBeLessThan(.99);
  expect(Math.max(...scales)).toBeLessThan(1.02);
  expect(scales[scales.length - 1]).toBeCloseTo(1, 3);
});
