import { afterEach, expect, it, vi } from 'vitest';
import { paintScene, type Scene } from './scene';

afterEach(() => { vi.unstubAllGlobals(); });

it.each([0, 50, 100])('applies only the requested %i%% dimming to photos', glassOpacity => {
  const ctx = { filter:'none', drawImage:vi.fn(), fillRect:vi.fn() };
  vi.stubGlobal('OffscreenCanvas', class {
    getContext() { return ctx; }
  });
  const image = {width:800,height:800} as ImageBitmap;
  for (const isLight of [true, false]) {
    const scene = { theme:{isLight}, glassOpacity, glassBlur:0 } as Scene;
    paintScene({ scene, width:400, height:300, dpr:1, origin:0, image });
    expect(ctx.drawImage).toHaveBeenCalledWith(image, 0, -50, 400, 400);
    expect(ctx.filter).toBe(glassOpacity ? 'blur(0px) brightness(' + (100-glassOpacity) + '%)' : 'none');
    expect(ctx.fillRect).not.toHaveBeenCalled();
  }
});
