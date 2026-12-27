// Adapted from the-best-liquid-glass, MIT (see LICENSE)
// lzq20121022-tech/the-best-liquid-glass@6ee84fc6a8c502cb475faae43d58e42e089738d5
import { svgBudget, materials, type Material } from './config';
type Params = typeof materials.island;
const clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const sstep = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
function profH(x: number, profile: number) {
  x = clamp(x, 0, 1);
  const cv = Math.pow(Math.max(1 - Math.pow(1 - x, 4), 0), 0.25);
  if (profile === 1) return Math.sqrt(Math.max(1 - (1 - x) * (1 - x), 0));
  if (profile === 2) { const s = x * x * x * (x * (x * 6 - 15) + 10); return cv * (1 - 0.32 * s); }
  return cv;
}
function makeSdf(w: number, h: number, r: number, cornerN: number) {
  const hw = w / 2, hh = h / 2, minHalf = Math.min(hw, hh);
  const rr = Math.min(r, minHalf);
  let R = rr * 1.528, n = cornerN;
  if (R > minHalf) { n = lerp(cornerN, 2, clamp((R - minHalf) / (minHalf * 0.528 + 1e-6), 0, 1)); R = minHalf; }
  return (x: number, y: number) => {
    const dx = Math.abs(x) - hw + R, dy = Math.abs(y) - hh + R;
    const mx = Math.max(dx, 0), my = Math.max(dy, 0);
    let c;
    if (mx > 0 && my > 0) {
      if (n < 2.02) c = Math.hypot(mx, my);
      else { const m = Math.max(mx, my); c = m * Math.pow(Math.pow(mx / m, n) + Math.pow(my / m, n), 1 / n); }
    } else c = Math.max(mx, my);
    return c + Math.min(Math.max(dx, dy), 0) - R;
  };
}
/** Bakes displacement + specular maps for an element of size w×h with the same physics as the shader. */
function bakeMaps(w: number, h: number, r: number, P: Params) {
  const W = Math.max(2, Math.round(w)), H = Math.max(2, Math.round(h));
  const sdf = makeSdf(W, H, r, P.cornerN);
  const minHalf = Math.min(W, H) / 2;
  const bw = clamp(P.bezel, 1, minHalf * 0.98);
  const T = P.thickness * (bw / Math.max(P.bezel, 1));
  const a = (P.lightAngle * Math.PI) / 180, Lx = Math.cos(a), Ly = Math.sin(a);
  const eta = 1 / Math.max(P.ior, 1);
  const dx = new Float32Array(W * H), dy = new Float32Array(W * H);
  const spec = new Uint8ClampedArray(W * H * 4);
  const shade = new Uint8ClampedArray(W * H * 4);
  const sband = Math.max(P.shadowR * 0.5, 2);
  let maxD = 0.5;
  const band = Math.max(bw, P.glareR * 3, P.rimW * 2) + 2;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const px = x + 0.5 - W / 2, py = y + 0.5 - H / 2;
      const d = sdf(px, py);
      if (d > 0) continue;
      const dIn = -d;
      if (dIn > band) continue;
      let gx = sdf(px + 0.5, py) - sdf(px - 0.5, py), gy = sdf(px, py + 0.5) - sdf(px, py - 0.5);
      const gl = Math.hypot(gx, gy) || 1; gx /= gl; gy /= gl;
      const xx = dIn / bw;
      let hgt = 1, slope = 0;
      if (xx < 1) {
        const xc = Math.max(xx, 0.002), e = 0.002, xa = Math.max(xc - e, 0), xb = Math.min(xc + e, 1);
        hgt = profH(xc, P.profile);
        slope = ((profH(xb, P.profile) - profH(xa, P.profile)) / (xb - xa)) * (T / bw);
      }
      // N = normalize(n2*slope, 1); refract I=(0,0,-1)
      let nx = gx * slope, ny = gy * slope, nz = 1;
      const nl = Math.hypot(nx, ny, nz); nx /= nl; ny /= nl; nz /= nl;
      const cosi = nz; // -dot(N,I)
      const k2 = 1 - eta * eta * (1 - cosi * cosi);
      const c = eta * cosi - Math.sqrt(Math.max(k2, 0));
      const rx = c * nx, ry = c * ny, rz = -eta + c * nz;
      const depth = hgt * T + P.base;
      let ox = (rx / Math.max(-rz, 0.06)) * depth * P.refr, oy = (ry / Math.max(-rz, 0.06)) * depth * P.refr;
      const dl = Math.hypot(ox, oy), lim = Math.max(minHalf - dIn, 0) * 0.9 + 0.5;
      if (P.noInvert && dl > lim) { ox *= lim / dl; oy *= lim / dl; } // optional: no rod-like inversion
      const i = y * W + x;
      dx[i] = ox; dy[i] = oy;
      maxD = Math.max(maxD, Math.abs(ox), Math.abs(oy));
      // specular: rim line + glare + fresnel
      const ndl = gx * Lx + gy * Ly;
      const rimM = 1 - sstep(P.rimW * 0.3, P.rimW, dIn);
      const rimA = lerp(0.25, 1, Math.pow(Math.abs(ndl), 1.6)) * (ndl >= 0 ? 1 : P.rimFar);
      const ang = Math.pow(Math.max(ndl, 0), P.glareConv) + P.glareFar * Math.pow(Math.max(-ndl, 0), P.glareConv);
      const geo = Math.exp(-dIn / Math.max(P.glareR, 0.5));
      const F = Math.pow(1 - clamp(nz, 0, 1), 5);
      const al = clamp(rimM * rimA * P.rimI + ang * geo * P.glareI * 0.5 + F * P.fresnel * 0.5, 0, 1);
      spec[i * 4] = spec[i * 4 + 1] = spec[i * 4 + 2] = 255;
      spec[i * 4 + 3] = al * 255;
      // contact shade: the shadow under the glass, refracted into the rim
      shade[i * 4 + 3] = clamp(Math.exp(-(dIn + Math.hypot(ox, oy)) / sband) * P.contact * 0.28 * P.shadowA / 0.22, 0, 0.6) * 255;
    }
  }
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  // These small maps are CPU-generated and read back immediately. A GPU-backed
  // canvas can stall the UI on each PNG export while waiting for the compositor.
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D unavailable');
  const img = ctx.createImageData(W, H);
  for (let i = 0; i < W * H; i++) {
    img.data[i * 4] = 128 + (dx[i] / maxD) * 127;
    img.data[i * 4 + 1] = 128 + (dy[i] / maxD) * 127;
    img.data[i * 4 + 2] = 128;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const dispURL = cv.toDataURL();
  ctx.putImageData(new ImageData(spec, W, H), 0, 0);
  const specURL = cv.toDataURL();
  ctx.putImageData(new ImageData(shade, W, H), 0, 0);
  const shadeURL = cv.toDataURL();
  return { W, H, dispURL, specURL, shadeURL, scale: (maxD * 2 * 255) / 254 };
}

