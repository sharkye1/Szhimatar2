#version 300 es
// Adapted from the-best-liquid-glass 6ee84fc, js/shaders.js (MIT, ../LICENSE).
precision highp float;
precision highp int;
uniform vec2 u_res;
flat in vec4 box;
flat in vec4 curve;
flat in vec4 geometry;
flat in vec4 tint;
flat in vec4 material;
flat in vec4 optics;
flat in vec4 clipBox;

out vec4 o;
uniform sampler2D u_bg0;
uniform float u_px;
uniform vec4 u_uv;
uniform float u_ior, u_disp;
uniform vec2 u_edge; // normal displacement taper, rim blur reduction
uniform int   u_dispN;
uniform vec4  u_dw[16];    // rgb 光谱权重, w = 波长位置 t（0 红 → 1 紫）
uniform float u_thick, u_bezel, u_base, u_refr;
uniform int   u_profile;

flat in vec2 lightDir;
flat in vec4 reaction; // aim.xy, hover, press
uniform float u_rimI, u_rimW, u_rimFar;
uniform float u_glareI, u_glareR, u_glareConv, u_glareFar;
uniform float u_fresnel;
uniform float u_contact;
uniform float u_noInvert;
uniform float u_shR;

uniform float u_sat, u_bright, u_veil, u_adaptI;
uniform vec4 u_caption; // center and half-size of the drop target text
uniform vec3 u_photo; // dark/light luma limits and caption feather in pixels
uniform vec3 u_volume; // light, shade, local luminance filter footprint
float luma(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

vec3 rgb2oklab(vec3 c){
  c = pow(max(c, 0.0), vec3(2.2));
  float l = 0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b;
  float m = 0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b;
  float s = 0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b;
  l = pow(l, 1.0 / 3.0); m = pow(m, 1.0 / 3.0); s = pow(s, 1.0 / 3.0);
  return vec3(0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
              1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
              0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s);
}
vec3 oklab2rgb(vec3 L){
  float l = L.x + 0.3963377774 * L.y + 0.2158037573 * L.z;
  float m = L.x - 0.1055613458 * L.y - 0.0638541728 * L.z;
  float s = L.x - 0.0894841775 * L.y - 1.2914855480 * L.z;
  l = l * l * l; m = m * m * m; s = s * s * s;
  vec3 c = vec3( 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
                -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
                -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s);
  return pow(max(c, 0.0), vec3(1.0 / 2.2));
}


// The same viewport samples the cached scene for both the base and the lenses.
vec3 bgAt(vec2 p, float blur) {
  vec2 uv = p / u_res * u_uv.xy + u_uv.zw;
  return textureLod(u_bg0, uv, log2(max(1.0, blur)) ).rgb;
}
// Offset four bilinear samples on a finer mip to soften thin lines without
// showing coarse mip texels. The scene and full-size panels stay at LOD 0.
vec3 throughLens(vec2 p, float footprint) {
  if (footprint <= 1.0) return bgAt(p, 0.0);
  vec2 offset = vec2(0.31, 0.13) * footprint;
  vec2 perpendicular = vec2(-offset.y, offset.x);
  float lodSize = footprint * 0.63;
  return 0.25 * (bgAt(p + offset, lodSize) + bgAt(p - offset, lodSize)
               + bgAt(p + perpendicular, lodSize) + bgAt(p - perpendicular, lodSize));
}
float sdRR(vec2 q, vec2 h, float r, float n){
  r = min(r, min(h.x, h.y));
  vec2 d = abs(q) - h + r;
  vec2 m = max(d, 0.0);
  float c;
  if (m.x > 0.0 && m.y > 0.0) {
    if (n < 2.02) c = length(m);
    else {
      float mx = max(m.x, m.y);
      vec2 mm = m / mx;
      c = mx * pow(pow(mm.x, n) + pow(mm.y, n), 1.0 / n);
    }
  } else c = max(m.x, m.y);
  return c + min(max(d.x, d.y), 0.0) - r;
}
float mapAll(vec2 p){
  vec4 g = box; vec4 g1 = curve;
  vec2 q = p - g.xy;
  float sc = 1.0;
  if (g1.w > 0.0005) {                       // 果冻拉伸（近似保面积）
    vec2 u = vec2(cos(g1.z), sin(g1.z));
    vec2 v = vec2(-u.y, u.x);
    float su = 1.0 + g1.w, sv = 1.0 / sqrt(su);
    float a = dot(q, u) / su, b = dot(q, v) / sv;
    q = a * u + b * v;
    sc = min(su, sv);
  }
  return sdRR(q, g.zw, g1.x, g1.y) * sc;
}
vec2 grad(vec2 p){
  float e = 0.75;
  return vec2(mapAll(p + vec2(e, 0.0)) - mapAll(p - vec2(e, 0.0)),
              mapAll(p + vec2(0.0, e)) - mapAll(p - vec2(0.0, e)));
}

// ---------------- 材质混合（融合区域内平滑插值）----------------
struct M {
  vec4 tint; float footprint, zoom, light, volume, op, refr, veil, rim, bezel, thick, inr;
};
float prof(float x){
  x = clamp(x, 0.0, 1.0);
  float cv = pow(max(1.0 - pow(1.0 - x, 4.0), 0.0), 0.25);           // 凸面 squircle
  if (u_profile == 1) return sqrt(max(1.0 - (1.0 - x) * (1.0 - x), 0.0)); // 凸面圆弧
  if (u_profile == 2) {                                                // 唇边
    float s = x * x * x * (x * (x * 6.0 - 15.0) + 10.0);
    return cv * (1.0 - 0.32 * s);
  }
  return cv;
}

// Use the same cached texture for the image, optical blur and the broader
// illumination estimate. The full-screen background always samples level 0.
vec3 transmit(vec3 c, M m, vec2 sampleAt, vec2 local) {
  // Most of the drop target is just the unmodified photo. Only shade its
  // invitation and let the caller handle the usual optical edge effects.
  float mask = 1.0;
  if (geometry.x > 1.5) {
    vec2 q = (sampleAt - u_caption.xy) / (u_caption.zw + u_photo.z);
    float r2 = dot(q, q);
    if (r2 >= 1.0) return c;
    mask = 1.0 - smoothstep(0.22, 1.0, r2);
  }
  float l = luma(c);
  c = mix(vec3(l), c, u_sat) * u_bright;
  float pigment = m.tint.a * mask;
  float veil = u_veil * m.veil * mask;
  float brightness = 0.0;
  if (geometry.x > 0.0) {
    // The worker supplies one contrast estimate per lens. Protect isolated
    // highlights with the already refracted sample, without a second lookup.
    brightness = l;
    float risk = mix(l, 1.0-l, m.light);
    float limit = mix(u_photo.x, u_photo.y, m.light);
    float detail = max(0.0, 1.0 - limit / max(risk, 0.001)) * 0.84;
    float backing = max(geometry.z * smoothstep(0.10, 0.52, risk), detail);
    backing *= mask;
    veil *= 1.0 - smoothstep(0.0, 0.4, backing);
    c = mix(c, vec3(m.light), backing * u_adaptI);
  } else if (m.volume > 0.0) {
    float nearby = luma(bgAt(sampleAt, u_volume.z));
    // Procedural gradients use the narrower range of the theme palette.
    vec2 range = mix(vec2(0.055, 0.39), vec2(0.59, 0.96), m.light);
    brightness = smoothstep(range.x, range.y, nearby);
    float conflict = mix(brightness, 1.0 - brightness, m.light) * u_adaptI;
    pigment *= mix(1.25, 0.52, brightness);
    c = vec3(nearby) + (c - vec3(nearby)) * mix(1.04, 0.74, conflict);
    c = mix(c, vec3(m.light), 0.19 * conflict * m.volume);
    veil *= 1.0 - 0.7 * conflict;
  }
  c = mix(c, m.tint.rgb * (0.5 + 0.6*l), pigment);
  c = mix(c, vec3(1.0 - m.light), veil);
  if (m.volume == 0.0) return c;

  // A broad reflection across the dome and a softer shadow inside the
  // opposite shoulder. Keep this independent of the narrow edge highlights.
  float face = dot(local, lightDir);
  float shine = smoothstep(-0.25, 1.16, face);
  float shade = smoothstep(0.05, 1.24, -face);
  float power = m.volume * (1.0 + 0.2*reaction.z);
  c *= 1.0 - u_volume.y * shade * power * mix(1.0, 0.62, brightness);
  c = mix(c, vec3(1.0), u_volume.x * shine * power * mix(0.84, 1.35, brightness));
  if (reaction.z > 0.0 || reaction.w > 0.0) {
    vec2 offset = local - reaction.xy * 0.76;
    float spot = exp(-dot(offset,offset)*2.3);
    c = mix(c, vec3(1.0), spot * (0.105*reaction.z + 0.145*max(reaction.w,0.0)));
  }
  return c;
}

vec3 shade(vec2 p, float dU, M m){
  float dIn = max(-dU, 0.0);
  float w = m.bezel > 0.5 ? m.bezel : u_bezel;
  w = clamp(w, 1.0, max(m.inr, 1.0));
  vec2 local = (p - box.xy) / max(box.zw, vec2(1.0));
  // Lens power falls off towards the shoulders so lines curve through the
  // glass. Limit the displacement of long inputs independently of their width.
  float power = (1.0 - 1.0/m.zoom) * (1.0 + 0.16*reaction.z - 0.24*reaction.w);
  vec2 extent = min(box.zw, vec2(m.inr * 4.0));
  vec2 sampleAt = p - local * extent * power * (1.0 - 0.21 * dot(local,local));
  if (dIn >= w) return transmit(throughLens(sampleAt, m.footprint), m, sampleAt, local);
  float T = u_thick * m.thick * (w / max(u_bezel, 1.0));
  float x = dIn / w;

  // Exact normal for circular pills, including the moving island. Use the
  // full distance field for superellipses and anisotropic deformation.
  vec2 q = p - box.xy;
  vec2 core = max(box.zw - curve.x, 0.0);
  vec2 gr = curve.y < 2.02 && curve.w == 0.0 && curve.x >= w ? q - clamp(q, -core, core) : grad(p);
  vec2 n2 = gr / max(length(gr), 1e-6);
  float xc = max(x, 0.002);
  float hgt = prof(xc);
  float slope;
  if (u_profile == 1) {
    slope = (1.0 - xc) / hgt * T / w;
  } else {
    float xa = max(xc - 0.002, 0.0), xb = min(xc + 0.002, 1.0);
    slope = (prof(xb) - prof(xa)) / (xb - xa) * T / w;
  }
  // 表面法线：沿外侧倾斜
  vec3 N = normalize(vec3(n2 * slope, 1.0));
  float depth = hgt * T + u_base;
  // The curved shoulder compresses the first pixels and stretches the
  // return to the flat core. Fade both the shift and its derivative to zero
  // at the inner seam. Apply this to every wavelength along the same normal.
  float seam = max(0.0, (x - 0.8) * 5.0);
  float rs = u_refr * m.refr * (1.0 - u_edge.x*x) * (1.0 - seam*seam);

  // ---- 斯涅尔折射 ----
  vec3 I = vec3(0.0, 0.0, -1.0);
  vec3 R0 = refract(I, N, 1.0 / u_ior);
  vec2 d0 = R0.xy / max(-R0.z, 0.06) * depth * rs;
  // 可选：采样点不越过形状中轴（UI 栏用，避免玻璃棒式倒像）；Siri 式厚水滴应允许倒像
  float dl = length(d0);
  float lim = max(m.inr - dIn, 0.0) * 0.9 + 0.5;
  float dk = (u_noInvert > 0.5 && dl > lim) ? lim / dl : 1.0;
  d0 *= dk;

  // Keep the coloured fringes legible without sharpening the whole lens.
  float shoulder = 1.0 - smoothstep(0.24, 0.92, x);
  float footprint = m.footprint * (1.0 - u_edge.y*shoulder);
  vec3 c;
  if (u_dispN <= 1 || length(d0) < 0.35) {
    c = throughLens(sampleAt + d0, footprint);
  } else {
    // ---- 光谱色散：逐波长折射、逐波长采样、按光谱响应合成 ----
    c = vec3(0.0);
    for (int s = 0; s < 16; s++) {
      if (s >= u_dispN) break;
      vec4 dw = u_dw[s];
      float ior = max(u_ior + u_disp * (dw.w - 0.5), 1.0);
      vec3 R = refract(I, N, 1.0 / ior);
      vec2 d = R.xy / max(-R.z, 0.06) * depth * rs * dk;
      c += bgAt(sampleAt + d, footprint) * dw.rgb;
    }
  }

  c = transmit(c, m, sampleAt, local);
  float edge = 1.0 - smoothstep(0.4, 1.0, x);

  // ---- Fresnel 反射（掠射角越大反射越强）----
  float F0 = pow((u_ior - 1.0) / (u_ior + 1.0), 2.0);
  float cosT = clamp(N.z, 0.0, 1.0);
  float F = F0 + (1.0 - F0) * pow(1.0 - cosT, 3.0);
  float fa = clamp(F * u_fresnel * m.rim * edge, 0.0, 1.0);
  if (fa > 0.002) {
    // 边缘反射：把玻璃外侧的内容沿边界镜像、压缩进边缘（边缘会“沾上”外面的颜色）
    vec2 rp = p + n2 * (dIn * 1.6 + w * 0.35);
    vec3 env = bgAt(rp, max(footprint * 0.6, 2.0 * u_px));
    c = mix(c, env, fa);
  }

  // ---- 接触阴影被折射进弧面：白底上形成一圈弯曲的灰色细环（在薄纱与 Fresnel 之后计算，避免被冲淡）----
  if (u_contact > 0.001) {
    float dS = mapAll(p + d0);
    float band = max(u_shR * 0.16, 2.0 * u_px);
    float cs = dS < 0.0 ? exp(dS / band) : 1.0 - smoothstep(0.0, u_shR * 0.5, dS);
    // 贴着几何边界的细环：边缘像素的折射采样点被推进了玻璃内部，单靠“折射的阴影”在最外沿反而最弱
    cs = max(cs, exp(-dIn / max(band * 0.55, 1.2 * u_px)) * 0.85);
    c *= 1.0 - clamp(cs * edge * u_contact * mix(0.24, 0.38, m.light), 0.0, 0.6);
  }

  // A finite light source catches the near shoulder and a weaker opposite
  // shoulder. Position breaks up the reflection even on long straight sides.
  float nl = dot(n2, lightDir);
  float facing = dot(local, lightDir) * sign(nl);
  float falloff = smoothstep(0.12, 1.18, facing);
  float spec = pow(abs(nl), u_glareConv) * falloff * edge;
  float ang = spec * (nl >= 0.0 ? 1.0 : u_glareFar);
  float geo = exp(-dIn / max(u_glareR, 0.5));
  float gla = clamp(ang * geo * u_glareI * m.rim, 0.0, 1.0);
  if (gla > 0.001) {
    vec3 lab = rgb2oklab(c);
    lab.x += (1.02 - lab.x) * 0.9 * gla;
    lab.yz *= 1.0 + 1.4 * gla;
    c = clamp(oklab2rgb(lab), 0.0, 1.0);
    c = mix(c, vec3(1.0), gla * gla * 0.3);
  }

  float width = u_rimW * mix(0.65, 1.2, falloff);
  float rim = 1.0 - smoothstep(0.18 * width, width, dIn);
  float highlight = spec * (nl >= 0.0 ? 1.0 : u_rimFar);
  c = mix(c, vec3(1.0), clamp(rim * highlight * u_rimI * m.rim, 0.0, 1.0));
  return c;
}


void main() {
  vec2 p = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y);
  if (geometry.x < 0.0) { o = vec4(bgAt(p, 0.0), 1.0); return; }
  if (any(lessThan(p, clipBox.xy)) || any(greaterThan(p, clipBox.zw))) discard;
  float d = mapAll(p);
  if (d >= .5) discard;
  M m = M(tint, material.x, material.y, material.z, material.w,
          geometry.y, geometry.w, optics.x, optics.y, optics.z, optics.w,
          min(box.z, box.w));
  o = vec4(shade(p, d, m), clamp(.5 - d, 0.0, 1.0) * m.op);
}
