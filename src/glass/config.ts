// Adapted from the-best-liquid-glass, MIT (see LICENSE)
// lzq20121022-tech/the-best-liquid-glass@6ee84fc6a8c502cb475faae43d58e42e089738d5
const defaults = {
  ior: 1.5,          // index of refraction (1.0 = no bend, 1.5 = glass, 2.4 = diamond)
  thickness: 44,     // px, height of the dome
  bezel: 30,         // px, width of the curved rim where lensing happens
  base: 0,           // px, extra flat slab under the dome (sharper rim refraction)
  refr: 1.2,         // refraction multiplier (negative = concave look)
  profile: 0,        // 0 convex squircle, 1 convex circle, 2 lip
  disp: 0.16,        // dispersion: IOR spread across the visible spectrum
  dispN: 10,         // spectral samples (1 = off)
  frost: 0.5,        // px, backdrop blur sigma (Apple's glass is mostly clear)
  sat: 1.35,         // vibrancy (saturation of what is behind)
  bright: 1.04,
  lightAngle: -135,  // degrees, screen space (−135 = light from top-left)
  rimI: 0.8, rimW: 1.3, rimFar: 0.6,
  glareI: 0.55, glareR: 9, glareConv: 2.6, glareFar: 0.55,
  fresnel: 0.5,
  shadowA: 0.22, shadowR: 24, shadowY: 8,
  contact: 1.2,      // shadow under the glass refracted into the rim (grey inner ring on light backgrounds)
  noInvert: true,    // keep samples on their side of the medial axis (bars); false = real-glass inversion (Siri-style droplets)
  cornerN: 3.25,     // superellipse exponent of corners (≈3.25 ≈ iOS continuous corners)
};

// Default prism, Clear, Subtle and Regular respectively.
export const materials = {
  island: defaults,
  button: { ...defaults, frost: 3, bright: 1.06, sat: 1.15, disp: .1, bezel: 20, thickness: 28 },
  field: { ...defaults, frost: 4, refr: .7, disp: .03, rimI: .45, glareI: .4, contact: .6 },
  panel: { ...defaults, frost: 8, sat: 1.45, disp: .04, refr: .9, contact: 1.5, shadowA: .12 },
};
export type Material = keyof typeof materials;
export const finish = { tint: '24%', neutral: '10%', panelTint: '32%', response: .32, damping: .66, press: .034 };
