import { channels } from '../../utils/themeColors';
import { webgl } from '../config';
import type { useTheme } from '../../contexts/ThemeContext';

export type Scene = Pick<ReturnType<typeof useTheme>, 'theme' | 'themeName' | 'modifiedTheme' |
  'glassBlur' | 'glassOpacity' | 'backgroundImagePath' | 'useImageBackground'>;

export type Background = {
  scene: Scene; width: number; height: number; dpr: number; origin: number;
  image?: ImageBitmap;
};

export function paintScene({scene, width, height, dpr, origin, image}: Background) {
  const { theme, themeName, glassBlur, glassOpacity } = scene;
  const { stops, fills, colors, isLight } = theme;
  const k = Math.min(dpr, webgl.maxDpr, Math.sqrt(webgl.maxPixels / (width * height)));
  const w = Math.max(1, Math.round(width*k));
  const h = Math.max(1, Math.round(height*k));
  const source = new OffscreenCanvas(w,h);
  // Keep the unfiltered photo CPU-side until the single texture upload.
  // Otherwise reading even the small luminance preview can force a GPU sync.
  const ctx = source.getContext('2d', {alpha:false, willReadFrequently: !!image && !glassBlur});
  if (!ctx) throw new Error('Canvas 2D unavailable');
  const fill = (paint: CanvasGradient | string, alpha = 1) => {
    ctx.fillStyle = paint;
    ctx.globalAlpha = alpha;
    ctx.fillRect(0,0,w,h);
  };
  if (image) {
    const blur = glassBlur*k;
    const scale = Math.max((w+4*blur)/image.width, (h+4*blur)/image.height);
    const iw = image.width*scale, ih = image.height*scale;
    if (blur || glassOpacity) ctx.filter = 'blur(' + blur + 'px) brightness(' + (100-glassOpacity) + '%)';
    ctx.drawImage(image, (w-iw)/2, (h-ih)/2, iw, ih);
  } else {
    const rosea = themeName === 'rosea';
    const d = (w+h)/4;
    const gradient = rosea ? ctx.createLinearGradient(0,0,0,h)
      : ctx.createLinearGradient(w/2+d,h/2+d,w/2-d,h/2-d);
    stops.forEach((color,i) => gradient.addColorStop(rosea && i === 1 ? .54 : i/(stops.length-1), color));
    fill(gradient);
    if (!rosea) fill(colors.background, isLight ? .3 : .4);
    const glow = (x: number, y: number, radius: number, color: string, alpha: number) => {
      const area = ctx.createRadialGradient(x*w,y*h,0,x*w,y*h,radius*w);
      area.addColorStop(0, color);
      area.addColorStop(1, 'rgba(' + channels(color).join(',') + ',0)');
      fill(area,alpha);
    };
    glow(.5,0,.52,fills.primary,.07);
    if (themeName === 'procedural') {
      glow(origin,.38,.32,fills.primary,.21);
      glow(.76,.75,.30,fills.secondary,.22);
      // A closer pair of stops gives the top lenses a visible change of luminance.
      const band = ctx.createLinearGradient(0,0,w*.32,h*.8);
      band.addColorStop(0, 'transparent');
      band.addColorStop(.34, fills.primary);
      band.addColorStop(.365, colors.background);
      band.addColorStop(.52, fills.secondary);
      band.addColorStop(.68, 'transparent');
      band.addColorStop(.91, fills.primary);
      band.addColorStop(.96, colors.background);
      fill(band,.23);
    }
  }
  return { source, k };
}
