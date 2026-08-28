/* ── value-noise fBm (world-space detail, foam breakup, sand) ────────── */
export const GL_NOISE = `
float vhash(vec2 p){
  p = fract(p*vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x*p.y);
}
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  vec2 u = f*f*(3.0 - 2.0*f);
  return mix(mix(vhash(i), vhash(i+vec2(1,0)), u.x),
             mix(vhash(i+vec2(0,1)), vhash(i+vec2(1,1)), u.x), u.y);
}
float fbm(vec2 p, int oct){
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 6; i++){
    if (i >= oct) break;
    s += a*vnoise(p); p = p*2.03 + 17.1; a *= 0.5;
  }
  return s;
}
`;
