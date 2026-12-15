/* ── TONEMAPPING BACKENDS — GLSL `vec3 tonemap(vec3 x)` per id ─────────
   Each snippet is self-contained (no shared state) and is spliced into
   the final composite shader (post.js → finalPassFS). Applied to the
   linear scene colour AFTER exposure; output is display-referred [0..1].
   Registry entry: post.js (component "tonemap", active id in B).        */

export const TONEMAP_GLSL = {
  neutral: `
/* Khronos/three.js Neutral tone mapping.  The toe removes the tiny sensor
   black offset, then only the highlights are compressed; unlike an ACES
   display fit this preserves sky/water hue when the sun enters the frame. */
vec3 tonemap(vec3 x){
  vec3 color = max(x, vec3(0.0));
  const float startCompression = 0.76;
  const float desaturation = 0.15;
  float lo = min(color.r, min(color.g, color.b));
  float offset = lo < 0.08 ? lo - 6.25*lo*lo : 0.04;
  color -= offset;
  float peak = max(color.r, max(color.g, color.b));
  if (peak < startCompression) return max(color, vec3(0.0));
  float d = 1.0 - startCompression;
  float newPeak = 1.0 - d*d/(peak + d - startCompression);
  color *= newPeak/max(peak, 1e-6);
  float g = 1.0 - 1.0/(desaturation*(peak - newPeak) + 1.0);
  return sat3(mix(color, vec3(newPeak), g));
}`,
  aces: `
/* ACES fit (Krueger 2012) — the original default */
vec3 tonemap(vec3 x){
  const mat3 m1 = mat3(0.59719,0.07600,0.02840, 0.35458,0.90834,0.13383, 0.04823,0.01566,0.83777);
  const mat3 m2 = mat3( 1.60475,-0.10208,-0.00327, -0.53108,1.10813,-0.07276, -0.07367,-0.00605,1.07602);
  vec3 v = m1*x;
  vec3 a = v*(v + 0.0245786) - 0.000090537;
  vec3 b = v*(0.983729*v + 0.4329510) + 0.238081;
  return sat3(m2*(a/b));
}`,
  agx: `
/* AgX filmic tonemap — reference implementation (Filament / Blender, rec.2020
   primaries), identical to three.js AgXToneMapping. The input is log2-encoded
   into a bounded EV range BEFORE the sigmoid, so arbitrarily bright sources
   roll off toward white. A previous luma-preserving port fed the rational
   AgX curve raw linear HDR, where it peaks near x≈1.45 and then decays
   ~1/x³ — the solar disc (HDR 30–50×) mapped to near-black. */
const mat3 AGX_SRGB_TO_REC2020 = mat3(
  vec3( 0.6274, 0.0691, 0.0164 ),
  vec3( 0.3293, 0.9195, 0.0880 ),
  vec3( 0.0433, 0.0113, 0.8956 ) );
const mat3 AGX_REC2020_TO_SRGB = mat3(
  vec3( 1.6605, - 0.1246, - 0.0182 ),
  vec3( - 0.5876, 1.1329, - 0.1006 ),
  vec3( - 0.0728, - 0.0083, 1.1187 ) );
const mat3 AGX_INSET = mat3(
  vec3( 0.856627153315983, 0.137318972929847, 0.11189821299995 ),
  vec3( 0.0951212405381588, 0.761241990602591, 0.0767994186031903 ),
  vec3( 0.0482516061458583, 0.101439036467562, 0.811302368396859 ) );
const mat3 AGX_OUTSET = mat3(
  vec3( 1.1271005818144368, - 0.1413297634984383, - 0.14132976349843826 ),
  vec3( - 0.11060664309660323, 1.157823702216272, - 0.11060664309660294 ),
  vec3( - 0.016493938717834573, - 0.016493938717834257, 1.2519364065950405 ) );
const float AGX_MIN_EV = - 12.47393;   // log2( pow(2,-10) * 0.18 )
const float AGX_MAX_EV = 4.026069;     // log2( pow(2, 6.5) * 0.18 )
vec3 agxContrast(vec3 x){
  vec3 x2 = x*x, x4 = x2*x2;
  return 15.5*x4*x2 - 40.14*x4*x + 31.96*x4
       - 6.868*x2*x + 0.4298*x2 + 0.1191*x - 0.00232;
}
vec3 tonemap(vec3 x){
  vec3 c = AGX_SRGB_TO_REC2020 * x;
  c = AGX_INSET * c;
  c = max(c, vec3(1e-10));
  c = log2(c);
  c = (c - AGX_MIN_EV) / (AGX_MAX_EV - AGX_MIN_EV);
  c = clamp(c, 0.0, 1.0);
  c = agxContrast(c);
  c = AGX_OUTSET * c;
  c = pow(max(c, vec3(0.0)), vec3(2.2));
  c = AGX_REC2020_TO_SRGB * c;
  return clamp(c, 0.0, 1.0);
}`,
  reinhard: `
/* Classic Reinhard (2002) — a dim baseline, useful for comparison */
vec3 tonemap(vec3 x){ vec3 xc = max(x, vec3(0.0)); return xc/(1.0 + xc); }`
};

export const TONEMAP_LABELS = {
  neutral: 'Neutral (фотореалистичный)',
  aces: 'ACES',
  agx: 'AgX (NVIDIA)',
  reinhard: 'Reinhard'
};
