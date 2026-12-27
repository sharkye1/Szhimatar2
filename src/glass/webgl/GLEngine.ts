// GLEngine adapted from the-best-liquid-glass@6ee84fc (MIT, ../LICENSE).
// Instead of evaluating MAXS SDFs per pixel, submit the original six vec4
// shape records plus a scroll clip as instanced quads. Instance 0 is the scene.
import vert from './glass.vert?raw';
import frag from './glass.frag?raw';
import { webgl, finish, type Material } from '../config';
import { cacheLuminance, type Area } from './luminance';
import { spectral } from '../optics';

export type PointerState = {
  hover?: number; amount: number; x: number; y: number;
  pressed?: number; pressure: number; downX: number; downY: number;
};
export type Lens = Area & {
  kind: Material; radius: number; caption?: Area; autoInk?: boolean;
  rgb: number[]; alpha: number; opacity: number; clip: number[];
};
const stride = 28;
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const lerp = (a: number, b: number, t: number) => a + (b-a)*t;

export class GLEngine {
  private spec: ReturnType<typeof spectral>;
  private u: Record<string, WebGLUniformLocation | null>;
  private data = new Float32Array(stride * 32);
  private px = 1;
  private backing?: ReturnType<typeof cacheLuminance>;
  constructor(private gl: WebGL2RenderingContext, private readonly params = webgl) {
    this.spec = spectral(params);
    const compile = (type: number, src: string) => {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, src);
      gl.compileShader(shader);
      return shader;
    };
    // Submit both stages before querying status to avoid serial GPU round trips.
    const p = gl.createProgram()!;
    const vs = compile(gl.VERTEX_SHADER, vert);
    const fs = compile(gl.FRAGMENT_SHADER, frag);
    gl.attachShader(p, vs);
    gl.attachShader(p, fs);
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      const log = [gl.getProgramInfoLog(p),gl.getShaderInfoLog(vs),gl.getShaderInfoLog(fs)];
      gl.deleteProgram(p);
      throw new Error('[liquid-glass] ' + log.filter(Boolean).join(' '));
    }
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    const u: Record<string, WebGLUniformLocation | null> = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(p, i)!;
      u[info.name.replace(/\[0\]$/, '')] = gl.getUniformLocation(p, info.name);
    }
    this.u = u;
    gl.useProgram(p);
    gl.bindVertexArray(gl.createVertexArray());
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    for (let i=0; i<7; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 4, gl.FLOAT, false, stride*4, i*16);
      gl.vertexAttribDivisor(i, 1);
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.uniform1i(u.u_bg0, 0);
  }

  setBackground(source: OffscreenCanvas, k: number, photo = false) {
    const { gl, u, params: P } = this;
    const { width, height } = source;
    this.px = k;
    this.backing = photo ? cacheLuminance(source, k) : undefined;
    if (photo) gl.uniform3f(u.u_photo, P.photo.dark, 1-P.photo.light, P.photo.feather*k);
    gl.canvas.width = width;
    gl.canvas.height = height;
    gl.viewport(0, 0, width, height);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
    const a = ((P.lightAngle * Math.PI) / 180);
    gl.uniform2f(u.u_res, width, height);
    gl.uniform1f(u.u_px, k);
    gl.uniform1f(u.u_ior, P.ior); gl.uniform1f(u.u_disp, P.disp);
    gl.uniform1i(u.u_dispN, this.spec.N); gl.uniform4fv(u.u_dw, this.spec.dw);
    gl.uniform1f(u.u_thick, P.thickness * k); gl.uniform1f(u.u_bezel, P.bezel * k); gl.uniform1f(u.u_base, P.base * k);
    gl.uniform2f(u.u_edge, P.edgeTaper, P.edgeSharpness);
    gl.uniform1f(u.u_refr, P.refr); gl.uniform1i(u.u_profile, P.profile);
    gl.uniform2f(u.u_L, Math.cos(a), Math.sin(a));
    gl.uniform1f(u.u_rimI, P.rimI); gl.uniform1f(u.u_rimW, P.rimW * k); gl.uniform1f(u.u_rimFar, P.rimFar);
    gl.uniform1f(u.u_glareI, P.glareI); gl.uniform1f(u.u_glareR, P.glareR * k); gl.uniform1f(u.u_glareConv, P.glareConv); gl.uniform1f(u.u_glareFar, P.glareFar);
    gl.uniform1f(u.u_fresnel, P.fresnel);
    gl.uniform1f(u.u_contact, P.contact);
    gl.uniform3f(u.u_volume, P.volumeLight, P.volumeShade, P.luminanceRadius*k);
    gl.uniform2f(u.u_deform, P.hoverGrow, finish.press);
    gl.uniform1f(u.u_noInvert, P.noInvert ? 1 : 0);
    gl.uniform1f(u.u_shR, P.shadowR * k);
    gl.uniform1f(u.u_sat, P.sat); gl.uniform1f(u.u_bright, P.bright); gl.uniform1f(u.u_veil, P.veil); gl.uniform1f(u.u_adaptI, P.adapt);
  }

  uploadShapes(shapes: Lens[], light: boolean) {
    const { gl, px: k, params: P } = this;
    if (this.data.length < stride * (shapes.length + 1)) this.data = new Float32Array(stride * (shapes.length + 1));
    const width = gl.canvas.width, height = gl.canvas.height;
    this.data.set([width/2,height/2,width/2,height/2, 0,0,0,0, -1]);
    const inks: string[] | undefined = this.backing ? [] : undefined;
    shapes.forEach((s,i) => {
      const hw = (s.w / 2) * k, hh = (s.h / 2) * k, minHalf = Math.min(hw, hh);
      const r = Math.min(s.radius * k, minHalf);
      let R = r * 1.528, cn = P.cornerN;
      if (R > minHalf) { cn = lerp(P.cornerN, 2, clamp((R - minHalf) / (minHalf * 0.528 + 1e-6), 0, 1)); R = minHalf; }
      const m = P.surfaces[s.kind];
      const bevel = Math.min(m.bezel * k, minHalf * P.maxBezelFraction);
      const caption = s.caption;
      if (caption) {
        gl.uniform4f(this.u.u_caption, caption.x*k, caption.y*k, caption.w*k/2, caption.h*k/2);
      }
      const tone = this.backing?.(caption ?? s, light, !!s.autoInk);
      const darkInk = tone?.light ?? light;
      inks?.push(darkInk === light ? '' : darkInk ? 'dark' : 'light');
      const rim = m.rim * (light ? P.lightRimGain : 1);
      // geometry.x selects gradient (0), photo (1) or the photo caption (2).
      // geometry.z holds the local correction without enlarging the buffer.
      this.data.set([
        s.x*k, s.y*k, hw, hh, R, cn, 0, 0,
        this.backing ? (caption ? 2 : 1) : 0, s.opacity, tone?.backing ?? 0, m.refr, ...s.rgb, s.alpha,
        m.blur*k, m.zoom, Number(darkInk), m.volume,
        m.veil, rim, bevel, m.thickness, ...s.clip.map(x => x*k),
      ], (i+1)*stride);
    });
    this.count = shapes.length + 1;
    gl.bufferData(gl.ARRAY_BUFFER, this.data, gl.DYNAMIC_DRAW, 0, this.count * stride);
    return inks;
  }

  private count = 0;
  render(zoom: number, dx: number, dy: number, pointer?: PointerState) {
    const {gl, u, px: k} = this;
    gl.uniform4f(u.u_uv, zoom, zoom, dx, dy);
    gl.uniform4f(u.u_hover, pointer?.hover ?? 0, pointer?.amount ?? 0,
      (pointer?.x ?? 0)*k, (pointer?.y ?? 0)*k);
    gl.uniform4f(u.u_press, pointer?.pressed ?? 0, pointer?.pressure ?? 0,
      (pointer?.downX ?? 0)*k, (pointer?.downY ?? 0)*k);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.count);
  }
}
