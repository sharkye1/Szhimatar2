import { expect, it } from 'vitest';
import { LensInteraction } from './interaction';
import { finish } from '../config';

it('follows the pointer smoothly, settles, then clears the reflection on exit', () => {
  const pointer = new LensInteraction();
  const button = {} as HTMLElement;
  const indices = new Map([[button, 4]]);
  expect(pointer.hover(null, 0, 0)).toBe(false);
  pointer.hover(button, 15, 22);
  expect(pointer.sample(20, indices)?.hover).toBe(4);
  pointer.hover(button, 85, 22);
  const x = pointer.sample(36, indices)!.x;
  expect(x).toBeGreaterThan(15);
  expect(x).toBeLessThan(85);
  for (let t = 52; t < 600; t += 16) pointer.sample(t, indices);
  expect(pointer.moving).toBe(false);
  expect(pointer.sample(600, indices)?.amount).toBe(1);
  pointer.hover(null, 85, 22);
  for (let t = 616; t < 1200; t += 16) pointer.sample(t, indices);
  expect(pointer.sample(1200, indices)).toBeUndefined();
  expect(pointer.moving).toBe(false);
});

it('holds a press without continuous drawing and springs back after release', () => {
  const pointer = new LensInteraction();
  const button = {} as HTMLElement;
  const indices = new Map([[button, 2]]);
  pointer.press(button, 120, 30);
  expect(pointer.sample(1000, indices)).toMatchObject({pressed:2, pressure:1});
  expect(pointer.moving).toBe(false);
  pointer.release(1200);
  indices.set(button, 3);
  const state = pointer.sample(1200 + finish.response*500, indices);
  expect(state?.pressed).toBe(3);
  expect(state?.pressure).toBeLessThan(0);
  expect(pointer.moving).toBe(true);
  expect(pointer.sample(1900, indices)?.pressure).toBe(0);
  expect(pointer.moving).toBe(false);
  pointer.press(button, 100, 20);
  pointer.reset();
  expect(pointer.sample(2000, indices)).toBeUndefined();
});