const SVGNS = 'http://www.w3.org/2000/svg';
function svgEl(tag: string, attrs: Record<string, string | number>, parent: Element) {
  const e = document.createElementNS(SVGNS, tag);
  for (const k in attrs) e.setAttribute(k, String(attrs[k]));
  if (parent) parent.appendChild(e);
  return e;
}


export function spectral(P: Pick<Params, 'disp' | 'dispN'>) {
  const N = P.disp <= 0.0001 ? 1 : Math.max(1, Math.min(16, Math.round(P.dispN)));
  const dw = new Float32Array(64);
  if (N <= 1) { dw.set([1, 1, 1, 0.5], 0); return { dw, N: 1 }; }
  const g = (x: number, m: number, s: number) => Math.exp(-0.5 * ((x - m) / s) ** 2);
  let sr = 0, sg = 0, sb = 0;
  const a: number[][] = [];
  for (let i = 0; i < N; i++) {
    const t = i / (N - 1);
    const r = g(t, 0.1, 0.2) + 0.16 * g(t, 1, 0.12), gg = g(t, 0.5, 0.18), bb = g(t, 0.88, 0.18);
    a.push([r, gg, bb, t]); sr += r; sg += gg; sb += bb;
  }
  a.forEach((v, i) => dw.set([v[0] / sr, v[1] / sg, v[2] / sb, v[3]], i * 4));
  return { dw, N };
}

