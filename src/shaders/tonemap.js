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
/* AgX filmic tonemap — NVIDIA / Chris Hill (2021), luma-preserving port.
   "A Simple Analytic Filmic Tonemapping Operator Based on Extended
   Colorimetric Data", SIGGRAPH 2021. Softer highlight rolloff and better
   hue behaviour in shadows than the ACES fit. */
const float AGX_A0 = 0.7819006711386465;
const float AGX_A1 = 0.06136128152078561;
const float AGX_A2 = 0.00062856177323917;
const float AGX_B0 = 0.5027218635051246;
const float AGX_B1 = 0.21445526873593547;
const float AGX_B2 = 0.00010008889125767;
const float AGX_C0 = 0.23360219343323422;
const float AGX_C1 = 0.6753255923943721;
const float AGX_C2 = 0.29913132468423856;
const float AGX_C3 = 0.17294527419341642;
const float AGX_C4 = 0.0000000015970475;
float agx1(float x){
  float ca  = AGX_A0*x + AGX_A2;
  float cb  = AGX_A1*x + AGX_A2;
  float den = AGX_B0 + AGX_B1*x + AGX_B2*x*x;
  float f   = (ca*cb)/den;
  return f/(AGX_C0 + AGX_C1*x + AGX_C2*x*x + AGX_C3*x*x*x + AGX_C4*x*x*x*x);
}
vec3 tonemap(vec3 x){
  vec3 xc = max(x, vec3(0.0));
  vec3 q  = vec3(
    agx1(dot(xc, vec3(0.8426189426685386, 0.1573810573314614, 0.0000000000000000))),
    agx1(dot(xc, vec3(0.2242596738272763, 0.5792283371432682, 0.1965119890294555))),
    agx1(dot(xc, vec3(0.1015225394624065, 0.2819042117793411, 0.6165732487582523))));
  float luma = dot(xc, vec3(0.287931514648718, 0.589654486127727, 0.121767997862672));
  return q*(xc/max(luma, 1e-8));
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
