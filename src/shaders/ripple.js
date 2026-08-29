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
  /* two dispersion bands: r = long/fast ring, b = short capillary trail.
     The short band contributes mostly slope (normal detail), not height. */
  const vec2 W = vec2(1.0, 0.55);
  vec2 s0 = texture(uRip, uv).rb;
  vec2 sx = texture(uRip, uv + vec2(e, 0.0)).rb - texture(uRip, uv - vec2(e, 0.0)).rb;
  vec2 sz = texture(uRip, uv + vec2(0.0, e)).rb - texture(uRip, uv - vec2(0.0, e)).rb;
  float h  = dot(vec2(s0.x, s0.y*0.35), W);
  float hx = dot(sx, W), hz = dot(sz, W);
  float ws = uRipSize*2.0*e;    // world span of the central difference
  return vec4(vec3(h, hx/ws, hz/ws)*uRippleAmp*fade, fade);
}
`;