export function createFilter(defs: Element, id: string, material: Material, w: number, h: number, radius: number) {
  const P = materials[material];
  // Cap bake cost for large panels. Keep filter coordinates in CSS pixels.
  const scale = Math.min(1, Math.sqrt(svgBudget.maxMapPixels / (w*h)));
  const maps = bakeMaps(w*scale, h*scale, radius*scale, {
    ...P, thickness: P.thickness*scale, bezel: P.bezel*scale, base: P.base*scale,
    glareR: P.glareR*scale, shadowR: P.shadowR*scale, rimW: Math.max(1, P.rimW*scale),
  });
  const m = { ...maps, W: w, H: h, scale: maps.scale / scale };
  const f = svgEl('filter', { id: id, x: '0', y: '0', width: m.W, height: m.H, filterUnits: 'userSpaceOnUse', primitiveUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB' }, defs);
  let src = 'SourceGraphic';
  if (P.frost > 0.3) { svgEl('feGaussianBlur', { in: src, stdDeviation: P.frost, edgeMode: 'duplicate', result: 'blur' }, f); src = 'blur'; }
  svgEl('feImage', { href: m.dispURL, x: 0, y: 0, width: m.W, height: m.H, preserveAspectRatio: 'none', result: 'map' }, f);
  const dispOn = P.disp > 0.001 && Math.round(P.dispN) > 1;
  const chan = (sc: number, res: string) => svgEl('feDisplacementMap', { in: src, in2: 'map', scale: sc, xChannelSelector: 'R', yChannelSelector: 'G', result: res }, f);
  if (dispOn && material === 'island') {
    // Integrate wavelength samples using the WebGL renderer's spectral response.
    const { N, dw } = spectral(P);
    let sum = '';
    for (let i = 0; i < N; i++) {
      const [red, green, blue, t] = dw.subarray(i*4, i*4+4);
      const ray = 'ray' + i, band = 'band' + i;
      chan(m.scale * (1 + P.disp * (2*t - 1)), ray);
      svgEl('feColorMatrix', { in: ray, type: 'matrix', result: band,
        values: [red,0,0,0,0, 0,green,0,0,0, 0,0,blue,0,0, 0,0,0,1,0].join(' ') }, f);
      const next = i === N-1 ? 'refr' : 'sum' + i;
      if (i) svgEl('feComposite', { in: sum, in2: band, operator: 'arithmetic', k2: 1, k3: 1, result: next }, f);
      sum = i ? next : band;
    }
  } else if (dispOn) {
    chan(m.scale * (1 - P.disp), 'dr');
    chan(m.scale, 'dg');
    chan(m.scale * (1 + P.disp), 'db');
    svgEl('feColorMatrix', { in: 'dr', type: 'matrix', values: '1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0', result: 'r' }, f);
    svgEl('feColorMatrix', { in: 'dg', type: 'matrix', values: '0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0', result: 'g' }, f);
    svgEl('feColorMatrix', { in: 'db', type: 'matrix', values: '0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0', result: 'b' }, f);
    svgEl('feBlend', { in: 'r', in2: 'g', mode: 'screen', result: 'rg' }, f);
    svgEl('feBlend', { in: 'rg', in2: 'b', mode: 'screen', result: 'refr' }, f);
  } else chan(m.scale, 'refr');
  svgEl('feColorMatrix', { in: 'refr', type: 'saturate', values: P.sat, result: 'sat' }, f);
  const ct = svgEl('feComponentTransfer', { in: 'sat', result: 'lit' }, f);
  ['feFuncR', 'feFuncG', 'feFuncB'].forEach((fn) => svgEl(fn, { type: 'linear', slope: P.bright }, ct));
  svgEl('feImage', { href: m.shadeURL, x: 0, y: 0, width: m.W, height: m.H, preserveAspectRatio: 'none', result: 'shade' }, f);
  svgEl('feComposite', { in: 'shade', in2: 'lit', operator: 'over', result: 'shaded' }, f);
  svgEl('feImage', { href: m.specURL, x: 0, y: 0, width: m.W, height: m.H, preserveAspectRatio: 'none', result: 'spec' }, f);
  // Tint the rim with the actual refracted scene, retaining a white light source.
  svgEl('feComposite', { in: 'lit', in2: 'spec', operator: 'in', result: 'reflection' }, f);
  svgEl('feComposite', { in: 'spec', in2: 'reflection', operator: 'arithmetic', k2: .68, k3: .32, result: 'rim' }, f);
  svgEl('feComposite', { in: 'rim', in2: 'shaded', operator: 'over' }, f);
  return f;
}
