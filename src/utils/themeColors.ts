import { convertLrgbToRgb, convertOklabToLrgb, convertRgbToOklab } from 'culori/fn';

export function channels(hex: string) {
  const value = parseInt(hex.slice(1), 16);
  return [value >> 16, (value >> 8) & 255, value & 255];
}

function toHex(r: number, g: number, b: number) {
  return '#' + ((Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b))
    .toString(16).padStart(6, '0');
}

// Reduce OKLCH chroma at fixed hue and lightness. Search in linear sRGB
// before applying the transfer function and quantizing to eight bits.
export function oklch(l: number, c: number, hue: number): string {
  if (l <= 0) return '#000000';
  if (l >= 1) return '#ffffff';
  const angle = hue * Math.PI / 180;
  const x = Math.cos(angle), y = Math.sin(angle);
  const linear = (chroma: number) => convertOklabToLrgb({ l, a: x * chroma, b: y * chroma });
  const inGamut = ({ r, g, b }: ReturnType<typeof linear>) =>
    r >= 0 && g >= 0 && b >= 0 && r <= 1 && g <= 1 && b <= 1;
  let rgb = linear(c);
  if (!inGamut(rgb)) {
    let low = 0, high = c;
    for (let i = 0; i < 11; i++) {
      const mid = (low + high) / 2;
      if (inGamut(linear(mid))) low = mid;
      else high = mid;
    }
    rgb = linear(low);
  }
  const { r, g, b } = convertLrgbToRgb(rgb);
  return toHex(255 * r, 255 * g, 255 * b);
}

export function asOklch(hex: string) {
  const [r, g, b] = channels(hex);
  const lab = convertRgbToOklab({ r: r / 255, g: g / 255, b: b / 255 });
  return { l: lab.l, c: Math.hypot(lab.a, lab.b), h: Math.atan2(lab.b, lab.a) * 180 / Math.PI };
}

// CSS alpha composition is performed in encoded sRGB, not OKLab.
export function overlay(base: string, top: string, alpha: number) {
  const [r, g, b] = channels(base);
  const [x, y, z] = channels(top);
  return toHex(r + (x - r) * alpha, g + (y - g) * alpha, b + (z - b) * alpha);
}

// WCAG 2.2 relative luminance of the actual HEX value sent to CSS.
const linear = Array.from({ length: 256 }, (_, i) => {
  const v = i / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
});

export function luminance(hex: string) {
  const [r, g, b] = channels(hex);
  return 0.2126 * linear[r] + 0.7152 * linear[g] + 0.0722 * linear[b];
}

export function contrast(a: string, b: string) {
  const x = luminance(a) + 0.05, y = luminance(b) + 0.05;
  return Math.max(x, y) / Math.min(x, y);
}

export function onColor(fill: string) {
  return contrast(fill, '#000000') >= contrast(fill, '#ffffff') ? '#000000' : '#ffffff';
}

// All backgrounds of one theme lie on the same side of the foreground.
// The darkest light surface / lightest dark surface sets the limiting ratio.
export function readable(hex: string, background: string, ratio = 4.5) {
  if (contrast(hex, background) >= ratio) return hex;
  const { l, c, h } = asOklch(hex);
  let result = onColor(background);
  let pass = result === '#ffffff' ? 1 : 0;
  let fail = l;
  for (let i = 0; i < 9; i++) {
    const mid = (pass + fail) / 2;
    const candidate = oklch(mid, c, h);
    if (contrast(candidate, background) >= ratio) {
      pass = mid;
      result = candidate;
    } else fail = mid;
  }
  return result;
}
