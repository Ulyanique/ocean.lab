/* ── interactive ripple field: height + analytic gradient sampling ───── */
export const GL_RIPPLE = `
uniform sampler2D uRip;
uniform vec2  uRipCenter;
uniform float uRipSize, uRippleAmp;
// returns (height, dh/dx, dh/dz, edgeFade)
vec4 rippleAt(vec2 wp){
  vec2 uv = (wp - uRipCenter)/uRipSize + 0.5;
  vec2 m  = abs(uv - 0.5);
  float fade = 1.0 - smoothstep(0.38, 0.5, max(m.x, m.y));
  if (fade <= 0.0) return vec4(0.0);
  float e = 1.5/512.0;
  float h  = texture(uRip, uv).r;
  float hx = texture(uRip, uv + vec2(e, 0.0)).r - texture(uRip, uv - vec2(e, 0.0)).r;
  float hz = texture(uRip, uv + vec2(0.0, e)).r - texture(uRip, uv - vec2(0.0, e)).r;
  float ws = uRipSize*2.0*e;    // world span of the central difference
  return vec4(vec3(h, hx/ws, hz/ws)*uRippleAmp*fade, fade);
}
`;
