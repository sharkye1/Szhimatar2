#version 300 es
// Adapted from the-best-liquid-glass 6ee84fc, js/shaders.js (MIT, ../LICENSE).
precision highp float;
precision highp int;
uniform vec2 u_res;
// Instance, strength and pointer position in framebuffer pixels.
uniform vec4 u_hover, u_press;
uniform vec2 u_deform;
flat out vec4 reaction;
flat out vec2 lightDir;
uniform vec2 u_L;
layout(location=0) in vec4 a0;
layout(location=1) in vec4 a1;
layout(location=2) in vec4 a2;
layout(location=3) in vec4 a3;
layout(location=4) in vec4 a4;
layout(location=5) in vec4 a5;
layout(location=6) in vec4 a6;
flat out vec4 box;
flat out vec4 curve;
flat out vec4 geometry;
flat out vec4 tint;
flat out vec4 material;
flat out vec4 optics;
flat out vec4 clipBox;

void main() {
  box=a0; curve=a1; geometry=a2; tint=a3; material=a4; optics=a5; clipBox=a6;
  reaction = vec4(0.0);
  lightDir = u_L;
  if (gl_InstanceID > 0) {
    float hover = gl_InstanceID == int(u_hover.x) ? u_hover.y : 0.0;
    float press = gl_InstanceID == int(u_press.x) ? u_press.y : 0.0;
    if (hover > 0.0 || press != 0.0) {
      vec2 pointer = mix(u_hover.zw, u_press.zw, clamp(press,0.0,1.0));
      if (hover == 0.0) pointer = u_press.zw;
      vec2 aim = clamp((pointer - box.xy) / max(box.zw, vec2(1.0)), -1.0, 1.0);
      reaction = vec4(aim, hover, press);
      lightDir = normalize(u_L + aim * (0.48*hover + 0.16*press));
      // Grow by a fraction of the short axis, even for wide pills.
      float lift = min(box.z, box.w) * u_deform.x * hover;
      box.xy += aim * lift;
      box.zw = box.zw * (1.0 - u_deform.y*press) + lift * vec2(1.25,1.0);
      curve.x = curve.x * (1.0 - u_deform.y*press) + lift;
    }
  }
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  vec2 p = box.xy + corner * (box.zw * (1.0 + curve.w) + 1.0);
  gl_Position = vec4((p / u_res * 2.0 - 1.0) * vec2(1,-1), 0, 1);
}
